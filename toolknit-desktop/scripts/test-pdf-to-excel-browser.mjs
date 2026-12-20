import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { preview } from 'vite';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ExcelJS = require('exceljs');
const testRoot = path.resolve('tmp/test-runs');
await mkdir(testRoot, { recursive: true });
const output = await mkdtemp(path.join(testRoot, 'pdf-to-excel-browser-'));

const source = await PDFDocument.create();
const font = await source.embedFont(StandardFonts.Helvetica);
const page = source.addPage([612, 792]);
for (const [text, x, y] of [
  ['Item', 48, 710], ['Count', 250, 710],
  ['Books', 48, 680], ['12', 250, 680],
  ['Pens', 48, 650], ['7', 250, 650]
]) page.drawText(text, { x, y, font, size: 12 });
const inputLimit = 50 * 1024 * 1024;
source.catalog.set(PDFName.of('ToolKnitAcceptancePayload'), source.context.register(
  source.context.stream(new Uint8Array(inputLimit - 8192).fill(32))
));
const serialized = Buffer.from(await source.save({ useObjectStreams: false }));
assert(serialized.length <= inputLimit);
const maximumInput = Buffer.concat([serialized, Buffer.alloc(inputLimit - serialized.length, 32)]);
const fixture = {
  buffer: maximumInput
};
assert.equal(fixture.buffer.length, inputLimit);
const oversizedFixture = { ...fixture, buffer: Buffer.concat([fixture.buffer, Buffer.from([32])]) };
const fixturePath = path.join(output, 'inventory-50MiB.pdf');
const oversizedFixturePath = path.join(output, 'inventory-50MiB-plus-1.pdf');
await writeFile(fixturePath, fixture.buffer);
await writeFile(oversizedFixturePath, oversizedFixture.buffer);

const server = await preview({
  configFile: false,
  logLevel: 'error',
  preview: { host: '127.0.0.1', port: 0, open: false }
});
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({
  headless: true,
  ...(process.env.TOOLKNIT_TEST_BROWSER
    ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER }
    : { channel: 'msedge' })
});

try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    acceptDownloads: true
  });
  await context.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin
    ? route.continue()
    : route.fulfill({ body: '{}', contentType: 'application/json' }));
  await context.addInitScript(() => {
    localStorage.setItem('toolknit.theme.v3', 'light');
    localStorage.setItem('toolknit-lang', 'zh');
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  const launcher = page.locator('.audio-list-item[data-tool="pdf-to-excel"]').first();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await launcher.evaluate(node => node.click());
    try {
      await page.waitForSelector('#pdfToExcelOverlay.visible', { timeout: 2000 });
      break;
    } catch (error) {
      if (attempt === 4) throw error;
    }
  }
  await page.waitForFunction(() => {
    const veil = document.querySelector('[data-tk-page-transition-veil]');
    return !veil || getComputedStyle(veil).visibility === 'hidden';
  });
  await page.locator('#pdfToExcelOverlay [data-part="file"]').setInputFiles(oversizedFixturePath);
  await page.waitForFunction(() => document.querySelector('#pdfToExcelOverlay [data-part="status"]')
    ?.textContent.includes('超过 50 MiB'));
  try {
    await page.waitForFunction(() => [...document.querySelectorAll('#toastContainer .app-toast--error .app-toast-message')]
      .some(message => message.textContent.includes('超过 50 MiB')), null, { timeout: 5000 });
  } catch {
    throw new Error('Oversize rejection toast missing. showToast=' + await page.evaluate(() => typeof window.showToast)
      + '; toast container=' + await page.locator('#toastContainer').innerHTML()
      + '; status=' + await page.locator('#pdfToExcelOverlay [data-part="status"]').textContent());
  }
  await page.locator('#pdfToExcelOverlay [data-part="file"]').setInputFiles(fixturePath);
  await page.waitForFunction(() => document.querySelector('#pdfToExcelOverlay [data-part="status"]')?.textContent === '已加载页面。');
  await page.locator('#pdfToExcelOverlay [data-part="recognize"]').click();
  await page.waitForFunction(() => document.querySelector('#pdfToExcelOverlay [data-part="grid"] textarea')
    || document.querySelector('#pdfToExcelOverlay [data-part="progress"]')?.hidden);
  const status = await page.locator('#pdfToExcelOverlay [data-part="status"]').textContent();
  if (!await page.locator('#pdfToExcelOverlay [data-part="grid"] textarea').count()) {
    throw new Error(`PDF extraction did not create cells. Status: ${status}; errors: ${errors.join(' | ')}`);
  }
  assert.equal(await page.locator('#pdfToExcelOverlay [data-part="grid"] textarea').first().inputValue(), 'Item');
  await page.screenshot({ path: path.join(output, 'pdf-to-excel-review.png') });
  const cells = await page.locator('#pdfToExcelOverlay [data-part="grid"] textarea').evaluateAll(fields => fields.map(field => field.value));
  assert.deepEqual(cells, ['Item', 'Count', 'Books', '12', 'Pens', '7']);

  const downloadReady = page.waitForEvent('download');
  await page.locator('#pdfToExcelOverlay [data-part="save"]').click();
  const download = await downloadReady;
  const saved = path.join(output, download.suggestedFilename());
  await download.saveAs(saved);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(saved);
  assert.equal(workbook.worksheets.length, 1);
  assert.equal(workbook.worksheets[0].getCell('A1').value, 'Item');
  assert.equal(workbook.worksheets[0].getCell('B2').value, 12);
  assert.deepEqual(errors, []);
  console.log('PASS browser flow opens a text PDF, reviews extracted cells, and downloads a readable XLSX');
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
