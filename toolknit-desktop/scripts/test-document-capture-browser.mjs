import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import ExcelJS from 'exceljs';
import { createServer } from 'vite';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
  ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve('tmp/document-capture-browser');
await mkdir(root, { recursive: true });
const write = async (name, bytes) => {
  const file = path.join(root, name);
  await writeFile(file, bytes);
  return file;
};

const canvas = createCanvas(840, 330);
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#fff';
ctx.fillRect(0, 0, canvas.width, canvas.height);
ctx.strokeStyle = '#232323';
ctx.lineWidth = 3;
for (const x of [31, 285, 575, 810]) {
  ctx.beginPath();
  ctx.moveTo(x, 30);
  ctx.lineTo(x, 300);
  ctx.stroke();
}
for (const y of [31, 120, 210, 299]) {
  ctx.beginPath();
  ctx.moveTo(30, y);
  ctx.lineTo(811, y);
  ctx.stroke();
}
GlobalFonts.registerFromPath('public/assets/fonts/NotoSansSC-Regular.ttf', 'Capture QA');
ctx.fillStyle = '#222';
ctx.font = '30px "Capture QA"';
const labels = [['品名', '编号', '金额'], ['配件', '00123', '123.4'], ['样品', '05432', '18']];
for (const [row, values] of labels.entries()) {
  values.forEach((value, column) => ctx.fillText(value, [60, 315, 605][column], 90 + 90 * row));
}
const png = canvas.toBuffer('image/png');
const screenshot = await write('quote.png', png);
const keywordScan = createCanvas(620, 145);
const scanContext = keywordScan.getContext('2d');
scanContext.fillStyle = '#fff';
scanContext.fillRect(0, 0, 620, 145);
scanContext.fillStyle = '#222';
scanContext.font = '44px "Capture QA"';
const scanLine = 'Office SECRET Public';
scanContext.fillText(scanLine, 25, 90);
const scanStart = 25 + scanContext.measureText('Office ').width;
const scanEnd = 25 + scanContext.measureText('Office SECRET').width;
const scanBytes = keywordScan.toBuffer('image/png');
const scanned = await PDFDocument.create();
const quote = await scanned.embedPng(png);
scanned.addPage([420, 165]).drawImage(quote, { x: 0, y: 0, width: 420, height: 165 });
const scanPath = await write('quote-scan.pdf', await scanned.save());

const source = await PDFDocument.create();
const font = await source.embedFont(StandardFonts.Helvetica);
source.setTitle('Secret document metadata');
await source.attach(new TextEncoder().encode('Secret attachment contents'), 'private.txt');
const first = source.addPage([400, 230]);
first.drawText('Keep this line', { x: 45, y: 169, size: 16, font });
first.drawText('Phone 138 0013 8000 Ext.', { x: 45, y: 105, size: 18, font });
const next = source.addPage([400, 230]);
next.drawText('ID 11010519491231002X', { x: 45, y: 160, size: 18, font });
next.drawRectangle({ x: 45, y: 35, width: 145, height: 45, color: rgb(.85, .12, .1) });
next.setRotation(degrees(90));
const contract = await write('contract.pdf', await source.save());

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } });
await server.listen();
const origin = server.resolvedUrls.local[0];
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const part = (root, name) => root.locator('[data-part="' + name + '"]');
const status = (root, value) => page.waitForFunction(({ id, value }) =>
  document.getElementById(id)?.querySelector('[role="status"]').textContent.includes(value), { id: root, value });
async function exportFile(button) {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  const file = path.join(root, download.suggestedFilename());
  await download.saveAs(file);
  return readFile(file);
}

function boxFromRect([x, y, w, h], width, height) {
  return { x: x / width, y: y / height, w: w / width, h: h / height };
}
async function mark(root, rect) {
  const bounds = await part(root, 'paper').boundingBox();
  await page.mouse.move(bounds.x + bounds.width * rect.x, bounds.y + bounds.height * rect.y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * (rect.x + rect.w), bounds.y + bounds.height * (rect.y + rect.h), { steps: 4 });
  await page.mouse.up();
}

let inference = 0;
const modelRunner = process.env.TOOLKNIT_TEST_OCR_RUNNER;
await page.exposeFunction('recognizeCaptureFixture', async image => {
  const bytes = Buffer.from(image.split(',')[1], 'base64');
  if (!modelRunner) {
    if (bytes.readUInt32BE(16) === 620) {
      let x = 25;
      const words = Array.from(scanLine).map(text => {
        const width = scanContext.measureText(text).width;
        const token = { text, x, width };
        x += width;
        return token;
      });
      return { width: 620, height: 145, lines: [{
        text: scanLine, x: 20, y: 42, width: x - 15, height: 61, words,
        polygon: [[20, 42], [x + 5, 42], [x + 5, 103], [20, 103]]
      }] };
    }
    return { width: 840, height: 330, lines: labels.flatMap((row, y) =>
      row.map((text, x) => ({ text, x: [55, 310, 600][x], y: 59 + y * 90, width: 95, height: 33 }))) };
  }
  const directory = path.join(root, 'inference-' + ++inference);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'input.png'), bytes);
  await promisify(execFile)(modelRunner, ['ocr_native_model_matrix', '--ignored', '--nocapture'], {
    cwd: path.dirname(modelRunner), env: { ...process.env, TOOLKNIT_OCR_FIXTURES: directory }
  });
  return JSON.parse(await readFile(path.join(directory, 'input.ocr.json'), 'utf8'));
});

try {
  await page.goto(origin);
  await page.waitForFunction(() => !document.documentElement.dataset.tkStartup && !document.querySelector('.app').inert);
  await page.locator('#homeToolSearch').fill('脱敏');
  await page.locator('#homeToolGrid [data-home-tool="pdf-redact"]').click();
  const redaction = page.locator('#pdfRedactOverlay');
  await redaction.waitFor();
  await part(redaction, 'file').setInputFiles(contract);
  await status('pdfRedactOverlay', '已加载');
  await part(redaction, 'query').fill('13800138000');
  await part(redaction, 'search').click();
  await status('pdfRedactOverlay', '找到 1');
  await part(redaction, 'matches').getByRole('button', { name: '标记', exact: false }).last().click();
  const originalLine = await part(redaction, 'canvas').evaluate(canvas =>
    Array.from(canvas.getContext('2d').getImageData(100, 289, 535, 8).data));
  await part(redaction, 'toggle').click();
  const previewLine = await part(redaction, 'canvas').evaluate(canvas =>
    Array.from(canvas.getContext('2d').getImageData(100, 289, 535, 8).data));
  const keywordStart = (45 + font.widthOfTextAtSize('Phone ', 18)) * 2.5;
  const keywordEnd = (45 + font.widthOfTextAtSize('Phone 138 0013 8000', 18)) * 2.5;
  let changedPixels = 0;
  for (let i = 0; i < previewLine.length; i += 4) {
    if (previewLine[i] === originalLine[i]) continue;
    changedPixels++;
    const x = 100 + i / 4 % 535;
    assert(x >= keywordStart - 2 && x <= keywordEnd + 2, 'same-line text outside the keyword is pixel-identical');
  }
  assert(changedPixels > 100, 'the keyword is covered in the preview');
  const previewColors = new Set(previewLine.filter((_, i) => i % 4 === 0 && previewLine[i] !== originalLine[i]));
  assert(previewColors.size >= 3, 'keyword preview uses a mosaic of opaque tiles');
  await page.screenshot({ path: path.join(root, 'keyword-mosaic.png') });
  await part(redaction, 'toggle').click();
  await part(redaction, 'mode').selectOption('identity');
  await part(redaction, 'search').click();
  await status('pdfRedactOverlay', '找到 1');
  await part(redaction, 'matches').getByRole('button', { name: '标记', exact: false }).last().click();
  await page.waitForFunction(() => document.querySelector('#pdfRedactOverlay [data-part="page"]').value === '1'
    && document.querySelector('#pdfRedactOverlay [data-part="cancel"]').hidden);
  await mark(redaction, boxFromRect([30, 39, 55, 160], 230, 400));
  assert.equal(await part(redaction, 'marks').locator('li').count(), 3);
  assert.equal(await part(redaction, 'save').isDisabled(), true);
  await part(redaction, 'toggle').click();
  const bytes = await exportFile(part(redaction, 'save'));
  await status('pdfRedactOverlay', '检查通过');
  await page.screenshot({ path: path.join(root, 'pdf-preview.png') });
  await page.setViewportSize({ width: 720, height: 480 });
  const compactSave = await part(redaction, 'save').boundingBox();
  assert(compactSave.y + compactSave.height <= 480, 'redaction export stays visible at the desktop minimum size');
  await page.screenshot({ path: path.join(root, 'pdf-preview-compact.png') });
  await page.setViewportSize({ width: 1100, height: 700 });
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  assert.equal(pdf.getPageCount(), 2);
  assert.equal(pdf.getTitle(), undefined);
  const verify = getDocument({ data: new Uint8Array(bytes) });
  try {
    const reopened = await verify.promise;
    assert.equal(await reopened.getAttachments(), null);
    for (let i = 1; i <= 2; i++) {
      const sheet = await reopened.getPage(i);
      assert.deepEqual((await sheet.getTextContent()).items, []);
      assert.deepEqual(await sheet.getAnnotations(), []);
      const viewport = sheet.getViewport({ scale: 2 });
      const canvas = createCanvas(viewport.width, viewport.height);
      const context = canvas.getContext('2d');
      await sheet.render({ canvasContext: context, viewport }).promise;
      const p = (x, y) => Array.from(context.getImageData(x * 2, y * 2, 1, 1).data);
      if (i === 1) {
        assert(p(125, 118)[0] >= 154 && p(125, 118)[0] <= 213, 'sensitive text uses the mosaic in the embedded image');
        assert.deepEqual(p(66, 118), [255, 255, 255, 255], 'the label before the keyword is not covered');
        assert.deepEqual(p(260, 118), [255, 255, 255, 255], 'the area after the keyword is not covered');
        assert.deepEqual(p(100, 50), [255, 255, 255, 255], 'public area is left readable');
      } else {
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        assert.equal(pixels.some((value, j) => j % 4 === 0 && value > 100 && pixels[j + 1] < value / 2), false,
          'rotated manual selection removes sensitive image pixels');
        assert(p(163, 100)[0] >= 154 && p(163, 100)[0] <= 213, 'mosaic covers rotated PDF text');
      }
    }
  } finally {
    await verify.destroy();
  }
  assert.deepEqual(await readFile(contract), Buffer.from(await source.save()), 'input PDF is unchanged');
  const scan = await page.evaluate(async image => {
    const { ocrSearchLines, searchRedactionLines, coverPixels } = await import('/src/features/document-capture/redaction.js');
    const bitmap = await createImageBitmap(await (await fetch(image)).blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const result = await window.recognizeCaptureFixture(image);
    const matches = searchRedactionLines(ocrSearchLines(result, canvas), 'manual', 'SECRET');
    coverPixels(canvas, matches.flatMap(match => match.boxes));
    return { matches, result };
  }, 'data:image/png;base64,' + scanBytes.toString('base64'));
  assert.equal(scan.matches.length, 1, 'scan keyword recognized');
  assert.equal(scan.matches[0].boxes.length, 1, 'OCR located only the keyword');
  const scanBox = scan.matches[0].boxes[0];
  assert(scanBox.x * 620 >= scanStart - 15 && (scanBox.x + scanBox.width) * 620 <= scanEnd + 15,
    'the OCR mask ends in the whitespace beside the keyword');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.app').inert);
  await page.locator('#homeToolSearch').fill('扫描表格');
  await page.locator('#homeToolGrid [data-home-tool="table-scan"]').click();
  await page.locator('#tableScanOverlay').waitFor();
  assert.match(await part(page.locator('#tableScanOverlay'), 'desktop').textContent(), /桌面版/);

  await page.route('**/__table-capture-test', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html data-tk-auxiliary><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/src/styles/index.css"><link rel="stylesheet" href="/src/tool-page-v2-final.css"><link rel="stylesheet" href="/src/tool-nav-unified.css"><main class="app"></main><script type="module" src="/scripts/fixtures/table-capture-test.js"></script></html>'
  }));
  await page.route('**/scripts/fixtures/table-capture-test.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: "import { applyTheme } from '/src/app/theme-palette.js';\n" +
      "import markup from '/src/features/document-capture/table-template.js';\n" +
      "import { initTableScanTool } from '/src/features/document-capture/table-tool.js';\n" +
      "applyTheme(document.documentElement, {mode: 'dark'});\n" +
      "document.body.insertAdjacentHTML('beforeend', markup);\n" +
      "initTableScanTool({overlay: document.getElementById('tableScanOverlay'), ocrRuntime: {browserAvailable: true, ensure: async () => {}, recognize: image => window.recognizeCaptureFixture(image)}}).open();"
  }));
  await page.goto(origin + '__table-capture-test');
  const table = page.locator('#tableScanOverlay');
  await table.waitFor();
  await part(table, 'file').setInputFiles(screenshot);
  await status('tableScanOverlay', '已加载');
  await part(table, 'recognize').click();
  await status('tableScanOverlay', '识别完成');
  const cell = name => table.getByRole('textbox', { name, exact: true });
  assert.equal(await table.locator('textarea').count(), 9);
  assert.equal(await cell('B2').inputValue(), '00123');
  assert.equal(await cell('C2').inputValue(), '123.4');
  await cell('A2').fill('=literal');
  await cell('C2').fill('456.7');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await exportFile(part(table, 'save')));
  assert.equal(workbook.getWorksheet(1).getCell('B2').value, '00123');
  assert.equal(workbook.getWorksheet(1).getCell('A2').value, '=literal');
  assert.equal(workbook.getWorksheet(1).getCell('C2').value, 456.7);
  await page.screenshot({ path: path.join(root, 'table-preview.png') });
  await part(table, 'file').setInputFiles(scanPath);
  await status('tableScanOverlay', '已加载');
  await part(table, 'recognize').click();
  await status('tableScanOverlay', '识别完成');
  assert.equal(await cell('B2').inputValue(), '00123');
  await page.setViewportSize({ width: 720, height: 480 });
  const compactExcel = await part(table, 'save').boundingBox();
  assert(compactExcel.y + compactExcel.height <= 480, 'Excel export stays visible at the desktop minimum size');
  await page.screenshot({ path: path.join(root, 'table-preview-compact.png') });
  assert.deepEqual(errors, []);
  console.log('PDF redaction and table-to-XLSX browser workflows passed (' + (modelRunner ? 'native ONNX OCR' : 'OCR fixture') + ').');
} finally {
  await browser.close();
  await server.close();
}
