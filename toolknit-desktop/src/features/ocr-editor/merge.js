import { editError, normalizeRegion, paintRegions, readingRows } from './core.js';

function joinedText(rows, key) {
  return rows.map(row => {
    let text = '';
    let preceding;
    for (const region of row) {
      const piece = region[key];
      if (!piece.trim()) continue;
      const needsSpace = preceding && !/\s$/u.test(text) && !/^\s/u.test(piece) &&
        region.x - preceding.x - preceding.width > Math.min(preceding.size, region.size) * .12;
      text += (needsSpace ? ' ' : '') + piece;
      preceding = region;
    }
    return text.trim();
  }).filter(Boolean).join('\n');
}

function originalAreas(parts) {
  return parts.flatMap(part => {
    if (part.sourceAreas) return part.sourceAreas;
    if (!part.eraseOriginal) return [];
    const { x, y, width, height, sourceForeground } = part;
    return [{ x, y, width, height, sourceForeground }];
  });
}

export function mergeTextRegions(source, regions, selection) {
  if (selection.size < 2) throw editError('merge-selection');
  const ranks = new Map(paintRegions(regions).map((part, index) => [part, index]));
  const ordered = regions.map(region => region.parts
    ? { ...region, parts:region.parts.map(part => ({ ...part, paintOrder:ranks.get(part) })) }
    : { ...region, paintOrder:ranks.get(region) });
  const parts = ordered.filter((_, index) => selection.has(index)).flatMap(region => region.parts || [region]);
  const rows = readingRows(parts);
  const first = rows[0][0];
  const x = Math.min(...parts.map(part => part.x)), y = Math.min(...parts.map(part => part.y));
  const right = Math.max(...parts.map(part => part.x + part.width));
  const bottom = Math.max(...parts.map(part => part.y + part.height));
  const sourceAreas = originalAreas(parts);
  const merged = normalizeRegion({
    ...first, id:undefined, x, y, width:right-x, height:bottom-y, angle:0, direction:'horizontal',
    text:joinedText(rows,'text'), original:joinedText(rows,'original'), edited:false,
    eraseOriginal:sourceAreas.length > 0, sourceAreas, repair:'preserve', protect:false, sourceCuts:[],
    paintOrder:Math.max(...parts.map(part => part.paintOrder)), manual:parts.every(part => part.manual),
  }, source.width, source.height);
  merged.parts = parts;
  const firstIndex = Math.min(...selection);
  return {
    index:firstIndex,
    regions:ordered.flatMap((region, index) => index === firstIndex ? [merged] : selection.has(index) ? [] : [region]),
  };
}
