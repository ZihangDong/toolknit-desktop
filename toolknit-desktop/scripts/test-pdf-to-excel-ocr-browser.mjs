import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import {
  PDFDocument, StandardFonts, clip, concatTransformationMatrix, degrees, drawObject, endPath,
  popGraphicsState, pushGraphicsState, rectangle, setTextRenderingMode, TextRenderingMode
} from 'pdf-lib';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ExcelJS = require('exceljs');
const runExecutable = promisify(execFile);
const modelRunner = process.env.TOOLKNIT_TEST_OCR_RUNNER;
const testRoot = path.resolve('tmp/test-runs');
await mkdir(testRoot, { recursive: true });
const output = await mkdtemp(path.join(testRoot, 'pdf-to-excel-ocr-'));
const inference = path.join(output, 'inference');
await mkdir(inference);

const pageWidth = 580;
const pageHeight = 255;
const table = [['Name', 'Amount'], ['Books', 12], ['Pens', 7]];
const marginText = [
  ['Inventory', 40, 220], ['2026', 430, 220],
  ['Internal', 40, 45], ['Page 1', 430, 45]
];
const nativeTable = table.flatMap((row, i) =>
  row.map((value, column) => [String(value), column === 0 ? 40 : 230, [241, 200, 165][i]]));
const fullScan = { x: 0, y: 0, width: pageWidth, height: pageHeight };
const smallScan = { x: 40, y: 90, width: 300, height: 70 };
const scanBelowNativeTable = { ...smallScan, y: 20 };
const scanBesideNativeTable = { ...smallScan, x: 260, y: 135 };
const alignedHeader = [
  ['Inventory', 40, 242], ['2026', 430, 242],
  ['Internal', 40, 226], ['Page 1', 430, 226]
];
const mixedNativeItems = [['Item', 40, 220], ['Qty', 230, 220], ['Paper', 40, 180], ['5', 230, 180]];
const scanLines = table.flatMap((row, i) => row.map((text, column) => ({
  text: String(text),
  x: column === 0 ? 0.07 : 0.53,
  y: [0.29, 0.52, 0.74][i]
})));

function positionedScanLines(firstRow, height) {
  if (height < 24) return scanLines.slice(0, 4).map((line, index) => ({ ...line, y: index < 2 ? 0.38 : 0.8 }));
  return firstRow ? scanLines.map((line, index) => index < 2 ? { ...line, y: firstRow } : line) : scanLines;
}

function makeScan({ width, height }, firstRow) {
  const canvas = createCanvas(width * 2, height * 2);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#222';
  ctx.font = (height < 24 ? Math.floor(height * 0.66) : height < 100 ? 28 : 36) + 'px Arial';
  for (const { text, x, y } of positionedScanLines(firstRow, height)) ctx.fillText(text, x * canvas.width, y * canvas.height);
  return canvas.toBuffer('image/png');
}

const logo = createCanvas(30, 20);
const logoContext = logo.getContext('2d');
logoContext.fillStyle = '#1769aa';
logoContext.fillRect(0, 0, logo.width, logo.height);
logoContext.strokeStyle = '#fff';
logoContext.lineWidth = 3;
logoContext.beginPath();
logoContext.moveTo(3, 15);
logoContext.lineTo(11, 5);
logoContext.lineTo(17, 12);
logoContext.lineTo(26, 3);
logoContext.stroke();

async function writePdf(name, {
  items = [], scan, secondScan, firstRow, withLogo = false, logoBounds,
  clippedLogo = false, rotate = 0, repeatedScans = [], pageHeight: documentPageHeight = pageHeight,
  fontSize = 10, rightAlignedTable = false, headerAlign = 'right', drawTableLines = false,
  gridLines = [30, 185, 325, 530], tableRows, centerValues = false, invisibleText = false
} = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage(rotate === 90
    ? [documentPageHeight, pageWidth] : [pageWidth, documentPageHeight]);
  page.setRotation(degrees(rotate));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  if (repeatedScans.length) {
    const image = await doc.embedPng(makeScan(scan, firstRow));
    const key = page.node.newXObject('Scan', image.ref);
    for (const y of repeatedScans) {
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(scan.width, 0, 0, scan.height, scan.x, y),
        drawObject(key), popGraphicsState());
    }
  } else {
    for (const image of [scan, secondScan].filter(Boolean)) {
      const placement = rotate === 90
        ? { ...image, x: documentPageHeight - image.y, y: image.x, rotate: degrees(rotate) } : image;
      page.drawImage(await doc.embedPng(makeScan(image, firstRow)), placement);
    }
  }
  if (withLogo) page.drawImage(await doc.embedPng(logo.toBuffer('image/png')), logoBounds
    ?? { x: 500, y: 220, width: 30, height: 20 });
  if (clippedLogo) {
    page.pushOperators(pushGraphicsState(), rectangle(500, 220, 30, 20), clip(), endPath());
    page.drawImage(await doc.embedPng(logo.toBuffer('image/png')), fullScan);
    page.pushOperators(popGraphicsState());
  }
  let renderedItems = items;
  if (rightAlignedTable) {
    const rows = tableRows ?? [
      ['Item', 'Qty', 'Amount'], ['Books', '2', '8'],
      ['Tables', '12', '1200'], ['Desks', '240', '1200000']
    ];
    renderedItems = [...items, ...rows.flatMap((row, index) => row.map((value, column) => {
      const text = String(value);
      const width = font.widthOfTextAtSize(text, fontSize);
      const right = column === 0 ? null : column === 1 ? 300 : 500;
      let x = right === null ? 45 : right - width;
      if (!index && column && headerAlign === 'left') x = column === 1 ? 205 : 345;
      if (!index && column && headerAlign === 'center') x = (column === 1 ? 255 : 427.5) - width / 2;
      if (index && column && centerValues) x = (column === 1 ? 255 : 427.5) - width / 2;
      return [text, x, 300 - index * 40];
    }))].filter(([text]) => text);
    if (drawTableLines) {
      const bottom = 325 - rows.length * 40;
      for (const x of gridLines) {
        page.drawLine({ start: { x, y: bottom }, end: { x, y: 325 }, thickness: 0.5 });
      }
      for (let y = bottom; y <= 325; y += 40) {
        page.drawLine({ start: { x: 30, y }, end: { x: 530, y }, thickness: 0.5 });
      }
    }
  }
  if (invisibleText) page.pushOperators(pushGraphicsState(), setTextRenderingMode(TextRenderingMode.Invisible));
  for (const [text, x, y] of renderedItems) {
    const [left, baseline] = rotate === 90 ? [documentPageHeight - y, x] : [x, y];
    page.drawText(text, { x: left, y: baseline, font, size: fontSize, rotate: degrees(rotate) });
  }
  if (invisibleText) page.pushOperators(popGraphicsState());
  const filename = path.join(output, name + '.pdf');
  await writeFile(filename, await doc.save());
  return filename;
}

const fixture = path.join(output, 'fixture.html');
await writeFile(fixture, `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/src/styles/index.css"></head><body><main class="app"></main><script type="module">
import markup from '/src/features/pdf-to-excel/template.js';
import { initPdfToExcelTool } from '/src/features/pdf-to-excel/tool.js';
document.body.insertAdjacentHTML('beforeend', markup);
window.__pdfExcel = initPdfToExcelTool({
  overlay: document.getElementById('pdfToExcelOverlay'),
  isTauri: false,
  ocrRuntime: {
    browserAvailable: !location.search,
    ensure: async () => window.__ensurePdfExcelFixture(),
    recognize: async imageData => window.__recognizePdfExcelFixture(imageData)
  }
});
window.__pdfExcel.open();
</script></body></html>`);

const server = await createServer({
  configFile: false,
  logLevel: 'error',
  cacheDir: path.join(output, 'vite-cache'),
  optimizeDeps: { entries: [fixture], include: ['exceljs'], noDiscovery: true },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }
});
await server.listen();
const browser = await chromium.launch({
  headless: true,
  ...(process.env.TOOLKNIT_TEST_BROWSER
    ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER }
    : { channel: 'msedge' })
});

function containsInk(ctx, x, y, width, height) {
  const { data } = ctx.getImageData(Math.floor(x), Math.floor(y), Math.ceil(width), Math.ceil(height));
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] < 100 && data[i + 1] < 100 && data[i + 2] < 100 && data[i + 3] > 200) return true;
  }
  return false;
}

try {
  const context = await browser.newContext({ acceptDownloads: true });
  await context.route(/\/src\/locales\/(?:zh|en)\.json(?:\?|$)/, route =>
    route.request().headers().accept?.includes('application/json') ? route.fulfill({
      contentType: 'application/json',
      path: path.join('src/locales', path.basename(new URL(route.request().url()).pathname))
    }) : route.continue());
  const page = await context.newPage();
  const errors = [];
  const dialogs = [];
  let recognitionCalls = 0;
  let unobstructedScan;
  let active;
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', async dialog => {
    dialogs.push(dialog.message());
    if (active.confirmSkip) await dialog.accept();
    else await dialog.dismiss();
  });
  await page.exposeFunction('__ensurePdfExcelFixture', async () => {
    if (active.setupDenied) throw new Error('ocr:cancelled');
  });
  await page.exposeFunction('__recognizePdfExcelFixture', async imageData => {
    recognitionCalls++;
    active.calls++;
    if (active.pause && active.calls === 2) {
      active.pause.entered.resolve();
      await active.pause.release.promise;
    }
    if (active.failSecond && active.calls === 2) throw new Error('ocr:inference');
    if (active.fail) throw new Error('ocr:inference');
    if (active.checkLogo && active.calls <= 2) return { width: 300, height: 150, lines: [] };
    if (active.pageNumberOnly) return {
      width: 600, height: 300,
      lines: [{ text: 'Page 1', x: 500, y: 250, width: 50, height: 12, confidence: 1 }]
    };
    assert(active.scan, 'native pages must use their text layer');
    const bytes = Buffer.from(imageData.split(',')[1], 'base64');
    if (active.rememberRaster && !unobstructedScan) unobstructedScan = bytes;
    if (active.overlap && active.calls === 1) {
      assert(unobstructedScan?.equals(bytes), 'removing overlay text must preserve the underlying raster pixels');
    }
    const inputImage = await loadImage(bytes);
    const canvas = createCanvas(inputImage.width, inputImage.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(inputImage, 0, 0);
    const scan = active.scan;
    const pageHeightPixels = (active.pageHeight ?? pageHeight) * 2.5;
    assert(Math.abs(canvas.width - scan.width * 2.5) <= pageWidth * 2.5 * 3 / 256 + 2
      && Math.abs(canvas.height - scan.height * 2.5) <= pageHeightPixels * 3 / 256 + 2,
      'OCR uses the raster region within the renderer’s bounding-box precision');
    const sx = canvas.width / scan.width;
    const sy = canvas.height / scan.height;
    for (const [label, x, y] of active.overlap || active.repeatedScans ? [] : active.items ?? []) {
      if (x < scan.x || x >= scan.x + scan.width || y < scan.y || y + 10 > scan.y + scan.height) continue;
      assert(!containsInk(ctx, (x - scan.x) * sx, (scan.y + scan.height - y - 10) * sy, 14 * sx, 11 * sy),
        'OCR input still contains native margin text: ' + label);
    }
    const lines = positionedScanLines(active.firstRow, scan.height).map(({ text, x, y }) => ({
      text, x: x * canvas.width, y: y * canvas.height - 20,
      width: 70, height: 20, confidence: 1
    }));
    for (const line of lines) {
      assert(containsInk(ctx, line.x, line.y - 10, line.width, 35),
        'OCR input lost rasterized table cell: ' + line.text);
    }
    if (!modelRunner || active.failSecond || active.pause) return { width: canvas.width, height: canvas.height, lines };

    const inputPath = path.join(inference, 'model-input.png');
    await writeFile(inputPath, bytes);
    await runExecutable(modelRunner, ['ocr_native_model_matrix', '--ignored', '--nocapture'], {
      cwd: path.dirname(modelRunner),
      env: { ...process.env, TOOLKNIT_OCR_FIXTURES: inference }
    });
    return JSON.parse(await readFile(path.join(inference, 'model-input.ocr.json'), 'utf8'));
  });

  const fixtureUrl = new URL(path.relative('.', fixture).replaceAll('\\', '/'), server.resolvedUrls.local[0]);
  await page.goto(fixtureUrl.href);
  await page.waitForFunction(() => window.__pdfExcel);
  const part = key => page.locator('#pdfToExcelOverlay [data-part="' + key + '"]');
  const cells = part('grid').locator('textarea');
  async function recognize(name, options) {
    active = { ...options, calls: 0 };
    const before = recognitionCalls;
    const previousDialogs = dialogs.length;
    await part('file').setInputFiles(await writePdf(name, options));
    await page.waitForFunction(name => document.querySelector('#pdfToExcelOverlay [data-part="fileName"]')
      ?.textContent === name + '.pdf', name);
    await part('recognize').click();
    await page.waitForFunction(() => !window.__pdfExcel.busy);
    const calls = recognitionCalls - before;
    const scanCount = options.scan ? options.repeatedScans?.length ?? (options.secondScan ? 2 : 1) : 0;
    const logoCalls = options.checkLogo ? 2 : 0;
    const detail = name + ' (' + await part('status').textContent() + ')';
    if (options.unavailable) assert.equal(calls, 0, detail);
    else if (scanCount && modelRunner && !options.fail && !options.pageNumberOnly && !options.failSecond && !options.pause) {
      assert(calls >= scanCount + logoCalls, detail);
    } else assert.equal(calls, scanCount + logoCalls, detail);
    assert.equal(dialogs.length - previousDialogs, Object.hasOwn(options, 'confirmSkip') ? 1 : 0, detail);
  }

  async function assertWorkbook(name, expected) {
    assert.equal(await cells.count(), expected.flat().length, name + ' (' + await part('status').textContent() + ')');
    const downloadReady = page.waitForEvent('download', { timeout: 10000 });
    await part('save').click();
    const download = await downloadReady;
    const workbookPath = path.join(output, download.suggestedFilename());
    await download.saveAs(workbookPath);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(workbookPath);
    assert.equal(workbook.worksheets.length, 1);
    const [sheet] = workbook.worksheets;
    assert.equal(sheet.rowCount, expected.length, name);
    assert.equal(sheet.columnCount, expected[0].length, name);
    assert.deepEqual(expected.map((row, i) => row.map((_, j) => sheet.getCell(i + 1, j + 1).value)), expected, name);
    return sheet;
  }

  const rightAlignedRows = [
    ['Item', 'Qty', 'Amount'], ['Books', 2, 8],
    ['Tables', 12, 1200], ['Desks', 240, 1200000]
  ];
  for (const count of [1, 2]) {
    const tableRows = rightAlignedRows.slice(0, count + 1);
    for (const drawTableLines of [false, true]) {
      for (const y of [361, 360, 350]) {
        const name = `short-invoice-${count}-${drawTableLines ? 'grid' : 'plain'}-${y}`;
        await recognize(name, { rightAlignedTable: true, headerAlign: 'center', drawTableLines,
          tableRows, pageHeight: 460, fontSize: 12, items: [['Invoice 42', 45, y], ['2026-12-01', 420, y]] });
        const book = await assertWorkbook(name, [['Invoice 42', '', '2026-12-01'], ...tableRows]);
        for (const [label, total] of [['Qty', count === 1 ? 2 : 14], ['Amount', count === 1 ? 8 : 1208]]) {
          const column = book.getRow(2).values.indexOf(label);
          assert.equal(tableRows.slice(1).reduce((sum, _, i) => sum + book.getCell(i + 3, column).value, 0), total, name);
        }
      }
    }
  }
  for (const headerAlign of ['right', 'left', 'center']) {
    for (const drawTableLines of [false, true]) {
      const name = `native-right-aligned-table-${headerAlign}-header${drawTableLines ? '-with-grid' : ''}`;
      await recognize(name, { rightAlignedTable: true, headerAlign, drawTableLines, pageHeight: 460, fontSize: 12 });
      const sheet = await assertWorkbook(name, rightAlignedRows);
      const sum = column => [2, 3, 4].reduce((total, row) => total + Number(sheet.getCell(row, column).value), 0);
      assert.equal(sum(2), 254, `${name} Qty column sum`);
      assert.equal(sum(3), 1201208, `${name} Amount column sum`);
      for (const y of [405, 361, 360, 350]) {
        const invoice = `${name}-invoice-${y}`;
        await recognize(invoice, { rightAlignedTable: true, headerAlign, drawTableLines, pageHeight: 460, fontSize: 12,
          items: [['Invoice 42', 45, y], ['2026-12-01', 420, y]] });
        const book = await assertWorkbook(invoice, [['Invoice 42', '', '2026-12-01'], ...rightAlignedRows]);
        for (const [label, total] of [['Qty', 254], ['Amount', 1201208]]) {
          const column = book.getRow(2).values.indexOf(label);
          assert.equal([3, 4, 5].reduce((n, row) => n + book.getCell(row, column).value, 0), total, invoice);
        }
      }
    }
  }

  await recognize('separate-sparse-heading', {
    rightAlignedTable: true, headerAlign: 'left', drawTableLines: true, pageHeight: 460, fontSize: 12,
    gridLines: [30, 185, 250, 325, 530]
  });
  await assertWorkbook('only the ruled-off heading is independent', [
    ['Item', 'Qty', '', 'Amount'], ['Books', '', 2, 8], ['Tables', '', 12, 1200], ['Desks', '', 240, 1200000]
  ]);

  for (const drawTableLines of [false, true]) {
    for (const [variant, tableRows, items = [], expected = tableRows, centerValues = false] of [
      ['centered-values', rightAlignedRows, [], rightAlignedRows, true],
      ['missing-heading', [['Item', '', 'Amount'], ...rightAlignedRows.slice(1)]],
      ['invoice-margins', rightAlignedRows,
        [['Invoice 42', 45, 405], ['2026-12-01', 420, 405], ['Internal', 45, 24], ['Page 1', 495, 24]],
        [['Invoice 42', '', '2026-12-01'], ...rightAlignedRows, ['Internal', '', 'Page 1']]],
      ['total-row', rightAlignedRows, [['Total', 205, 145], ['1201208', 453.3, 145]],
        [...rightAlignedRows, ['', 'Total', 1201208]]],
      ['single-detail', rightAlignedRows.slice(0, 2)],
      ['sparse-amount', [rightAlignedRows[0], ['Books', 2, ''], ['Tables', 12, ''], rightAlignedRows[3]]],
      ['empty-qty', [rightAlignedRows[0], ['Books', '', 8], ['Tables', '', 1200], ['Desks', '', 1200000]]],
      ['title-and-page-number', rightAlignedRows, [['Monthly Sales', 45, 380], ['Page 1', 505, 18]],
        [['Monthly Sales', '', ''], ...rightAlignedRows, ['', '', 'Page 1']]]
    ]) {
      const name = variant + (drawTableLines ? '-grid' : '-borderless');
      await recognize(name, { rightAlignedTable: true, headerAlign: 'left', drawTableLines, pageHeight: 460,
        fontSize: 12, tableRows, items, centerValues });
      await assertWorkbook(name, expected);
    }
  }

  const compactScan = { x: 40, y: 380, width: 120, height: 60 };
  const nativeRows = [['Item', 'Qty'], ['Paper', 5]];
  const shortScan = { x: 80, y: 28, width: 155, height: 22 };
  await recognize('native-table-with-short-scan', { items: mixedNativeItems, scan: shortScan });
  await assertWorkbook('short scan contributes to the exported workbook', [...nativeRows, ...table.slice(0, 2)]);
  await recognize('keep-native-table-after-declining-ocr-model-setup', {
    items: mixedNativeItems, withLogo: true, logoBounds: fullScan, setupDenied: true, confirmSkip: true
  });
  await assertWorkbook('declining the model keeps the native table after confirmation', nativeRows);
  for (const [position, y, expected] of [
    ['header', 380, [...table, ...nativeRows]],
    ['body', 285, [...table, ...nativeRows]],
    ['footer', 15, [...nativeRows, ...table]]
  ]) {
    const name = `compact-${position}-scan`;
    await recognize(name, { items: mixedNativeItems, scan: { ...compactScan, y }, pageHeight: 460 });
    await assertWorkbook(name, expected);
  }
  await recognize('compact-header-scan-ocr-error', {
    items: mixedNativeItems, scan: compactScan, pageHeight: 460, fail: true
  });
  assert.equal(await part('save').isEnabled(), false);

  const logoOptions = { items: nativeTable, pageHeight: 460, withLogo: true };
  await recognize('native-table-with-geometric-header-logo', {
    ...logoOptions, logoBounds: { ...compactScan, width: 30, height: 20 }, checkLogo: true, confirmSkip: true
  });
  await assertWorkbook('native table with small logo', table);

  await recognize('native-table-with-large-geometric-header-logo', {
    ...logoOptions, logoBounds: { ...compactScan, width: 60, height: 30 }, checkLogo: true, confirmSkip: false
  });
  assert.equal(await part('save').isEnabled(), false, 'declining to skip an unreadable region must leave export disabled');

  await recognize('mixed-page-with-unreadable-header-logo', {
    ...logoOptions, items: mixedNativeItems, logoBounds: compactScan, scan: { ...compactScan, y: 285 },
    checkLogo: true, confirmSkip: true
  });
  assert.equal(await part('status').textContent(), '已跳过部分扫描区域。导出前请核对已提取的表格。');
  await assertWorkbook('skipping an unreadable logo preserves both extracted tables', [...table, ...nativeRows]);

  for (const [name, options, expected] of [
    ['native-edge-table', { items: nativeTable }, table],
    ['native-table-on-rotated-page', { items: nativeTable, rotate: 90 }, table],
    ['native-edge-table-logo', { items: nativeTable, withLogo: true, checkLogo: true, confirmSkip: true }, table],
    ['native-table-with-clipped-decoration', { items: nativeTable, clippedLogo: true, checkLogo: true, confirmSkip: true }, table],
    ['native-page-number', { items: [['Page 2', 480, 10]] }, [['Page 2']]],
    ['scan-only', { scan: fullScan }, table],
    ['full-scan-with-inset-header-footer', { scan: fullScan, items: marginText }, table],
    ['full-scan-with-aligned-header', { scan: fullScan, items: alignedHeader }, table],
    ['scan-with-ink-near-edge', { scan: fullScan, firstRow: 0.14, rememberRaster: true }, table],
    ['scan-with-native-text-over-ink', { scan: fullScan, firstRow: 0.14, overlap: true,
      items: [['Inventory', 40, 219], ['Amounts', 306, 219]] }, table],
    ['scan-with-invisible-text-layer', { scan: fullScan, firstRow: 0.14, overlap: true,
      items: mixedNativeItems, invisibleText: true }, table],
    ['native-table-and-separate-scan', { scan: scanBelowNativeTable, items: mixedNativeItems },
      [['Item', 'Qty'], ['Paper', 5], ...table]],
    ['native-table-beside-scan', { scan: scanBesideNativeTable, items: mixedNativeItems },
      [['Item', 'Qty'], ['Paper', 5], ...table]],
    ['native-table-and-scan-on-rotated-page', { scan: scanBelowNativeTable, items: mixedNativeItems, rotate: 90 },
      [['Item', 'Qty'], ['Paper', 5], ...table]],
    ['native-total-below-scan', { scan: smallScan, items: [['Total 120', 40, 12]] },
      [...table, ['Total 120', '']]],
    ['two-scanned-regions', { scan: smallScan, secondScan: { ...smallScan, y: 10 } }, [...table, ...table]],
    ['repeated-placements-of-one-scan-image', { scan: { ...smallScan, height: 55 }, repeatedScans: [192, 130, 68, 6],
      items: [['Subtotal', 40, 123], ['19', 230, 123]] }, [...table, ...table, ['Subtotal', 19], ...table, ...table]],
    ['small-scanned-table-with-page-number', { scan: smallScan, items: [['Page 1', 480, 10]] }, table]
  ]) {
    await recognize(name, options);
    await assertWorkbook(name, expected);
  }

  await recognize('blank-pdf-page', {});
  assert.equal(await cells.count(), 0);
  assert.equal(await part('save').isEnabled(), false);
  assert.equal(await part('tableLabel').isHidden(), true);
  assert.equal(await part('status').evaluate(node => node.classList.contains('is-error')), false);
  assert.equal(await part('status').textContent(), '本页未找到可导出的表格内容。');
  await page.evaluate(async () => (await import('/src/i18n.js')).setLangWithoutFade('en'));
  assert.equal(await part('status').textContent(), 'No table content was found on this page.');

  const pause = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
  const cancelled = recognize('cancel-during-second-scan', { scan: smallScan, secondScan: { ...smallScan, y: 10 }, pause });
  try {
    await Promise.race([pause.entered.promise, cancelled.then(() => assert.fail('OCR ended before the second region'))]);
    await part('cancel').click();
  } finally {
    pause.release.resolve();
  }
  await cancelled;
  assert.equal(await cells.count(), 0, 'cancellation must discard the first completed scan region');
  assert.equal(await part('save').isEnabled(), false);

  for (const [name, options] of [
    ['small-scan-ocr-error', { fail: true }],
    ['small-scan-ocr-page-number-only', { pageNumberOnly: true }],
    ['mixed-page-ocr-error', { fail: true, scan: scanBelowNativeTable, items: mixedNativeItems }],
    ['second-region-ocr-error', { failSecond: true, secondScan: { ...smallScan, y: 10 } }],
    ['small-scan-no-ocr-runtime', { unavailable: true }]
  ]) {
    if (options.unavailable) {
      fixtureUrl.search = '?no-ocr';
      await page.goto(fixtureUrl.href);
      await page.waitForFunction(() => window.__pdfExcel);
    }
    await recognize(name, { scan: smallScan, items: [['Page 1', 480, 10]], ...options });
    assert.equal(await cells.count(), 0, name);
    assert.equal(await part('save').isEnabled(), false, name);
    assert.equal(await part('status').evaluate(node => node.classList.contains('is-error')), true, name);
  }
  await recognize('sparse-native-table-with-logo-no-ocr', {
    items: nativeTable.slice(0, 3), withLogo: true, unavailable: true, confirmSkip: true
  });
  await assertWorkbook('sparse native table with logo', [['Name', 'Amount'], ['Books', '']]);
  await recognize('geometric-header-logo-may-be-skipped-without-ocr', {
    items: nativeTable, pageHeight: 460, withLogo: true, unavailable: true, confirmSkip: true,
    logoBounds: { x: 40, y: 380, width: 30, height: 15 }
  });
  await assertWorkbook('geometric header logo without OCR runtime', table);
  await recognize('native-table-over-full-page-background-without-ocr', {
    items: mixedNativeItems, withLogo: true, logoBounds: fullScan, unavailable: true, confirmSkip: true
  });
  await assertWorkbook('all native cells over a full-page raster background', nativeRows);
  for (const [position, y] of [['header', 244], ['footer', 42]]) {
    const items = [['Item', 40, y], ['Qty', 230, y], ['Paper', 40, y - 27], ['5', 230, y - 27]];
    const name = `native-${position}-table-over-raster-background`;
    await recognize(name, { items, withLogo: true, logoBounds: fullScan, unavailable: true, confirmSkip: true });
    await assertWorkbook(name, nativeRows);
  }
  await recognize('native-title-and-table-over-raster-background', {
    items: [['Inventory', 40, 240], ['Item', 40, 155], ['Qty', 230, 155], ['Paper', 40, 125], ['5', 230, 125]],
    withLogo: true, logoBounds: fullScan, unavailable: true, confirmSkip: true
  });
  await assertWorkbook('isolated native title above the body table', [['Inventory', ''], ...nativeRows]);
  await recognize('short-scan-needs-explicit-skip-without-ocr', {
    items: mixedNativeItems, scan: shortScan, unavailable: true, confirmSkip: false
  });
  assert.equal(await part('save').isEnabled(), false);
  await recognize('compact-header-scan-no-ocr', {
    items: mixedNativeItems, scan: compactScan, pageHeight: 460, unavailable: true, confirmSkip: false
  });
  assert.equal(await part('save').isEnabled(), false);
  await recognize('compact-header-scan-no-ocr-confirm-skip', {
    items: mixedNativeItems, scan: compactScan, pageHeight: 460, unavailable: true, confirmSkip: true
  });
  assert.match(dialogs.at(-1), /Local OCR is unavailable/);
  assert.match(await part('status').textContent(), /Some scanned regions were skipped/);
  await assertWorkbook('native table after confirming skip without OCR', nativeRows);
  assert.deepEqual(errors, []);
  console.log('PASS native and scanned PDF routing, OCR error handling and XLSX cell readback (' + (modelRunner ? 'local OCR model' : 'simulated OCR') + ')');
} finally {
  await browser.close();
  await server.close();
}
