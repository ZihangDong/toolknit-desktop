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

function marginTextOperators(list, bounds, ops, masks) {
  const names = Object.fromEntries(Object.entries(ops).map(([name, code]) => [code, name]));
  const operations = list.fnArray.map((code, index) => ({ name: names[code] ?? '', args: list.argsArray[index] }));
  // PDF.js quantizes to a 256-step grid and font fallback can slightly extend the glyphs.
  const tolerance = 4 / 256;
  const matches = index => {
    const box = boundsAt(bounds, index);
    return box && masks.some(({ x, y, width, height }) =>
      box[0] >= x - tolerance && box[1] >= y - tolerance
      && box[2] <= x + width + tolerance && box[3] <= y + height + tolerance);
  };
  const excluded = new Set();
  for (const group of independentTextGroups(operations, { relativeMoves: true })) {
    const visible = group.filter(index => boundsAt(bounds, index));
    if (visible.length && visible.every(matches)) {
      for (const index of group) excluded.add(index);
    }
  }
  const textPaint = new Set([ops.showText, ops.showSpacedText, ops.nextLineShowText, ops.nextLineSetSpacingShowText]);
  if (list.fnArray.some((code, index) => textPaint.has(code) && matches(index) && !excluded.has(index))) {
    throw captureError('table-recognition-incomplete');
  }
  return excluded;
}

export async function withPdfTableSections(pdf, pageNumber, operation, readSections, options = {}) {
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
    if (!rawList.fnArray.some(code => images.has(code))) {
      return await readSections(planPdfTableSections(items, base, [], options));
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
    const sections = planPdfTableSections(items, base, boxes, options);
    const masks = sections.flatMap(section => section.masks ?? []);
    if (masks.length) {
      const excluded = marginTextOperators(list, bounds, OPS, masks);
      if (excluded.size) {
        // Removing text paint operations preserves the pixels underneath them.
        const filtered = await render(page, canvas, viewport, operation, { operationsFilter: index => !excluded.has(index) });
        if (filtered !== list) throw captureError('table-recognition-incomplete');
      }
    }
    return await readSections(sections, canvas);
  } finally {
    if (canvas) page.recordedBBoxes = null;
    releaseCanvas(canvas);
    page.cleanup();
  }
}
