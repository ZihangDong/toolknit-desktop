export const OCR_EDIT_LIMITS = Object.freeze({ inputBytes: 24 * 1024 * 1024, pages: 20, pagePixels: 12_000_000, totalPixels: 48_000_000, side: 12000, regions: 1000, text: 2000, outputBytes: 128 * 1024 * 1024 });
export const PREVIEW_ZOOM_LEVELS = Object.freeze([.125, .25, .33, .5, .67, .75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4]);
export const EDIT_FONTS = Object.freeze({ sans: '"ToolKnit OCR Sans", sans-serif', serif: '"SimSun", "Songti SC", serif', mono: '"Consolas", monospace' });
const localFonts = new Map();
export function registerEditFont(family, hasGlyph) { const id = `local-${crypto.randomUUID()}`; localFonts.set(id, { family: `"${family}"`, hasGlyph }); return id; }
export function removeEditFont(id) { localFonts.delete(id); }
export function editFontFamily(id) { return localFonts.get(id)?.family || EDIT_FONTS[id] || EDIT_FONTS.sans; }
export function editCanvasFont(id, size, bold) { return `${bold ? 700 : 400} ${size}px ${editFontFamily(id)}`; }
export function editFontSupportsText(id, text) { const hasGlyph = localFonts.get(id)?.hasGlyph; return !hasGlyph || Array.from(text).every(char => /\s/u.test(char) || hasGlyph(char.codePointAt(0))); }
export const editError = code => {
  const error = new Error(`ocr-edit:${code}`);
  if (code === 'cancelled') { error.name = 'AbortError'; error.code = 'CANCELLED'; }
  return error;
};
export function validateEditInput(file) {
  if (!/\.(png|jpe?g|webp|bmp|pdf)$/i.test(file?.name || '')) throw editError('type');
  if (!Number.isFinite(file.size) || file.size <= 0 || file.size > OCR_EDIT_LIMITS.inputBytes) throw editError('size');
}
export function validateEditDimensions(width, height, total = 0) {
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= OCR_EDIT_LIMITS.side) || width * height > OCR_EDIT_LIMITS.pagePixels || total + width * height > OCR_EDIT_LIMITS.totalPixels) throw editError('pixels');
}
const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
export function normalizeRegion(input, width, height) {
  const x = Number(input.x), y = Number(input.y), w = Number(input.width), h = Number(input.height), angle = Number(input.angle || 0);
  if (![x,y,w,h,angle].every(Number.isFinite) || w < 2 || h < 2 || x < 0 || y < 0 || x + w > width + .01 || y + h > height + .01 || Math.abs(angle) > 180) throw editError('geometry');
  const text = String(input.text ?? ''); if (text.length > OCR_EDIT_LIMITS.text) throw editError('text');
  const size = Number(input.size ?? h * .8); if (!Number.isFinite(size) || size < 4 || size > 600) throw editError('font');
  const repair = ['preserve', 'solid', 'edge', 'patch'].includes(input.repair) ? input.repair : 'solid';
  const sampleX = Number(input.sampleX ?? 0), sampleY = Number(input.sampleY ?? 0);
  if (![sampleX, sampleY].every(Number.isFinite) || sampleX < 0 || sampleY < 0 || (repair === 'patch' && (Math.floor(sampleX) + Math.ceil(x + w) - Math.floor(x) > width || Math.floor(sampleY) + Math.ceil(y + h) - Math.floor(y) > height))) throw editError('sample');
  const sourceForeground = color(input.sourceForeground, null);
  const foregroundMode = input.foregroundMode === 'sample' && sourceForeground ? 'sample' : 'custom';
  return { id: String(input.id || crypto.randomUUID()), original: String(input.original ?? text), x,y,width:w,height:h, angle,
    repair, sampleX, sampleY, protect: !!input.protect, direction: input.direction === 'vertical' ? 'vertical' : 'horizontal',
    text, size, font: Object.hasOwn(EDIT_FONTS, input.font) || localFonts.has(input.font) ? input.font : 'sans',
    bold: input.bold === true, sourceBold: input.sourceBold === true,
    sourceCuts: input.sourceCuts || [],
    ...(Number.isFinite(input.paintOrder) && { paintOrder:input.paintOrder }),
    ...(input.sourceAreas?.length && { sourceAreas:input.sourceAreas }),
    eraseOriginal: input.eraseOriginal ?? Boolean(input.original ?? text),
    foreground: foregroundMode === 'sample' ? sourceForeground : color(input.foreground, '#111111'),
    sourceForeground, foregroundMode,
    background: color(input.background, '#ffffff'), edited: !!input.edited, manual: !!input.manual };
}

export function paintRegions(regions) {
  return regions.flatMap(region => region.parts || [region])
    .sort((a, b) => (a.paintOrder ?? Number.MAX_SAFE_INTEGER) - (b.paintOrder ?? Number.MAX_SAFE_INTEGER));
}

export function readingRows(regions) {
  const ordered = [...regions].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (let start = 0; start < ordered.length;) {
    const anchor = ordered[start];
    let end = start + 1;
    while (end < ordered.length && ordered[end].y - anchor.y < Math.min(anchor.height, ordered[end].height) / 2) end++;
    rows.push(ordered.slice(start, end).sort((a, b) => a.x - b.x || a.y - b.y));
    start = end;
  }
  return rows;
}
export function extractRegionText(regions) {
  return readingRows(regions.filter(region => region.text.trim()))
    .map(row => row.map(region => region.text.trim()).join(' ')).join('\n');
}
export function regionsFromOcr(result, width, height) {
  if (!result || !Array.isArray(result.lines) || result.lines.length > OCR_EDIT_LIMITS.regions || !(result.width > 0) || !(result.height > 0)) throw editError('result');
  const sx = width / result.width, sy = height / result.height;
  try { return result.lines.map((line, index) => {
    const x = Math.max(0, Number(line.x) * sx), y = Math.max(0, Number(line.y) * sy);
    const region = normalizeRegion({ ...line, id: `ocr-${index}`, x, y, width: Math.min(width - x, line.width * sx), height: Math.min(height - y, line.height * sy), size: Math.min(600, Math.max(4, line.height * sy * .8)), repair: 'preserve', edited: false, manual: false, sourceBold: line.bold === true, sourceCuts: [], eraseOriginal: undefined }, width, height);
    region.sourceCuts = ocrSourceCuts(line.words, region.original, sx, region);
    return region;
  }); } catch { throw editError('result'); }
}

function ocrSourceCuts(words, text, scale, region) {
  if (!Array.isArray(words) || words.length < 2 || words.length > 512 || words.some(word =>
    typeof word?.text !== 'string' || !Number.isFinite(word.x + word.width) || !(word.width > 0))) return [];
  const raw = words.map(word => word.text).join('');
  if (raw.trim() !== text) return [];
  const leading = raw.length - raw.trimStart().length;
  const cuts = [];
  let index = -leading;
  let lastX = region.x;
  for (let n = 0; n < words.length - 1; n++) {
    index += words[n].text.length;
    const x = (words[n].x + words[n].width + words[n + 1].x) * scale / 2;
    if (index <= 0 || index >= text.length || x <= lastX || x >= region.x + region.width) continue;
    cuts.push({ index, x });
    lastX = x;
  }
  return cuts;
}
export function rotatedSize(width, height, rotation) { return rotation % 180 ? { width: height, height: width } : { width, height }; }
export function rotateRect(box, width, height, rotation) {
  switch ((rotation % 360 + 360) % 360) {
    case 90: return { x: height - box.y - box.height, y: box.x, width: box.height, height: box.width };
    case 180: return { x: width - box.x - box.width, y: height - box.y - box.height, width: box.width, height: box.height };
    case 270: return { x: box.y, y: width - box.x - box.width, width: box.height, height: box.width };
    default: return { x: box.x, y: box.y, width: box.width, height: box.height };
  }
}
/** Snapshots hold edit metadata only; the immutable source pixels are shared. */
export function createEditHistory(initial, limit = 40) {
  let entries = [JSON.stringify(initial)], at = 0;
  return { push(value) { const next = JSON.stringify(value); if (next === entries[at]) return; entries = entries.slice(0, at + 1); entries.push(next); if (entries.length > limit) entries.shift(); at = entries.length - 1; },
    undo() { if (at > 0) at--; return JSON.parse(entries[at]); }, redo() { if (at < entries.length - 1) at++; return JSON.parse(entries[at]); }, get canUndo() { return at > 0; }, get canRedo() { return at < entries.length - 1; } };
}
export function editOutputName(name, extension, page) { return `${String(name).replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0,100).replace(/[. ]+$/, '') || 'scan'}-edited${page ? `-${page}` : ''}.${extension}`; }
