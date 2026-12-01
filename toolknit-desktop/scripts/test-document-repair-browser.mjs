import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { preview } from 'vite';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';
const require = createRequire(process.env.TOOLKNIT_TEST_MODULES ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright'), root = path.resolve('tmp/document-repair-browser');
await mkdir(root, { recursive: true });
const report = { checks: [], errors: [] }, check = (ok, label) => { assert.ok(ok, label); report.checks.push(label); };
const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0, open: false } });
const browser = await chromium.launch({ channel: 'msedge', headless: true }), page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', error => report.errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') (report.consoleErrors ||= []).push(message.text()); });
const q = id => page.locator('#ocrEdit' + id);
const idle = () => page.waitForFunction(() => document.getElementById('ocrEditCancel').hidden);
async function pngDownload() {
  const pending = page.waitForEvent('download'); await q('Png').click();
  const download = await pending, target = path.join(root, download.suggestedFilename()); await download.saveAs(target); await idle(); return target;
}
try {
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => !document.documentElement.dataset.tkStartup && document.querySelector('#homeCustomTools') && !document.querySelector('.app').inert);
  await page.locator('#homeToolSearch').fill('OCR'); await page.locator('[data-home-tool="ocr-editor"]').click();
  await page.waitForSelector('#ocrEditOverlay.visible');
  await q('FileInput').setInputFiles(path.resolve('tmp/ocr-repair/source.png')); await idle();
  await q('Add').click();
  await q('Repair').selectOption('patch');
  for (const [id, value] of Object.entries({ X: '20', Y: '30', Width: '160', Height: '70', Text: '', SampleX: '20', SampleY: '140' })) await q(id).fill(value);
  await q('Protect').check(); await q('Apply').click();
  const target = await pngDownload();
  const actual = await sharp(target).ensureAlpha().raw().toBuffer();
  const expected = await sharp('tmp/ocr-repair/repaired.png').ensureAlpha().raw().toBuffer();
  check(actual.equals(expected), 'production PNG matches the independent texture/stamp/table pixel reference');
  await q('Undo').click();
  const original = await sharp('tmp/ocr-repair/source.png').ensureAlpha().raw().toBuffer();
  check((await sharp(await pngDownload()).ensureAlpha().raw().toBuffer()).equals(original), 'production undo restores every original pixel');
  await q('Redo').click();
  await q('FontInput').setInputFiles(path.resolve('public/assets/fonts/NotoSansSC-Regular.ttf')); await idle();
  check((await q('Font').inputValue()).startsWith('local-'), 'local TTF is loaded without upload and selected in the editor');
  await q('Text').fill('\u{10FFFD}'); await q('Apply').click();
  check((await q('Status').textContent()).includes('缺少部分字符'), 'missing local-font glyphs reject applying instead of silently substituting a font');
  for (const [id, value] of Object.entries({ X: '200', Y: '30', Width: '70', Height: '140', Size: '20', Text: '中文竖排测试' })) await q(id).fill(value);
  await q('Direction').selectOption('vertical'); await q('Repair').selectOption('solid'); await q('Protect').uncheck(); await q('Apply').click();
  await q('Searchable').check();
  const pendingPdf = page.waitForEvent('download'); await q('Pdf').click();
  const download = await pendingPdf, file = path.join(root, download.suggestedFilename()); await download.saveAs(file); await idle();
  const task = getDocument({ data: new Uint8Array(await readFile(file)), useSystemFonts: false, disableFontFace: true });
  try {
    const pdf = await task.promise, sheet = await pdf.getPage(1), content = await sheet.getTextContent();
    check(content.items.map(item => item.str).join('').replace(/\s/g, '') === '中文竖排测试', 'vertical searchable PDF extracts all characters in logical order');
    const glyphs = content.items.filter(item => item.str.trim());
    check(glyphs.length >= 6 && glyphs[0].transform[5] > glyphs[1].transform[5], 'invisible glyph positions follow the vertical preview');
  } finally { await task.destroy(); }
  for (const width of [1440, 720, 390]) {
    await page.setViewportSize({ width, height: 900 });
    check(await page.locator('#ocrEditOverlay').evaluate(node => node.scrollWidth <= node.clientWidth + 2), `advanced OCR controls fit ${width}px`);
    await page.screenshot({ path: path.join(root, `ocr-${width}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('ocrEditOverlay').inert);
  check(await q('Font').locator('[data-local]').count() === 0, 'closing the editor releases imported fonts');
  await page.locator('[data-home-tool="ocr-editor"]').click();
  await page.waitForSelector('#ocrEditOverlay.visible');
  const jpeg = await sharp('tmp/ocr-repair/source.png').jpeg().toBuffer();
  await q('FileInput').setInputFiles({ name: 'scan.png', mimeType: 'image/png', buffer: jpeg });
  await page.waitForFunction(() => !document.getElementById('ocrEditAdd').disabled);
  const converted = await sharp(await pngDownload()).metadata();
  check(converted.format === 'png', 'JPEG content with a PNG filename is accepted and exported as a valid PNG');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('ocrEditOverlay').inert);
  // Actual production lazy navigation, using a scanned PDF and no native mocks.
  const pdf = await PDFDocument.create(), image = await pdf.embedPng(await readFile('tmp/ocr-repair/source.png'));
  const sheet = pdf.addPage([200, 140]); sheet.drawImage(image, { x: 0, y: 0, width: 200, height: 140 });
  const scanned = path.join(root, 'scanned-watermark.pdf'); await writeFile(scanned, await pdf.save());
  await page.locator('#homeToolSearch').fill('PDF'); await page.locator('[data-home-tool="pdf-object-remove"]').click();
  await page.waitForSelector('#pdfRemoveOverlay.visible');
  await page.locator('#pdfRemoveFileInput').setInputFiles(scanned);
  await page.waitForFunction(() => !document.getElementById('pdfRemoveScanRepair').disabled);
  await page.locator('#pdfRemoveScanRepair').click();
  await page.waitForFunction(() => document.getElementById('ocrEditOverlay').classList.contains('visible') && !document.getElementById('ocrEditAdd').disabled);
  check((await q('Source').textContent()).includes('scanned-watermark.pdf') && await page.locator('#pdfRemoveOverlay').evaluate(node => node.inert), 'scanned PDF transfers from object removal into the image repair tool');
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = { message: error.message, state: await page.evaluate(() => ({
    ocrVisible: document.getElementById('ocrEditOverlay')?.classList.contains('visible'),
    ocrStatus: document.getElementById('ocrEditStatus')?.textContent,
    ocrSource: document.getElementById('ocrEditSource')?.textContent,
    pdfStatus: document.getElementById('pdfRemoveStatus')?.textContent,
  })) };
  throw error;
} finally {
  await browser.close(); await server.close();
  await writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2));
}
console.log(`Production document repair: ${report.checks.length} checks passed.`);
