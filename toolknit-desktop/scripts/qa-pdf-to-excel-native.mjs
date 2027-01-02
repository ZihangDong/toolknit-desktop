import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';

const envTemp = path.resolve(process.env.TEMP || '');
const allowedTemp = path.resolve('tmp/test-runs');
assert(process.env.TEMP && envTemp === path.resolve(process.env.TMP || ''), 'Set TEMP and TMP to the same test-runs directory.');
assert(!path.relative(allowedTemp, envTemp).startsWith('..'), 'TEMP/TMP must be inside tmp/test-runs.');

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
  ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json')
  : import.meta.url);
const { chromium } = require('playwright');
const ExcelJS = require('exceljs');
const exe = path.resolve(process.env.TOOLKNIT_BINARY_QA_EXE || 'src-tauri/target/debug/toolknit-runtime-qa.exe');
const ocrModelDirectory = path.resolve(process.env.TOOLKNIT_OCR_MODEL_DIR || '');
assert(process.env.TOOLKNIT_OCR_MODEL_DIR, 'Set TOOLKNIT_OCR_MODEL_DIR to the installed OCR model version directory.');
const maxBytes = 50 * 1024 * 1024;
const port = Number(process.env.TOOLKNIT_PDF_EXCEL_QA_PORT || 42751);
const root = await mkdtemp(path.join(envTemp, 'pdf-to-excel-native-'));
const appData = path.join(root, 'app-data');
const outputRoot = path.join(root, 'output');
await Promise.all([mkdir(appData, { recursive: true }), mkdir(outputRoot, { recursive: true })]);
await cp(ocrModelDirectory, path.join(appData, 'local-ocr', path.basename(ocrModelDirectory)), { recursive: true });

const source = await PDFDocument.create();
const font = await source.embedFont(StandardFonts.Helvetica);
const pdfPage = source.addPage([612, 792]);
for (const [text, x, y] of [
  ['Item', 48, 710], ['Count', 250, 710],
  ['Books', 48, 680], ['12', 250, 680],
  ['Pens', 48, 650], ['7', 250, 650]
]) pdfPage.drawText(text, { x, y, font, size: 12 });

const paddingLength = maxBytes - 8192;
source.catalog.set(PDFName.of('ToolKnitAcceptancePayload'), source.context.register(
  source.context.stream(new Uint8Array(paddingLength).fill(32))
));
const pdf = Buffer.from(await source.save({ useObjectStreams: false }));
assert(pdf.length <= maxBytes, `The PDF base is ${pdf.length} bytes, above the cap.`);
const acceptedInput = path.join(root, 'inventory-50MiB.pdf');
const rejectedInput = path.join(root, 'inventory-50MiB-plus-1.pdf');
const pdfAtLimit = Buffer.concat([pdf, Buffer.alloc(maxBytes - pdf.length, 32)]);
const pdfOverLimit = Buffer.concat([pdfAtLimit, Buffer.from([32])]);
assert.equal(pdfAtLimit.length, maxBytes);
await Promise.all([writeFile(acceptedInput, pdfAtLimit), writeFile(rejectedInput, pdfOverLimit)]);

const scanCanvas = createCanvas(840, 330);
const scanContext = scanCanvas.getContext('2d');
scanContext.fillStyle = '#fff';
scanContext.fillRect(0, 0, 840, 330);
scanContext.fillStyle = '#222';
scanContext.font = '24px Arial';
for (const [text, x, y] of [
  ['Name', 55, 75], ['Amount', 440, 75],
  ['Books', 55, 165], ['12', 440, 165],
  ['Pens', 55, 255], ['7', 440, 255]
]) scanContext.fillText(text, x, y);
const scanDocument = await PDFDocument.create();
const scanImage = await scanDocument.embedPng(scanCanvas.toBuffer('image/png'));
scanDocument.addPage([420, 165]).drawImage(scanImage, { x: 0, y: 0, width: 420, height: 165 });
const scanInput = path.join(root, 'borderless-scan.pdf');
await writeFile(scanInput, await scanDocument.save());

const blurredCanvas = createCanvas(840, 330);
const blurredContext = blurredCanvas.getContext('2d');
blurredContext.fillStyle = '#fff';
blurredContext.fillRect(0, 0, 840, 330);
blurredContext.fillStyle = '#222';
blurredContext.font = '24px Arial';
blurredContext.filter = 'blur(2px)';
for (const [text, x, y] of [
  ['Name', 55, 75], ['Amount', 440, 75],
  ['Books', 55, 165], ['12', 440, 165],
  ['Pens', 55, 255], ['7', 440, 255]
]) blurredContext.fillText(text, x, y);
const blurredDocument = await PDFDocument.create();
const blurredImage = await blurredDocument.embedPng(blurredCanvas.toBuffer('image/png'));
blurredDocument.addPage([420, 165]).drawImage(blurredImage, { x: 0, y: 0, width: 420, height: 165 });
const blurredInput = path.join(root, 'borderless-scan-blurred.pdf');
await writeFile(blurredInput, await blurredDocument.save());

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const canonicalPath = value => path.resolve(String(value).replace(/^\\\\\?\\/, '')).toLowerCase();
const browser = await (async () => {
  const app = spawn(exe, [], {
    cwd: path.dirname(exe),
    windowsHide: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      TEMP: envTemp,
      TMP: envTemp,
      TOOLKNIT_QA_APP_DATA_DIR: appData,
      TOOLKNIT_QA_DEBUG_PORT: String(port)
    }
  });
  const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
    ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json')
    : import.meta.url);
  const { chromium } = require('playwright');
  let connected;
  try {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      assert.equal(app.exitCode, null, 'The native QA app must stay open while it is tested.');
      try {
        connected = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1000 });
        break;
      } catch {
        await sleep(200);
      }
    }
    assert(connected, 'The native WebView CDP endpoint did not become ready.');
    app.once('exit', () => {});
    return { app, browser: connected };
  } catch (error) {
    if (app.exitCode === null) app.kill();
    throw error;
  }
})();

try {
  let page;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    page = browser.browser.contexts().flatMap(context => context.pages())
      .find(candidate => /tauri\.localhost/.test(candidate.url()));
    if (page) break;
    await sleep(100);
  }
  assert(page, 'The real Tauri main WebView was not found.');
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => !document.querySelector('#appStartupMask') && window.__TAURI_INTERNALS__);
  await page.evaluate(async () => {
    const version = await window.__TAURI_INTERNALS__.invoke('plugin:app|version');
    localStorage.setItem('toolknit_release_notice_acknowledged_version', version);
  });
  await page.reload();
  await page.waitForFunction(() => !document.querySelector('#appStartupMask') && window.__TAURI_INTERNALS__);
  const releaseNotice = page.locator('#releaseNoticeAcknowledge');
  if (await releaseNotice.isVisible().catch(() => false)) {
    await releaseNotice.waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.querySelector('#releaseNoticeAcknowledge')?.disabled, { timeout: 15000 });
    await releaseNotice.click();
    await page.waitForFunction(() => document.querySelector('#releaseAnnouncement')?.inert);
  }
  const setOutputResult = await page.evaluate(async directory => {
    await window.__TAURI_INTERNALS__.invoke('set_output_root', { outputDir: directory });
    return window.__TAURI_INTERNALS__.invoke('get_output_root');
  }, outputRoot);
  assert.equal(canonicalPath(setOutputResult), canonicalPath(outputRoot));

  const nativeBoundary = await page.evaluate(async ({ exact, over, limit }) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const exactBytes = await invoke('read_file_binary_limited', { path: exact, maxBytes: limit });
    let undersizedLimitRejected = false;
    try {
      await invoke('read_file_binary_limited', { path: exact, maxBytes: limit - 1 });
    } catch {
      undersizedLimitRejected = true;
    }
    let overLimitRejected = false;
    try {
      await invoke('read_file_binary_limited', { path: over, maxBytes: limit });
    } catch {
      overLimitRejected = true;
    }
    return {
      exactBytes: exactBytes instanceof ArrayBuffer ? exactBytes.byteLength : -1,
      undersizedLimitRejected,
      overLimitRejected
    };
  }, { exact: acceptedInput, over: rejectedInput, limit: maxBytes });
  assert.deepEqual(nativeBoundary, {
    exactBytes: maxBytes,
    undersizedLimitRejected: true,
    overLimitRejected: true
  });

  const ocrStatus = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('local_ocr', { request: { action: 'status' } }));
  assert.equal(ocrStatus.ready, true, 'The isolated native app must load the copied installed OCR model.');

  await page.locator('.audio-list-item[data-tool="pdf-to-excel"]').first().evaluate(node => node.click());
  await page.waitForSelector('#pdfToExcelOverlay.visible');
  const veil = () => page.waitForFunction(() => {
    const node = document.querySelector('[data-tk-page-transition-veil]');
    return !node || getComputedStyle(node).visibility === 'hidden';
  });
  await veil();
  const chooseNativePath = nativePath => page.evaluate(value => {
    const input = document.querySelector('#pdfToExcelOverlay [data-part="file"]');
    const filename = value.split(/[\\/]/).pop();
    const file = new File([], filename, { type: 'application/pdf' });
    Object.defineProperty(file, 'path', { value });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, nativePath);
  await chooseNativePath(rejectedInput);
  await page.waitForFunction(() => document.querySelector('#pdfToExcelOverlay [data-part="status"]')
    ?.textContent.includes('超过 50 MiB'));
  await page.waitForFunction(() => [...document.querySelectorAll('#toastContainer .app-toast--error .app-toast-message')]
    .some(message => message.textContent.includes('超过 50 MiB')));
  const rejectionToastScreenshot = path.join(root, 'pdf-to-excel-size-rejection-toast.png');
  await page.screenshot({ path: rejectionToastScreenshot });
  assert.equal(await page.locator('#pdfToExcelOverlay [data-part="canvas"]').evaluate(canvas => canvas.width), 300,
    'The oversized PDF must be rejected before replacing the page preview.');

  await chooseNativePath(acceptedInput);
  await page.waitForFunction(() => document.querySelector('#pdfToExcelOverlay [data-part="status"]')?.textContent === '已加载页面。');
  await page.locator('#pdfToExcelOverlay [data-part="recognize"]').click();
  await page.waitForFunction(() => document.querySelector('#pdfToExcelOverlay [data-part="grid"] textarea')?.value === 'Item');
  const nativeOutputComplete = page.waitForFunction(() => {
    const output = document.querySelector('#pdfToExcelOverlay [data-part="output"]');
    return output && !output.hidden && output.textContent;
  });
  await page.locator('#pdfToExcelOverlay [data-part="save"]').click();
  await nativeOutputComplete;
  const outputPath = await page.locator('#pdfToExcelOverlay [data-part="output"]').textContent();
  assert(outputPath);
  assert.equal(canonicalPath(path.dirname(outputPath)), canonicalPath(path.join(outputRoot, 'PDF_To_Excel')));
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(outputPath);
  assert.equal(workbook.worksheets.length, 1);
  assert.equal(workbook.worksheets[0].getCell('A1').value, 'Item');
  assert.equal(workbook.worksheets[0].getCell('B2').value, 12);

  await chooseNativePath(scanInput);
  await page.waitForFunction(() => document.querySelector('#pdfToExcelOverlay [data-part="status"]')?.textContent === '已加载页面。');
  await page.locator('#pdfToExcelOverlay [data-part="recognize"]').click();
  await page.waitForFunction(() => {
    const fields = [...document.querySelectorAll('#pdfToExcelOverlay [data-part="grid"] textarea')];
    const text = fields.map(field => field.value).join('').replace(/\s+/g, '').toLowerCase();
    return fields.length >= 6 && ['name', 'amount', 'books', '12', 'pens', '7'].every(value => text.includes(value));
  }, null, { timeout: 120000 });
  const scanCells = await page.locator('#pdfToExcelOverlay [data-part="grid"] textarea')
    .evaluateAll(fields => fields.map(field => field.value));
  const scanOutputComplete = page.waitForFunction(() => {
    const output = document.querySelector('#pdfToExcelOverlay [data-part="output"]');
    return output && !output.hidden && output.textContent;
  });
  await page.locator('#pdfToExcelOverlay [data-part="save"]').click();
  await scanOutputComplete;
  const scanOutputPath = await page.locator('#pdfToExcelOverlay [data-part="output"]').textContent();
  assert.equal(canonicalPath(path.dirname(scanOutputPath)), canonicalPath(path.join(outputRoot, 'PDF_To_Excel')));
  const scanWorkbook = new ExcelJS.Workbook();
  await scanWorkbook.xlsx.readFile(scanOutputPath);
  assert.equal(scanWorkbook.worksheets.length, 1);
  const scanExportedText = scanWorkbook.worksheets[0].getSheetValues().flat().map(value => String(value ?? ''))
    .join('').replace(/\s+/g, '').toLowerCase();
  for (const value of ['name', 'amount', 'books', '12', 'pens', '7']) assert(scanExportedText.includes(value));

  await chooseNativePath(blurredInput);
  await page.waitForFunction(() => document.querySelector('#pdfToExcelOverlay [data-part="status"]')?.textContent === '已加载页面。');
  await page.locator('#pdfToExcelOverlay [data-part="recognize"]').click();
  try {
    await page.waitForFunction(() => {
      const fields = [...document.querySelectorAll('#pdfToExcelOverlay [data-part="grid"] textarea')];
      const text = fields.map(field => field.value).join('').replace(/\s+/g, '').toLowerCase();
      return fields.length >= 6 && ['name', 'amount', 'books', '12', 'pens', '7'].every(value => text.includes(value));
    }, null, { timeout: 45000 });
  } catch (error) {
    await page.screenshot({ path: path.join(root, 'blurred-scan-failure.png') });
    const diagnostics = await page.evaluate(() => ({
      status: document.querySelector('#pdfToExcelOverlay [data-part="status"]')?.textContent,
      cells: [...document.querySelectorAll('#pdfToExcelOverlay [data-part="grid"] textarea')].map(field => field.value),
      renderedImage: document.querySelector('#pdfToExcelOverlay [data-part="canvas"]')?.toDataURL('image/png'),
      busy: document.querySelector('#pdfToExcelOverlay [data-part="recognize"]')?.disabled
    }));
    if (diagnostics.renderedImage) {
      await writeFile(path.join(root, 'blurred-rendered-page.png'), Buffer.from(diagnostics.renderedImage.split(',')[1], 'base64'));
      delete diagnostics.renderedImage;
    }
    throw new Error(`Blurred scan recognition failed: ${JSON.stringify(diagnostics)}`, { cause: error });
  }
  const blurredCells = await page.locator('#pdfToExcelOverlay [data-part="grid"] textarea')
    .evaluateAll(fields => fields.map(field => field.value));
  const expectedBlurredCells = ['Name', 'Amount', 'Books', '12', 'Pens', '7'];
  assert.deepEqual(blurredCells, expectedBlurredCells, 'the blurred scan should preserve the source table cell content and order');
  const blurredOutputComplete = page.waitForFunction(() => {
    const output = document.querySelector('#pdfToExcelOverlay [data-part="output"]');
    return output && !output.hidden && output.textContent;
  });
  await page.locator('#pdfToExcelOverlay [data-part="save"]').click();
  await blurredOutputComplete;
  const blurredOutputPath = await page.locator('#pdfToExcelOverlay [data-part="output"]').textContent();
  const blurredWorkbook = new ExcelJS.Workbook();
  await blurredWorkbook.xlsx.readFile(blurredOutputPath);
  assert.deepEqual(['A1', 'B1', 'A2', 'B2', 'A3', 'B3']
    .map(cell => blurredWorkbook.worksheets[0].getCell(cell).value), ['Name', 'Amount', 'Books', 12, 'Pens', 7],
    'the blurred scan XLSX should match the reviewed table cell-for-cell');
  assert.deepEqual(errors, []);

  await page.screenshot({ path: path.join(root, 'native-pdf-to-excel.png') });
  await page.screenshot({ path: path.join(root, 'native-pdf-to-excel-ocr.png') });
  const report = {
    executable: browser.app.spawnfile,
    input: { bytes: maxBytes, overLimitBytes: pdfOverLimit.length },
    nativeBoundary,
    rejectionToastScreenshot,
    outputPath,
    worksheetCount: workbook.worksheets.length,
    cells: ['Item', 'Count', 'Books', '12', 'Pens', '7'],
    ocr: { engine: ocrStatus.engine, ready: ocrStatus.ready, recognizedCells: scanCells,
      outputPath: scanOutputPath, worksheetCount: scanWorkbook.worksheets.length,
      blurredScan: { recognizedCells: blurredCells, outputPath: blurredOutputPath, worksheetCount: blurredWorkbook.worksheets.length } },
    errors,
    passed: true
  };
  await writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.browser.close().catch(() => {});
  if (browser.app.exitCode === null && browser.app.signalCode === null) {
    const stopped = new Promise(resolve => browser.app.once('exit', resolve));
    browser.app.kill();
    await stopped;
  }
}
