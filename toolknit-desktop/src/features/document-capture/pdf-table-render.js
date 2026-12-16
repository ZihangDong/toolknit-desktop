import { independentTextGroups } from '../pdf-to-word/core/text-paint-groups.js';
import { captureError, makeCanvas, pageViewport, releaseCanvas } from './media.js';
import { planPdfTableSections } from './pdf-table.js';

function imageOperators(ops) {
  return new Set([
    ops.paintImageXObject, ops.paintInlineImageXObject, ops.paintImageMaskXObject,
    ops.paintImageXObjectRepeat, ops.paintInlineImageXObjectGroup,
    ops.paintImageMaskXObjectRepeat, ops.paintImageMaskXObjectGroup
  ]);
}

// Capture simple ruling segments before PDF.js replaces paths during rendering.
function tableRulings(list, ops, util) {
  const lines = [], stack = [];
  let matrix = [1, 0, 0, 1, 0, 0];
  for (const [index, code] of list.fnArray.entries()) {
    const args = list.argsArray[index];
    if (code === ops.save || code === ops.paintFormXObjectBegin) {
      stack.push(matrix);
      if (args?.[0]) matrix = util.transform(matrix, args[0]);
    } else if (code === ops.restore || code === ops.paintFormXObjectEnd) {
      matrix = stack.pop() ?? matrix;
    } else if (code === ops.transform) matrix = util.transform(matrix, args);
    else if (code === ops.constructPath && args[0] === ops.stroke && args[2]) {
      const [left, bottom, right, top] = args[2];
      if (left !== right && bottom !== top) continue;
      const [a, b, c, d, e, f] = matrix;
      lines.push([a * left + c * bottom + e, b * left + d * bottom + f,
        a * right + c * top + e, b * right + d * top + f]);
    }
  }
  return lines;
}

function boundsAt(bounds, index) {
  if (index >= bounds.length || bounds.isEmpty(index)) return null;
  return [bounds.minX(index), bounds.minY(index), Math.min(1, bounds.maxX(index)), Math.min(1, bounds.maxY(index))];
}

function groupedImageTransforms(code, args, ops) {
  if (code === ops.paintInlineImageXObjectGroup) return args[1].map(entry => entry.transform);
  if (code === ops.paintImageMaskXObjectGroup) return args[0].map(entry => entry.transform);
  if (code !== ops.paintImageXObjectRepeat && code !== ops.paintImageMaskXObjectRepeat) return null;
  const [scaleX, skewX, skewY, scaleY, positions] = code === ops.paintImageXObjectRepeat
    ? [args[1], 0, 0, args[2], args[3]]
    : args.slice(1);
  const transforms = [];
  for (let i = 0; i < positions.length; i += 2) {
    transforms.push([scaleX, skewX, skewY, scaleY, positions[i], positions[i + 1]]);
  }
  return transforms;
}

function groupedImageBounds(renderTask, index, canvas, ops, util, groups) {
  const { operatorList, gfx } = renderTask;
  const transforms = groupedImageTransforms(operatorList.fnArray[index], operatorList.argsArray[index], ops);
  if (!transforms) return;
  // Isolated transparency groups draw onto temporary canvases with local origins.
  const matrix = [...gfx.groupStack.filter(Boolean), gfx.ctx].reduce((parent, context) => {
    const { a, b, c, d, e, f } = context.getTransform();
    return util.transform(parent, [a, b, c, d, e, f]);
  }, [1, 0, 0, 1, 0, 0]);
  const clip = gfx.dependencyTracker.clipBox;
  groups.set(index, transforms.map(transform => {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    util.axialAlignedBoundingBox([0, 0, 1, 1], util.transform(matrix, transform), box);
    return [Math.max(box[0], clip[0]) / canvas.width, Math.max(box[1], clip[1]) / canvas.height,
      Math.min(box[2], clip[2]) / canvas.width, Math.min(box[3], clip[3]) / canvas.height];
  }));
}

async function render(page, canvas, viewport, operation, options, inspect) {
  const task = page.render({
    canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff', annotationMode: 0,
    operationsFilter: inspect ? index => {
      inspect(task._internalRenderTask, index);
      return true;
    } : null,
    ...options
  });
  operation.renderTask = task;
  try {
    await task.promise;
    operation.check();
    // Read the same pinned PDF.js display list used by the PDF-to-Word renderer.
    const list = task._internalRenderTask?.operatorList;
    if (!list?.lastChunk) throw captureError('failed');
    return list;
  } finally {
    operation.renderTask = null;
  }
}

function paintedTextOperators(list, bounds, ops) {
  const textPaint = new Set([ops.showText, ops.showSpacedText, ops.nextLineShowText, ops.nextLineSetSpacingShowText]);
  return list.fnArray.flatMap((code, index) => {
    const box = textPaint.has(code) && boundsAt(bounds, index);
    return box ? [{ index, box }] : [];
  });
}

function excludeScanText(list, ops, paintedText, scans) {
  const affected = new Map();
  for (const { index, box: [left, top, right, bottom] } of paintedText) {
    const overlapping = scans.filter(({ crop: { x, y, width, height } }) =>
      left < x + width && right > x && top < y + height && bottom > y);
    if (overlapping.length) affected.set(index, overlapping);
  }
  if (!affected.size) return new Set();

  const names = Object.fromEntries(Object.entries(ops).map(([name, code]) => [code, name]));
  const operations = list.fnArray.map((code, index) => ({ name: names[code] ?? '', args: list.argsArray[index] }));
  const visible = new Set(paintedText.map(({ index }) => index));
  const excluded = new Set();
  // PDF text clipping modes add glyphs to the clip path and must keep their
  // paint operators intact. Unreadable crops can use the partial-result flow.
  if (!operations.some(({ name, args }) => name === 'setTextRenderingMode' && args[0] >= 4)) {
    for (const group of independentTextGroups(operations, { relativeMoves: true })) {
      if (group.some(index => affected.has(index)) && group.every(index => !visible.has(index) || affected.has(index))) {
        for (const index of group) excluded.add(index);
      }
    }
  }
  for (const [index, overlapping] of affected) {
    if (excluded.has(index)) continue;
    for (const section of overlapping) section.unreadable = true;
  }
  return excluded;
}

export async function withPdfTableSections(pdf, pageNumber, operation, readSections, { hasOcr } = {}) {
  operation.check();
  const page = await pdf.getPage(pageNumber);
  let canvas;
  try {
    operation.check();
    const [{ items }, { OPS, Util }, rawList] = await Promise.all([
      page.getTextContent(), import('pdfjs-dist/legacy/build/pdf.mjs'), page.getOperatorList({ annotationMode: 0 })
    ]);
    operation.check();
    const images = imageOperators(OPS);
    const base = page.getViewport({ scale: 1 });
    const rulings = tableRulings(rawList, OPS, Util);
    if (!rawList.fnArray.some(code => images.has(code))) {
      return await readSections(planPdfTableSections(items, base, [], [], rulings));
    }
    const viewport = pageViewport(page);
    canvas = makeCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    // Cleanup can rebuild the display list with different operator indexes on retry.
    page.recordedBBoxes = null;
    const groups = new Map();
    // PDF.js records a union for grouped draws, which can include unrelated page content.
    const list = await render(page, canvas, viewport, operation, { recordOperations: true },
      (task, index) => groupedImageBounds(task, index, canvas, OPS, Util, groups));
    const bounds = page.recordedBBoxes;
    if (!bounds || bounds.length < list.fnArray.length) throw captureError('failed');
    const boxes = list.fnArray.flatMap((code, index) => {
      if (!images.has(code)) return [];
      const box = boundsAt(bounds, index);
      if (!box) return [];
      const members = groups.get(index);
      return (members ?? [box]).flatMap(([x1, y1, x2, y2]) => {
        const left = Math.max(x1, box[0]);
        const top = Math.max(y1, box[1]);
        const right = Math.min(x2, box[2]);
        const bottom = Math.min(y2, box[3]);
        return right > left && bottom > top
          ? [[left * base.width, top * base.height, right * base.width, bottom * base.height]] : [];
      });
    });
    const paintedText = paintedTextOperators(list, bounds, OPS);
    const plan = planPdfTableSections(items, base, boxes, paintedText.map(({ box: [left, top, right, bottom] }) =>
      [left * base.width, top * base.height, right * base.width, bottom * base.height]), rulings);
    if (hasOcr) {
      const excluded = excludeScanText(list, OPS, paintedText, plan.scans);
      if (excluded.size) {
        // Render the raster under native text without duplicating those cells in OCR.
        const filtered = await render(page, canvas, viewport, operation, { operationsFilter: index => !excluded.has(index) });
        if (filtered !== list) {
          for (const section of plan.scans) section.unreadable = true;
        }
      }
    }
    return await readSections(plan, canvas);
  } finally {
    if (canvas) page.recordedBBoxes = null;
    releaseCanvas(canvas);
    page.cleanup();
  }
}
