import { editError } from './core.js';
import { repairTextPixels } from './text-colors.js';

const luminance = data => .2126 * data[0] + .7152 * data[1] + .0722 * data[2];
const rgb = value => [1, 3, 5].map(at => parseInt(value.slice(at, at + 2), 16));

/** Rebuild a selected background from immutable pixels. No remote image service. */
export function repairedRegion(source, region, makeCanvas) {
  if (region.repair === 'preserve') return repairTextPixels(source, region, makeCanvas);
  const x = Math.floor(region.x), y = Math.floor(region.y);
  const width = Math.ceil(region.x + region.width) - x, height = Math.ceil(region.y + region.height) - y;
  if (width * height > 2_000_000) throw editError('repair-size');
  const original = source.getContext('2d'), target = makeCanvas();
  target.width = width; target.height = height;
  const context = target.getContext('2d');
  const image = original.getImageData(x, y, width, height), pixels = image.data;
  const input = new Uint8ClampedArray(pixels);
  const preservation = region.protect ? context.createImageData(width, height) : null;
  const color = rgb(region.background);
  let patch;
  if (region.repair === 'patch') {
    const sx = Math.floor(region.sampleX), sy = Math.floor(region.sampleY);
    if (sx < 0 || sy < 0 || sx + width > source.width || sy + height > source.height) throw editError('sample');
    patch = original.getImageData(sx, sy, width, height).data;
  }
  const edge = (px, py) => original.getImageData(Math.max(0, Math.min(source.width - 1, px)), Math.max(0, Math.min(source.height - 1, py)), 1, 1).data;
  const top = [], bottom = [], left = [], right = [];
  if (region.repair === 'edge') {
    for (let col = 0; col < width; col++) { top.push(edge(x + col, y - 1)); bottom.push(edge(x + col, y + height)); }
    for (let row = 0; row < height; row++) { left.push(edge(x - 1, y + row)); right.push(edge(x + width, y + row)); }
  }
  const lineRows = new Set(), lineColumns = new Set();
  if (region.protect) {
    // Preserve thin dark rules spanning the selection, not solid dark rectangles.
    function thinRuns(length, cross, horizontal, output) {
      const rows = [];
      for (let a = 0; a < length; a++) {
        let dark = 0;
        for (let b = 0; b < cross; b++) {
          const at = (horizontal ? a * width + b : b * width + a) * 4;
          if (luminance(input.subarray(at, at + 3)) < 90) dark++;
        }
        rows.push(dark >= Math.max(8, cross * .9));
      }
      for (let start = 0; start < length;) {
        if (!rows[start]) { start++; continue; }
        let end = start + 1; while (end < length && rows[end]) end++;
        if (end - start <= 4) for (let at = start; at < end; at++) output.add(at);
        start = end;
      }
    }
    thinRuns(height, width, true, lineRows); thinRuns(width, height, false, lineColumns);
  }
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const at = (row * width + col) * 4;
    const r = input[at], g = input[at + 1], b = input[at + 2];
    const saturated = Math.max(r, g, b) - Math.min(r, g, b) > 45 && Math.min(r, g, b) < 210;
    if (region.protect && (saturated || lineRows.has(row) || lineColumns.has(col))) {
      preservation.data.set(input.subarray(at, at + 4), at);
      continue;
    }
    for (let channel = 0; channel < 3; channel++) {
      if (patch) pixels[at + channel] = patch[at + channel];
      else if (region.repair === 'edge') {
        const u = (col + 1) / (width + 1), v = (row + 1) / (height + 1);
        pixels[at + channel] = ((1 - u) * left[row][channel] + u * right[row][channel]
          + (1 - v) * top[col][channel] + v * bottom[col][channel]) / 2;
      } else pixels[at + channel] = color[channel];
    }
    pixels[at + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  let mask;
  if (preservation) { mask = makeCanvas(); mask.width = width; mask.height = height; mask.getContext('2d').putImageData(preservation, 0, 0); }
  return { canvas: target, mask, x, y };
}
