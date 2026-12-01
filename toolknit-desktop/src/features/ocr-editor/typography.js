import { editCanvasFont, editError, normalizeRegion } from './core.js';
import { layoutRegion } from './render.js';
import { sampleTextRegion } from './text-colors.js';

/** Fit the same text at two weights to the observed ink bounds. */
export function estimateSourceBold(text, ink, makeCanvas = () => document.createElement('canvas')) {
  text = text.trim();
  if (!ink || !text || text.length > 96 || /[\r\n]/.test(text)) return null;
  const { left, right, top, bottom, mask, count } = ink;
  const width = right - left, height = bottom - top;
  if (height < 10 || width < 8 || count < 24 || count > width * height * .8) return null;
  const canvas = makeCanvas();
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  try {
    const scores = [false, true].map(bold => {
      context.resetTransform();
      context.clearRect(0, 0, width, height);
      context.font = editCanvasFont('sans', 128, bold);
      const metrics = context.measureText(text);
      const scaleX = width / (metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight);
      const scaleY = height / (metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent);
      if (![scaleX, scaleY].every(value => Number.isFinite(value) && value > 0) ||
        scaleX / scaleY < .65 || scaleX / scaleY > 1.5) return 0;
      context.scale(scaleX, scaleY);
      context.fillText(text, metrics.actualBoundingBoxLeft, metrics.actualBoundingBoxAscent);
      const { data } = context.getImageData(0, 0, width, height);
      let intersection = 0, total = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] < 118) continue;
        total++;
        intersection += mask[(y + top) * ink.width + x + left];
      }
      return 2 * intersection / (total + count);
    });
    const [normal, bold] = scores;
    if (Math.max(normal, bold) < .57 || Math.abs(bold - normal) < .035) return null;
    return bold > normal;
  } finally { canvas.width = canvas.height = 1; }
}

const segmenter = new Intl.Segmenter(undefined, { granularity:'grapheme' });
const boundaries = text => [...Array.from(segmenter.segment(text), part => part.index), text.length];

function lowInkCut(ink, proposed, radius) {
  if (!ink) return proposed;
  const center = Math.round(proposed - ink.x);
  let best = proposed, bestCost = Infinity;
  for (let x = Math.max(ink.left + 1, center - radius); x <= Math.min(ink.right - 1, center + radius); x++) {
    const cost = (ink.columns[x - 1] + ink.columns[x]) * 2 + Math.abs(x - center);
    if (cost < bestCost) { best = ink.x + x; bestCost = cost; }
  }
  return best;
}

function originalTextIndexes(region, indexes, cuts) {
  const { original, text, x, width } = region;
  if (original === text) return indexes;
  const known = (region.sourceCuts || []).filter(cut => cut.x > x && cut.x < x + width);
  const positions = boundaries(original);
  const candidates = known.length ? [{ index:0, x }, ...known, { index:original.length, x:x + width }] :
    positions.map((index, i) => ({ index, x:x + width * i / Math.max(1, positions.length - 1) }));
  const nearest = position => candidates.reduce((best, cut) =>
    Math.abs(cut.x - position) < Math.abs(best.x - position) ? cut : best).index;
  return [0, ...cuts.map(nearest), original.length];
}

export function splitTextRegion(source, region, start, end) {
  if (region.direction !== 'horizontal' || region.angle || /[\r\n]/.test(region.text)) throw editError('split-line');
  const indexes = [...new Set([0, start, end, region.text.length])].sort((a, b) => a - b);
  const valid = new Set(boundaries(region.text));
  const texts = indexes.slice(1).map((tail, index) => region.text.slice(indexes[index], tail));
  if (texts.length < 2 || indexes.some(index => !valid.has(index)) || texts.some(text => !text.trim())) throw editError('split-selection');

  const context = source.getContext('2d');
  const layout = layoutRegion(context, region);
  if (region.edited && layout.lines.length !== 1) throw editError('split-line');
  const original = region.original;
  const { ink } = !region.edited && original
    ? sampleTextRegion(source, region, true, true) : { ink:null };
  const totalAdvance = context.measureText(region.text).width;
  const inkLeft = ink ? ink.x + ink.left : region.x;
  const inkWidth = ink ? ink.right - ink.left : region.width;
  const cutRadius = Math.max(2, Math.min(8, Math.round(region.height * .2)));
  const cuts = indexes.slice(1, -1).map(index => {
    const prefix = context.measureText(region.text.slice(0, index)).width;
    if (region.edited) return region.x + prefix;
    const sourceX = region.sourceCuts?.find(cut => cut.index === index)?.x;
    const estimate = inkLeft + inkWidth * prefix / Math.max(1, totalAdvance);
    return lowInkCut(ink, sourceX ?? estimate, cutRadius);
  });
  const edges = [region.x, ...cuts, region.x + region.width];
  if (edges.slice(1).some((edge, index) => edge - edges[index] < 2)) throw editError('split-geometry');

  const sourceIndexes = originalTextIndexes(region, indexes, cuts);

  return texts.map((text, index) => {
    const x = edges[index], width = edges[index + 1] - x;
    const from = sourceIndexes[index], to = sourceIndexes[index + 1];
    const sourceCuts = (region.sourceCuts || []).filter(cut => cut.index > from && cut.index < to &&
      cut.x > x && cut.x < x + width).map(cut => ({ index:cut.index - from, x:cut.x }));
    const textWidth = context.measureText(text).width;
    const size = region.edited ? region.size :
      Math.max(4, Math.floor(Math.min(region.size, region.size * width / Math.max(1, textWidth)) * 10) / 10);
    const sampleX = region.repair === 'patch'
      ? region.sampleX + Math.floor(x) - Math.floor(region.x) : region.sampleX;
    return normalizeRegion({ ...region, id:index ? undefined : region.id, text, x, width, size, sourceCuts,
      original:original.slice(from, to), sampleX }, source.width, source.height);
  });
}
