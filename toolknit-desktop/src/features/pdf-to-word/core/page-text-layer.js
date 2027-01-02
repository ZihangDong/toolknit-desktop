// SPDX-License-Identifier: MIT
// Copyright 2026 Zihang Dong.
// Licensed under the MIT License; see LICENSE and NOTICE.
import { bottom, contains, right, union } from './geometry.js';
import { independentTextGroups } from './text-paint-groups.js';
import { MAX_POSITIONED_FRAMES } from './positioned-budget.js';

// Allow only hairline diagonal hatching and a panel grazing the bottom
// bearing. Any other subsequent paint disqualifies the entire text draw.
export function isBackdropDecoration(paint, item, bounds) {
  if (paint.path) return paint.path.paint === 'stroke' && paint.strokeWidth <= .5
    && paint.rect.height >= bounds.height * .75 && paint.rect.width > item.size;
  return Boolean(paint.fillColor || paint.color) && paint.rect.width >= bounds.width * .5
    && paint.rect.y > item.baseline && bottom(item.rect) - paint.rect.y <= Math.min(.35, item.size * .04);
}

// Check the composited PDF, including white lettering on curved or hatched
// panels. A monochrome area or an invisible glyph is not evidence of text.
function visibleInk({ pixels, width, height }, bounds) {
  const sx = width / bounds.width, sy = height / bounds.height;
  let remaining = pixels.length / 4;
  return (rect, color) => {
    const x0 = Math.max(0, Math.floor(rect.x * sx)), x1 = Math.min(width, Math.ceil(right(rect) * sx));
    const y0 = Math.max(0, Math.floor(rect.y * sy)), y1 = Math.min(height, Math.ceil(bottom(rect) * sy));
    const rgb = parseInt(color, 16);
    let ink = false, contrast = false;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (--remaining < 0) return false;
      const i = (y * width + x) * 4;
      const delta = Math.max(Math.abs(pixels[i] - (rgb >> 16)), Math.abs(pixels[i + 1] - (rgb >> 8 & 255)),
        Math.abs(pixels[i + 2] - (rgb & 255)));
      if (delta < 48) ink = true;
      if (delta > 72) contrast = true;
      if (ink && contrast) return true;
    }
    return false;
  };
}

// A producer can change font subsets in the middle of a word. Preserve
// the source IDs but give the editor a continuous run on one baseline.
function joinRuns(draws) {
  const runs = [];
  for (const item of draws) {
    const font = item.font.replace(/^[A-Z]{6}\+/, '');
    const prev = runs.at(-1);
    const gap = prev && item.baselineX - prev.baselineX - prev.advanceWidth;
    if (prev && prev.font === font && prev.size === item.size && prev.color === item.color
      && prev.bold === item.bold && prev.italic === item.italic && Math.abs(prev.baseline - item.baseline) < .01
      && gap >= -.01 && gap <= item.size * .5) {
      prev.text += (gap > item.size * .2 ? ' ' : '') + item.text;
      prev.rect = union([prev.rect, item.rect]);
      prev.advanceRect = union([prev.advanceRect, item.advanceRect]);
      prev.advanceWidth = item.baselineX + item.advanceWidth - prev.baselineX;
      prev.sourceIds.push(item.id);
    } else {
      runs.push({ id: item.id, type: 'text', sourceIds: [item.id], order: item.order, text: item.text,
        font, fontFamily: item.fontFamily, bold: item.bold, italic: item.italic, size: item.size, color: item.color,
        baseline: item.baseline, baselineX: item.baselineX, advanceWidth: item.advanceWidth, advanceRect: item.advanceRect,
        rect: item.rect, preciseInk: true, raster: false, nativePageText: true });
    }
  }
  return runs;
}

/** A page-sized vector fill can connect otherwise independent text, photos
 * and rules into one figure. Re-render that figure without complete text
 * groups, retaining every ambiguous group in the original pixels. */
export function recoverPageTextLayer({ items, text, sources, operations, graphics, bounds, rendered, pageInk }) {
  const image = items[0], paper = graphics[0];
  if (items.length !== 1 || image.type !== 'image' || image.role !== 'figure'
    || !paper?.fillRect || !paper.opaque || !contains(paper.rect, bounds) || !contains(image.rect, bounds)
    || !text.length || text.length > 5000 || !text.some(t => /\p{Script=Han}|\p{L}{3,}\s+\p{L}{3,}/u.test(t.text))
    || graphics.some(g => !g.fillColor && !g.path && g.rect.width * g.rect.height > bounds.width * bounds.height * .5)
    || image.reasons.some(r => !['complex-text', 'overlapping-graphics'].includes(r))
    || rendered.pixels.length !== rendered.width * rendered.height * 4) return null;
  const owned = new Set(image.sourceIds), byOrder = new Map(text.map(item => [item.order, item]));
  const redraws = new Set(sources.filter(source => source.disposition === 'redraw').map(source => source.equivalentTo));
  const visible = visibleInk(rendered, bounds), restored = [], indexes = [], selected = new Set();
  for (const group of independentTextGroups(operations)) {
    // Removing a draw changes the pen position of every following draw in
    // the group. Only a plain spacing operation may lack a source record.
    if (group.some(i => !byOrder.has(i) && !operations[i].args?.[0]?.every?.(g =>
      typeof g === 'number' || g?.isSpace && g.unicode === ' '))) continue;
    const draws = group.map(i => byOrder.get(i)).filter(Boolean);
    if (!draws.length || draws.some(item => !owned.has(item.id) || redraws.has(item.id)
      || item.order <= paper.order || item.alphabet || item.radicalPart || item.delimiterPart
      || item.mathStyleUncertain || item.horizontalScale !== 1 || !item.preciseInk || item.advanceWidth <= 0
      || /[\p{Cc}\uFFFD∫∑√]/u.test(item.text) || !contains(image.rect, item.rect)
      || !pageInk.get(item.id)?.every(rect => visible(rect, item.color)))) continue;
    indexes.push(...group);
    draws.forEach(item => selected.add(item.id));
    restored.push(...joinRuns(draws));
  }
  if (!restored.length || restored.length > MAX_POSITIONED_FRAMES) return null;
  for (const source of sources) if (selected.has(source.id)) source.disposition = 'editable';
  return { count: 1, items: [{ ...image, nativePageBackdrop: true,
    backgroundPaintIndexes: indexes, sourceIds: image.sourceIds.filter(id => !selected.has(id)) }, ...restored] };
}
