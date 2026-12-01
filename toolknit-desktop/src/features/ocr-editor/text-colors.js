import { editError } from './core.js';

const MAX_REPAIR_PIXELS = 2_000_000;
const hex = channels => '#' + channels.map(value => Math.round(value).toString(16).padStart(2, '0')).join('');
const rgb = value => [1, 3, 5].map(offset => parseInt(value.slice(offset, offset + 2), 16));

function regionPixels(source, region, maxPixels = Infinity) {
  const x = Math.floor(region.x), y = Math.floor(region.y);
  const width = Math.min(source.width, Math.ceil(region.x + region.width)) - x;
  const height = Math.min(source.height, Math.ceil(region.y + region.height)) - y;
  if (width * height > maxPixels) throw editError('repair-size');
  const left = Math.max(0, x - 1), top = Math.max(0, y - 1);
  const right = Math.min(source.width - 1, x + width);
  const bottom = Math.min(source.height - 1, y + height);
  const stride = right - left + 1;
  const { data } = source.getContext('2d').getImageData(left, top, stride, bottom - top + 1);
  // The editor displays transparent source pixels over white.
  for (let index = 0; index < data.length; index += 4) {
    const transparent = 1 - data[index + 3] / 255;
    if (transparent) for (let channel = 0; channel < 3; channel++) {
      data[index + channel] += (255 - data[index + channel]) * transparent;
    }
  }
  const at = (column, row) => ((y + row - top) * stride + x + column - left) * 4;
  const hasSide = [left < x, right >= x + width, top < y, bottom >= y + height];
  const samples = [[], [], []];
  const sampleSide = (side, index) => {
    if (!hasSide[side] && hasSide.some(Boolean)) return;
    for (let channel = 0; channel < 3; channel++) samples[channel].push(data[index + channel]);
  };
  const edges = (column, row) => [
    at(hasSide[0] ? -1 : 0, row), at(hasSide[1] ? width : width - 1, row),
    at(column, hasSide[2] ? -1 : 0), at(column, hasSide[3] ? height : height - 1)
  ];
  for (let step = 0; step <= 16; step++) {
    edges(Math.round((width - 1) * step / 16), Math.round((height - 1) * step / 16)).forEach(
      (index, side) => sampleSide(side, index)
    );
  }
  const background = samples.map(values => values.sort((a, b) => a - b)[values.length >> 1]);
  const flat = samples.every(values => values.at(-1) === values[0]);
  const availableAxes = Number(hasSide[0] || hasSide[1]) + Number(hasSide[2] || hasSide[3]);
  function estimate(column, row, channel) {
    if (!availableAxes) return background[channel];
    const horizontal = (column + 1) / (width + 1), vertical = (row + 1) / (height + 1);
    let value = 0;
    if (hasSide[0] || hasSide[1]) {
      const first = data[at(hasSide[0] ? -1 : width, row) + channel];
      const last = data[at(hasSide[1] ? width : -1, row) + channel];
      value += first + (last - first) * horizontal;
    }
    if (hasSide[2] || hasSide[3]) {
      const first = data[at(column, hasSide[2] ? -1 : height) + channel];
      const last = data[at(column, hasSide[3] ? height : -1) + channel];
      value += first + (last - first) * vertical;
    }
    return value / availableAxes;
  }
  return { x, y, width, height, at, data, background, flat, estimate };
}

function foregroundFromPixels({ width, height, at, data, estimate }) {
  const groups = new Map();
  const step = Math.max(1, Math.floor(Math.sqrt(width * height / 8192)));
  for (let row = 0; row < height; row += step) for (let column = 0; column < width; column += step) {
    const index = at(column, row);
    const red = data[index], green = data[index + 1], blue = data[index + 2];
    const contrast = Math.hypot(red - estimate(column, row, 0),
      green - estimate(column, row, 1), blue - estimate(column, row, 2));
    if (contrast < 24 || data[index + 3] < 128) continue;
    const key = (red >> 5) * 64 + (green >> 5) * 8 + (blue >> 5);
    const group = groups.get(key) || { count: 0, score: 0, colors: new Map() };
    // Solid glyph interiors win over the more numerous anti-aliased shades.
    const weight = contrast * contrast;
    group.count++;
    group.score += weight;
    const color = (red << 16) | (green << 8) | blue;
    group.colors.set(color, (group.colors.get(color) || 0) + weight);
    groups.set(key, group);
  }
  let best;
  for (const group of groups.values()) {
    if (group.count >= 2 && (!best || group.score > best.score)) best = group;
  }
  if (!best) return null;
  let color, score = -1;
  for (const [candidate, weight] of best.colors) {
    if (weight > score) { color = candidate; score = weight; }
  }
  return [color >> 16, (color >> 8) & 255, color & 255];
}

export const TEXT_WEIGHT_SAMPLE_LIMIT = 131072;

function textInk(pixels, foreground) {
  const { x, width, height, at, data, estimate } = pixels;
  const mask = new Uint8Array(width * height);
  const columns = new Uint16Array(width);
  let left = width, right = 0, top = height, bottom = 0, count = 0;
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const index = at(column, row);
    const red = estimate(column, row, 0), green = estimate(column, row, 1), blue = estimate(column, row, 2);
    const fr = foreground[0] - red, fg = foreground[1] - green, fb = foreground[2] - blue;
    const contrast = fr * fr + fg * fg + fb * fb;
    if (contrast < 24 ** 2) continue;
    const dr = data[index] - red, dg = data[index + 1] - green, db = data[index + 2] - blue;
    const coverage = (dr * fr + dg * fg + db * fb) / contrast;
    const residual = (dr - coverage * fr) ** 2 + (dg - coverage * fg) ** 2 + (db - coverage * fb) ** 2;
    if (coverage < .46 || residual > 12 ** 2 + contrast * .035) continue;
    mask[row * width + column] = 1;
    columns[column]++;
    count++;
    left = Math.min(left, column); right = Math.max(right, column + 1);
    top = Math.min(top, row); bottom = Math.max(bottom, row + 1);
  }
  return count ? { x, width, left, right, top, bottom, count, mask, columns } : null;
}

export function sampleTextRegion(source, region, hasText, includeInk = false) {
  const pixels = regionPixels(source, region);
  const foreground = hasText ? foregroundFromPixels(pixels) : null;
  const ink = includeInk && foreground && pixels.width * pixels.height <= TEXT_WEIGHT_SAMPLE_LIMIT
    ? textInk(pixels, foreground) : null;
  return { background: hex(pixels.background), foreground: foreground && hex(foreground), ink };
}

/** Reconstruct only pixels matching the original ink, using neighboring clean pixels. */
export function repairTextPixels(source, region, makeCanvas) {
  const pixels = regionPixels(source, region, MAX_REPAIR_PIXELS);
  const { x, y, width, height, at, data, flat, background, estimate } = pixels;
  const foreground = region.sourceForeground ? rgb(region.sourceForeground) : foregroundFromPixels(pixels);
  const canvas = makeCanvas();
  canvas.width = width;
  canvas.height = height;
  if (!foreground) return { canvas, x, y };

  const mask = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const index = at(column, row);
    const red = estimate(column, row, 0), green = estimate(column, row, 1), blue = estimate(column, row, 2);
    const fr = foreground[0] - red, fg = foreground[1] - green, fb = foreground[2] - blue;
    const dr = data[index] - red, dg = data[index + 1] - green, db = data[index + 2] - blue;
    const contrast = fr * fr + fg * fg + fb * fb;
    if (contrast < 24 ** 2) continue;
    const coverage = (dr * fr + dg * fg + db * fb) / contrast;
    const residual = (dr - coverage * fr) ** 2 + (dg - coverage * fg) ** 2 + (db - coverage * fb) ** 2;
    if (coverage > 0 && coverage <= 1.5 && coverage * coverage * contrast >= 1 && residual <= 12 ** 2 + contrast * .035) {
      mask[row * width + column] = coverage >= .48 ? 2 : 1;
    }
  }
  const context = canvas.getContext('2d');
  const image = context.createImageData(width, height);
  if (flat) {
    const fill = [...background, 255];
    for (let index = 0; index < mask.length; index++) {
      if (mask[index]) image.data.set(fill, index * 4);
    }
    context.putImageData(image, 0, 0);
    return { canvas, x, y };
  }
  const ink = new Uint8Array(mask.length);
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const index = row * width + column;
    if (!mask[index]) continue;
    for (let dy = Math.max(-1, -row); dy <= Math.min(1, height - row - 1) && !ink[index]; dy++) {
      for (let dx = Math.max(-1, -column); dx <= Math.min(1, width - column - 1); dx++) {
        if (mask[index + dy * width + dx] !== 2) continue;
        ink[index] = 1;
        break;
      }
    }
  }
  const horizontalSpans = new Uint32Array(ink.length);
  function fillRuns(vertical) {
    const lineCount = vertical ? width : height, lineLength = vertical ? height : width;
    for (let line = 0; line < lineCount; line++) {
      const pixelIndex = offset => vertical ? offset * width + line : line * width + offset;
      const sourceIndex = offset => vertical ? at(line, offset) : at(offset, line);
      for (let start = 0; start < lineLength;) {
        if (!ink[pixelIndex(start)]) { start++; continue; }
        let end = start + 1;
        while (end < lineLength && ink[pixelIndex(end)]) end++;
        const before = start > 0 ? sourceIndex(start - 1) : -1;
        const after = end < lineLength ? sourceIndex(end) : -1;
        const span = end - start + 1;
        for (let offset = start; offset < end; offset++) {
          const index = pixelIndex(offset), out = index * 4, fraction = (offset - start + 1) / span;
          for (let channel = 0; channel < 3; channel++) {
            const estimated = estimate(vertical ? line : offset, vertical ? offset : line, channel);
            const color = before < 0 || after < 0 ? estimated
              : data[before + channel] * (1 - fraction) + data[after + channel] * fraction;
            image.data[out + channel] = vertical
              ? (image.data[out + channel] * span + color * horizontalSpans[index]) / (span + horizontalSpans[index])
              : color;
          }
          if (!vertical) horizontalSpans[index] = span;
          image.data[out + 3] = 255;
        }
        start = end;
      }
    }
  }
  fillRuns(false);
  fillRuns(true);
  context.putImageData(image, 0, 0);
  return { canvas, x, y };
}
