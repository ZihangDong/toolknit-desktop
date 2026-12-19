import assert from 'node:assert/strict';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';

// Never register a substitute under a real font's name: that can change
// unrelated tests' candidate set and cannot certify the missing face.
const optional = new Set(['SimHei', 'FangSong', 'KaiTi']);
export function fixtureFonts(names) {
  const available = [];
  for (const name of names) {
    if (GlobalFonts.has(name)) available.push(name);
    else if (optional.has(name)) console.log(`Optional real-${name} pixel fixture unavailable; common-face contracts still run.`);
    else assert.fail(`Required pixel-fixture font is unavailable: ${name}`);
  }
  assert(available.length, 'A pixel-fixture matrix cannot silently become empty');
  return available;
}

// Use process-local aliases so the source painter and matcher see the same outlines.
export function pinnedFontCanvas(aliases, fallback) {
  return (width, height) => {
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    const font = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(context), 'font');
    Object.defineProperty(context, 'font', {
      get: () => font.get.call(context),
      set: value => font.set.call(context, value.replace(/"([^"]+)"/g,
        (_, family) => `"${aliases.get(family) ?? fallback}"`)),
    });
    return canvas;
  };
}
