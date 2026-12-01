import { makeCanvas, normalizedBox, pageViewport, releaseCanvas } from './media.js';

function glyphBox(context, char, x, y, width, height, stroke) {
  const metrics = context.measureText(char);
  const padding = stroke ? context.lineWidth / 2 : 0;
  const left = x - metrics.actualBoundingBoxLeft - padding;
  const right = x + metrics.actualBoundingBoxRight + padding;
  const top = y - metrics.actualBoundingBoxAscent - padding;
  const bottom = y + metrics.actualBoundingBoxDescent + padding;
  if (!(right > left && bottom > top)) return null;
  const matrix = context.getTransform();
  const points = [[left, top], [right, top], [left, bottom], [right, bottom]]
    .map(([x, y]) => matrix.transformPoint({ x, y }));
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  return normalizedBox(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), width, height);
}

function union(a, b) {
  if (!a || !b) return a || b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y };
}

export async function renderedGlyphs(page, operation) {
  const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  operation.check();
  const viewport = pageViewport(page);
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: 0 });
  operation.check();
  const canvas = makeCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext('2d');
  const located = [];
  let active;
  let part;
  let next;
  let previous;

  function finishText() {
    // Only accept a render operation when every visible glyph was matched to
    // its PDF character. Outlines and rendering into a scratch canvas can skip
    // fillText entirely. Those operations need OCR or manual selection.
    if (active && next === active.length && part.length === active.length) located.push(...part);
    active = null;
    previous = null;
  }

  function record(char, x, y, stroke) {
    if (!active || !char.trim()) return;
    const box = glyphBox(context, char, x, y, canvas.width, canvas.height, stroke);
    if (stroke && previous?.char === char && previous.x === x && previous.y === y) {
      if (previous.entry) previous.entry.box = union(previous.entry.box, box);
      return;
    }
    const expected = active[next++];
    if (expected?.fontChar !== char) {
      active = null;
      return;
    }
    const entry = { text: expected.unicode, box };
    part.push(entry);
    previous = stroke ? null : { char, x, y, entry };
  }

  for (const [name, stroke] of [['fillText', false], ['strokeText', true]]) {
    const method = context[name];
    context[name] = function (char, x, y, ...args) {
      if (this === context) record(char, x, y, stroke);
      return method.call(this, char, x, y, ...args);
    };
  }
  try {
    operation.renderTask = page.render({
      canvasContext: context, viewport, background: '#ffffff', annotationMode: 0,
      operationsFilter(index) {
        finishText();
        if (fnArray[index] === OPS.showText) {
          const glyphs = argsArray[index]?.[0];
          if (Array.isArray(glyphs)) {
            active = glyphs.filter(glyph => typeof glyph?.fontChar === 'string' && glyph.fontChar.trim());
            part = [];
            next = 0;
          }
        }
        return true;
      }
    });
    await operation.renderTask.promise;
    finishText();
    operation.check();
    return located;
  } finally {
    operation.renderTask = null;
    releaseCanvas(canvas);
  }
}
