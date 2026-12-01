import { PDFDocument } from 'pdf-lib';
import { regionsFromOcr } from '../ocr-editor/core.js';
import { captureError, capturePage, normalizedBox, openPdf, pageViewport, pixelBox, pngBytes, releaseCanvas } from './media.js';
import { renderedGlyphs } from './pdf-glyphs.js';

const byteBudget = 64 * 1024 * 1024;
const compact = text => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const patterns = {
  phone: /(?<!\d)(?:(?:\+?86)[-–]?)?1[3-9]\d[-–]?\d{4}[-–]?\d{4}(?!\d)/gu,
  identity: /(?<!\d)\d{6}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dx](?!\d)/gu
};

function enclosingBox(boxes) {
  const x = Math.min(...boxes.map(box => box.x));
  const y = Math.min(...boxes.map(box => box.y));
  return {
    x, y, width: Math.max(...boxes.map(box => box.x + box.width)) - x,
    height: Math.max(...boxes.map(box => box.y + box.height)) - y
  };
}

function matchedBox(part, start, end) {
  if (part.rangeBox) return part.rangeBox(start, end);
  const boxes = [];
  let offset = 0;
  for (const glyph of part.glyphs || []) {
    const next = offset + compact(glyph.text).length;
    if (next > offset && start < next && end > offset) {
      // Multiple Unicode characters can share a single painted glyph.
      // A ligature cannot be split without masking the adjoining character.
      if (!glyph.box || start > offset || end < next) return null;
      boxes.push(glyph.box);
    }
    offset = next;
  }
  return end <= offset && boxes.length ? enclosingBox(boxes) : null;
}

function scanBoundaries(canvas, region, centers) {
  const left = Math.floor(region.x);
  const top = Math.floor(region.y);
  const right = Math.ceil(region.x + region.width);
  const bottom = Math.ceil(region.y + region.height);
  const { data, width, height } = canvas.getContext('2d').getImageData(left, top, right - left, bottom - top);
  const clear = new Set();
  for (let x = 0; x < width; x++) {
    const start = x * 4;
    const end = start + (height - 1) * width * 4;
    if ([0, 1, 2].some(channel => Math.abs(data[start + channel] - data[end + channel]) > 15)) continue;
    let clearColumn = true;
    for (let y = 1; y < height - 1 && clearColumn; y++) {
      const pixel = start + y * width * 4;
      clearColumn = [0, 1, 2].every(channel => Math.abs(data[pixel + channel] - data[start + channel]) <= 15);
    }
    if (clearColumn) clear.add(left + x);
  }
  const edges = [left];
  for (let i = 1; i < centers.length; i++) {
    const middle = (centers[i - 1] + centers[i]) / 2;
    let edge;
    for (let x = Math.ceil(centers[i - 1]); x < centers[i]; x++) {
      if (clear.has(x) && (edge === undefined || Math.abs(x - middle) < Math.abs(edge - middle))) edge = x;
    }
    edges.push(edge);
  }
  return [...edges, right];
}

export function searchRedactionLines(lines, mode, query) {
  const needle = compact(query);
  const pattern = patterns[mode];
  if (!pattern && !needle) return [];
  const matches = [];
  for (const line of lines) {
    let text = '';
    const spans = [];
    for (const part of line) {
      const value = compact(part.text);
      if (!value.length) continue;
      spans.push({ start: text.length, end: text.length + value.length, part });
      text += value;
    }
    const ranges = [];
    if (pattern) {
      for (const match of text.matchAll(pattern)) ranges.push([match.index, match[0].length]);
    } else {
      for (let start = text.indexOf(needle); start !== -1; start = text.indexOf(needle, start + needle.length)) {
        ranges.push([start, needle.length]);
      }
    }
    for (const [start, length] of ranges) {
      const end = start + length;
      const matched = spans.filter(span => start < span.end && end > span.start);
      const boxes = matched.map(span =>
        matchedBox(span.part, Math.max(0, start - span.start), Math.min(span.end, end) - span.start));
      const located = boxes.every(Boolean);
      matches.push({
        text: text.slice(start, end),
        boxes: located ? boxes : [],
        hints: located ? [] : matched.map(span => span.part.box).filter(Boolean)
      });
    }
  }
  return matches;
}

function glyphLocator(glyphs) {
  let text = '';
  const byOffset = new Map();
  for (const glyph of glyphs) {
    const value = compact(glyph.text || '');
    if (!value) continue;
    byOffset.set(text.length, glyph);
    text += value;
  }
  let cursor = 0;
  return (value, bounds) => {
    if (!bounds) return [];
    const target = compact(value);
    for (let at = text.indexOf(target, cursor); at >= 0; at = text.indexOf(target, at + 1)) {
      const found = [];
      const end = at + target.length;
      let i = at;
      while (i < end) {
        const glyph = byOffset.get(i);
        if (!glyph?.box) break;
        const { x, y, width, height } = glyph.box;
        if (x + width / 2 < bounds.x || x + width / 2 > bounds.x + bounds.width
          || y + height / 2 < bounds.y || y + height / 2 > bounds.y + bounds.height) break;
        found.push(glyph);
        i += compact(glyph.text).length;
      }
      if (i === end) {
        cursor = end;
        return found;
      }
    }
    return [];
  };
}

function textBox(item, viewport, styles, width, height) {
  const [a, b, c, d, x, y] = item.transform;
  const horizontal = Math.hypot(a, b);
  const vertical = Math.hypot(c, d);
  if (!(horizontal > 0 && vertical > 0)) return null;
  const style = styles[item.fontName];
  const up = Math.max(1.08, style?.ascent || 0);
  const down = Math.min(-.32, style?.descent || 0);
  const along = item.width / horizontal;
  const extent = style?.vertical ? [-.8, .8, -item.height / vertical - .3, .8] : [-.2, along + .2, down, up];
  const corners = [extent[0], extent[1]].flatMap(s => [extent[2], extent[3]].map(h =>
    viewport.convertToViewportPoint(x + a * s + c * h, y + b * s + d * h)));
  const xs = corners.map(point => point[0]);
  const ys = corners.map(point => point[1]);
  return normalizedBox(Math.min(...xs) - 2, Math.min(...ys) - 2, Math.max(...xs) + 2, Math.max(...ys) + 2, width, height);
}

export async function pdfSearchLines(pdf, index, operation) {
  if (!pdf) return [];
  const page = await pdf.getPage(index + 1);
  operation.check();
  const viewport = pageViewport(page);
  const { items, styles } = await page.getTextContent();
  operation.check();
  if (!items.some(item => item.str?.trim())) return [];
  const locate = glyphLocator(await renderedGlyphs(page, operation).catch(() => {
    operation.check();
    // Search results still identify the page when the geometry cannot be read.
    return [];
  }));
  const lines = [];
  let line = [];
  let previous;
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    const [a, b, c, d, x, y] = item.transform;
    const scale = Math.hypot(a, b) || 1;
    const base = [a / scale, b / scale];
    if (previous && item.str.trim()) {
      const dx = x - previous.x;
      const dy = y - previous.y;
      const cross = Math.abs(dx * base[1] - dy * base[0]);
      const advance = dx * base[0] + dy * base[1];
      if (cross > .55 * Math.hypot(c, d) || advance < -scale || advance > previous.width + scale * 2) {
        if (line.length) lines.push(line);
        line = [];
      }
    }
    if (item.str.trim()) {
      const box = textBox(item, viewport, styles, Math.ceil(viewport.width), Math.ceil(viewport.height));
      // A rectangular mask across diagonal text can cover neighboring letters.
      const [vx, vy] = viewport.transform;
      const aligned = Math.min(Math.abs(vx * a + viewport.transform[2] * b), Math.abs(vy * a + viewport.transform[3] * b)) < .001;
      line.push({ text: item.str, box, glyphs: aligned ? locate(item.str, box) : [] });
      previous = { x, y, width: item.width };
    }
    if (item.hasEOL) {
      if (line.length) lines.push(line);
      line = [];
      previous = null;
    }
  }
  if (line.length) lines.push(line);
  return lines;
}

export function ocrSearchLines(result, canvas) {
  const width = canvas.width;
  const height = canvas.height;
  return regionsFromOcr(result, width, height).map((region, index) => {
    const line = result.lines[index];
    const scale = width / result.width;
    const tokens = (line.words || []).filter(token => token?.text?.trim());
    const box = normalizedBox(region.x, region.y, region.x + region.width, region.y + region.height, width, height);
    const polygon = line.polygon;
    const flat = Array.isArray(polygon) && polygon.length === 4
      && Math.abs(polygon[0][1] - polygon[1][1]) * height / result.height < region.height * .15;
    const centers = tokens.map(token => (token.x + token.width / 2) * scale);
    const valid = flat && compact(tokens.map(token => token.text).join('')) === compact(region.text)
      && centers.every((value, i) => value > (centers[i - 1] ?? region.x) && value < region.x + region.width);
    if (!valid) return [{ text: region.text, box }];
    const edges = scanBoundaries(canvas, region, centers);
    const offsets = new Map([[0, edges[0]]]);
    let offset = 0;
    tokens.forEach((token, i) => {
      offset += compact(token.text).length;
      offsets.set(offset, edges[i + 1]);
    });
    return [{
      text: region.text, box,
      rangeBox(start, end) {
        const left = offsets.get(start);
        const right = offsets.get(end);
        return left < right ? normalizedBox(left, region.y - 1, right, region.y + region.height + 1, width, height) : null;
      }
    }];
  });
}

const mosaicColors = ['#9aa1ab', '#aeb4bd', '#c4c9d1', '#d5d9df'];

export function coverPixels(canvas, boxes) {
  const ctx = canvas.getContext('2d');
  for (const box of boxes) {
    const { x, y, width, height } = pixelBox(box, canvas.width, canvas.height);
    const tile = Math.max(2, Math.min(16, Math.round(Math.min(width, height) / 3)));
    // Use an opaque pattern independent of the source pixels. Sampling the
    // covered area for colors can preserve a short word or digit's outline.
    for (let row = 0; row < height; row += tile) {
      for (let column = 0; column < width; column += tile) {
        const index = ((row / tile) + 3 * (column / tile) + Math.floor(column / tile / 3)) % mosaicColors.length;
        ctx.fillStyle = mosaicColors[index];
        ctx.fillRect(x + column, y + row, Math.min(tile, width - column), Math.min(tile, height - row));
      }
    }
  }
}

export async function buildRedactedPdf(source, marks, operation, progress) {
  if (!marks.size) throw captureError('marks');
  // Build a new file. Original PDF objects, metadata, links, text and attachments
  // never enter this document. Each embedded image has already had its pixels replaced.
  const output = await PDFDocument.create({ updateMetadata: false });
  let encodedSize = 0;
  for (let index = 0; index < source.count; index++) {
    const { canvas, width, height } = await capturePage(source, index, operation);
    try {
      coverPixels(canvas, marks.get(index) || []);
      const png = await pngBytes(canvas);
      operation.check();
      encodedSize += png.length;
      if (encodedSize > byteBudget) throw captureError('output-size');
      const image = await output.embedPng(png);
      output.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
      await output.flush();
      progress((index + 1) / source.count * 80);
    } finally {
      releaseCanvas(canvas);
    }
  }
  const bytes = await output.save();
  if (bytes.length > byteBudget) throw captureError('output-size');
  const verified = await openPdf(bytes, operation);
  try {
    if (verified.numPages !== source.count || await verified.getAttachments()) throw captureError('verify');
    for (let index = 1; index <= verified.numPages; index++) {
      operation.check();
      const page = await verified.getPage(index);
      const text = await page.getTextContent();
      if (text.items.some(item => item.str?.trim()) || (await page.getAnnotations()).length) throw captureError('verify');
      page.cleanup();
      progress(80 + index / verified.numPages * 20);
    }
  } finally {
    await verified.loadingTask.destroy();
  }
  operation.check();
  return bytes;
}
