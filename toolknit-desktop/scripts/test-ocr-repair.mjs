import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { normalizeRegion, registerEditFont, removeEditFont, editFontFamily } from '../src/features/ocr-editor/core.js';
import { renderEditedPage, layoutRegion } from '../src/features/ocr-editor/render.js';
import { sampleTextRegion } from '../src/features/ocr-editor/text-colors.js';

const root = 'tmp/ocr-repair'; await mkdir(root, { recursive: true });
GlobalFonts.registerFromPath('public/assets/fonts/NotoSansSC-Regular.ttf', 'ToolKnit OCR Sans');
const source = createCanvas(400, 280), ctx = source.getContext('2d'), checks = [];
const check = (ok, label) => { assert.ok(ok, label); checks.push(label); };
// Two matching clean/textured panels, one with simulated original glyphs.
for (let y = 0; y < 280; y++) for (let x = 0; x < 400; x++) {
  ctx.fillStyle = `rgb(${220 + x % 8},${225 + (y % 110) % 9},${230 + (x + y % 110) % 11})`;
  ctx.fillRect(x, y, 1, 1);
}
ctx.fillStyle = '#111111'; ctx.fillRect(45, 45, 80, 25);
ctx.fillRect(20, 85, 160, 2); ctx.fillRect(155, 30, 2, 70);
ctx.fillStyle = '#c91b25'; ctx.fillRect(132, 45, 15, 25);
const before = Buffer.from(ctx.getImageData(0, 0, 400, 280).data);
const region = normalizeRegion({ x: 20, y: 30, width: 160, height: 70, text: '', size: 20, edited: true,
  repair: 'patch', sampleX: 20, sampleY: 140, protect: true }, 400, 280);
const makeCanvas = () => createCanvas(1, 1);
const page = { source, rotation: 0, regions: [region] };
const repaired = renderEditedPage(page, { makeCanvas }), pixels = Buffer.from(repaired.getContext('2d').getImageData(0, 0, 400, 280).data);
let preserved = 0, replaced = 0;
for (let y = 0; y < 280; y++) for (let x = 0; x < 400; x++) {
  const at = (y * 400 + x) * 4;
  const selected = x >= 20 && x < 180 && y >= 30 && y < 100;
  const protectedPixel = y >= 85 && y < 87 || x >= 155 && x < 157 || x >= 132 && x < 147 && y >= 45 && y < 70;
  if (!selected || protectedPixel) { assert.deepEqual(pixels.subarray(at, at + 4), before.subarray(at, at + 4)); preserved++; }
  else { const sample = ((y + 110) * 400 + x) * 4; assert.deepEqual(pixels.subarray(at, at + 4), before.subarray(sample, sample + 4)); replaced++; }
}
check(preserved > 100000 && replaced > 9000, 'texture patch replaces glyph pixels while every surrounding/stamp/table pixel is unchanged');
const withText = renderEditedPage({ ...page, regions: [{ ...region, text: 'MMMMMMMM', size: 20 }] }, { makeCanvas });
const drawn = withText.getContext('2d').getImageData(0, 0, 400, 280).data;
for (let y = 30; y < 100; y++) for (let x = 20; x < 180; x++) {
  if (!(y >= 85 && y < 87 || x >= 155 && x < 157 || x >= 132 && x < 147 && y >= 45 && y < 70)) continue;
  const at = (y * 400 + x) * 4;
  assert.deepEqual([...drawn.subarray(at, at + 4)], [...before.subarray(at, at + 4)]);
}
check(true, 'protection also prevents replacement glyphs from painting over stamps or table rules');
assert.deepEqual(Buffer.from(ctx.getImageData(0, 0, 400, 280).data), before);
check(true, 'immutable source remains unchanged');
for (const rotation of [90, 180, 270]) {
  const rendered = renderEditedPage({ ...page, rotation }, { makeCanvas });
  check(rendered.width === (rotation === 180 ? 400 : 280), `repair supports ${rotation} degree page rotation`);
}
const gradient = createCanvas(100, 100), gc = gradient.getContext('2d');
const image = gc.createImageData(100, 100);
for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) {
  const at = (y * 100 + x) * 4; image.data.set([100 + x, 100 + y, 200, 255], at);
}
gc.putImageData(image, 0, 0); gc.fillStyle = '#000000'; gc.fillRect(30, 30, 30, 30);
const smooth = renderEditedPage({ source: gradient, rotation: 0, regions: [normalizeRegion({ x: 30, y: 30, width: 30, height: 30,
  text: '', size: 12, edited: true, repair: 'edge' }, 100, 100)] }, { makeCanvas });
const smoothPixels = smooth.getContext('2d').getImageData(30, 30, 30, 30).data;
for (let y = 0; y < 30; y++) for (let x = 0; x < 30; x++) {
  const at = (y * 30 + x) * 4; assert.deepEqual([...smoothPixels.subarray(at, at + 4)], [130 + x, 130 + y, 200, 255]);
}
check(true, 'edge reconstruction restores a two-axis linear gradient pixel for pixel');
const colored = createCanvas(100, 75), coloredContext = colored.getContext('2d');
const cleanImage = coloredContext.createImageData(100, 75);
for (let y = 0; y < 75; y++) for (let x = 0; x < 100; x++) {
  const offset = (y * 100 + x) * 4;
  const aquaRule = x >= 72 && x < 75 && y >= 24 && y < 37;
  cleanImage.data.set(aquaRule ? [29, 185, 150, 255] : [168 + x / 2, 181 + y / 2, 215, 255], offset);
}
coloredContext.putImageData(cleanImage, 0, 0);
coloredContext.fillStyle = 'rgba(184, 27, 68, 0.25)';
coloredContext.fillRect(32, 25, 19, 22);
coloredContext.fillStyle = '#b81b44';
coloredContext.fillRect(33, 26, 17, 20);
const detected = normalizeRegion({ x: 18, y: 18, width: 62, height: 38, original: '旧字', text: '', size: 15,
  edited: true, repair: 'preserve' }, colored.width, colored.height);
const sampled = sampleTextRegion(colored, detected, true);
check(sampled.foreground === '#b81b44', 'OCR box samples saturated original text rather than the local gradient or nearby artwork');
detected.sourceForeground = sampled.foreground;
const restored = renderEditedPage({ source: colored, rotation: 0, regions: [detected] }, { makeCanvas });
const restoredPixels = restored.getContext('2d').getImageData(0, 0, 100, 75).data;
for (let offset = 0; offset < restoredPixels.length; offset++) {
  assert.ok(Math.abs(restoredPixels[offset] - cleanImage.data[offset]) <= 1, 'Gradient and neighboring artwork are preserved when the colored text is erased');
}
check(true, 'masked erasure repairs colored ink and antialiased edges while preserving neighboring pixels');
const newBackground = '#123456';
const filled = renderEditedPage({ source: colored, rotation: 0, regions: [{ ...detected, repair: 'solid', background: newBackground }] }, { makeCanvas });
const filledContext = filled.getContext('2d');
assert.deepEqual([...filledContext.getImageData(72, 26, 1, 1).data], [18, 52, 86, 255]);
assert.deepEqual([...filledContext.getImageData(81, 26, 1, 1).data], [...coloredContext.getImageData(81, 26, 1, 1).data]);
check(true, 'solid replacement also fills the selected background without changing surrounding pixels');
const vertical = normalizeRegion({ x: 0, y: 0, width: 70, height: 100, text: '中文竖排测试', size: 20, direction: 'vertical' }, 400, 280);
const layout = layoutRegion(ctx, vertical);
check(!layout.overflow && layout.glyphs.map(glyph => glyph.text).join('') === vertical.text && layout.glyphs[4].x < layout.glyphs[0].x,
  'vertical text reads top to bottom and wraps to a column on the left');
check(layoutRegion(ctx, { ...vertical, width: 20 }).overflow, 'vertical overflow is rejected');
assert.throws(() => normalizeRegion({ ...region, sampleX: 300 }, 400, 280), /sample/);
check(true, 'source patch boundaries are validated');
const id = registerEditFont('ToolKnit OCR Sans');
check(normalizeRegion({ ...vertical, font: id }, 400, 280).font === id && editFontFamily(id).includes('ToolKnit OCR Sans'), 'local font identity survives normalization');
removeEditFont(id);
check(normalizeRegion({ ...vertical, font: id }, 400, 280).font === 'sans', 'closed-session font identity is no longer accepted');
await writeFile(root + '/source.png', source.toBuffer('image/png'));
await writeFile(root + '/repaired.png', repaired.toBuffer('image/png'));
await writeFile(root + '/report.json', JSON.stringify({ measuredAt: new Date().toISOString(), checks, preserved, replaced }, null, 2));
console.log(`OCR repair: ${checks.length} checks passed.`);
