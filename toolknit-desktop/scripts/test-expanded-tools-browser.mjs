import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { PDFDocument, rgb } from 'pdf-lib';
import JSZip from 'jszip';
import sharp from 'sharp';
import { EXPANDED_TOOLS } from '../src/features/expanded-tools/catalog.js';
const runs = path.resolve('tmp/test-runs');
await mkdir(runs, { recursive: true });
const dir = await mkdtemp(path.join(runs, 'expanded-tools-browser-'));
process.env.TEMP = dir;
process.env.TMP = dir;
const sampleSvg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64"><rect width="96" height="64" fill="#ececd8"/><rect x="25" y="12" width="46" height="40" fill="#416eb0"/></svg>',
);
const png = await sharp(sampleSvg).png().toBuffer(),
  image = { name: 'sample.png', mimeType: 'image/png', buffer: png };
const oldImage = await sharp(png).resize(64, 40).png().toBuffer();
const samplePdf = await PDFDocument.create();
const sheet = samplePdf.addPage([220, 110]);
sheet.drawText('Invoice test', { x: 20, y: 70, color: rgb(0.1, 0.1, 0.1) });
const pdf = { name: 'invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await samplePdf.save()) };
const port = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0, open: false } });
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
await page.addInitScript(() => {
  const delayed = (window.expandedTestFiles = new Map());
  function hold(name, work) {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const done = held.then(work);
    delayed.set(name, { release, done });
    return done;
  }
  const fileText = File.prototype.text;
  File.prototype.text = function () {
    if (this.name.startsWith('delayed-')) return hold(this.name, () => fileText.call(this));
    return fileText.call(this);
  };
  const decode = window.createImageBitmap.bind(window);
  window.createImageBitmap = (input, ...args) =>
    input.name?.startsWith('delayed-') ? hold(input.name, () => decode(input, ...args)) : decode(input, ...args);
  const toBlob = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
    if (window.holdFirstGridTile && this.width === 32 && this.height === 21) {
      window.holdFirstGridTile = false;
      return void hold('first-grid-tile', () => new Promise(resolve => {
        toBlob.call(this, blob => { callback(blob); resolve(); }, ...args);
      }));
    }
    return toBlob.call(this, callback, ...args);
  };
});
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.setDefaultTimeout(18000);
const root = page.locator('#expandedToolsOverlay'),
  field = (id) => root.locator(`[data-field="${id}"]`),
  action = (id) => root.locator(`[data-action="${id}"]`),
  status = () => root.locator('[data-expand-status]').innerText(),
  settle = () =>
    page.waitForFunction(() => {
      const veil = document.querySelector('[data-tk-page-transition-veil]');
      return !veil || getComputedStyle(veil).visibility === 'hidden';
    });
async function open(id) {
  await page
    .locator(`[data-tool="${id}"]`)
    .first()
    .evaluate((el) => el.click());
  await root.waitFor({ state: 'visible' });
  await root.locator('[data-expand-controls] > *').first().waitFor({ state: 'visible' });
  await settle();
}
async function close() {
  await root.locator('[data-expand-close]').click();
  await root.waitFor({ state: 'hidden' });
  await settle();
}
async function complete() {
  await page.waitForFunction(
    () =>
      document.querySelector('#expandedToolsOverlay [data-expand-cancel]')?.hidden &&
      document.querySelector('#expandedToolsOverlay [data-expand-status]')?.textContent !== '处理中…',
  );
  assert.ok(
    !(await root
      .locator('[data-expand-status]')
      .evaluate((el) => el.classList.contains('productivity-error'))),
    await status(),
  );
}
async function run(id) {
  await action(id).click();
  await complete();
}
async function download(id, name) {
  const pending = page.waitForEvent('download');
  await action(id).click();
  const item = await pending,
    file = path.join(dir, name);
  await item.saveAs(file);
  return await readFile(file);
}
const waitForFile = name => page.waitForFunction(key => window.expandedTestFiles.has(key), name);
const releaseFile = name => page.evaluate(async key => {
  const pending = window.expandedTestFiles.get(key);
  pending.release();
  await pending.done;
}, name);
async function brush(canvas) {
  const rect = await canvas.boundingBox();
  await page.mouse.move(rect.x + rect.width * 0.2, rect.y + rect.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * 0.6, rect.y + rect.height * 0.6, { steps: 6 });
  await page.mouse.up();
}
try {
  await page.goto(port.resolvedUrls.local[0]);
  await page.waitForFunction(
    () => !document.getElementById('appStartupMask') && !document.querySelector('.app')?.inert,
  );
  assert.equal(
    await page.locator('.content-section:not([data-category="home"]) .audio-list-item[data-tool]').count(),
    124,
  );
  for (const tool of EXPANDED_TOOLS) {
    await open(tool.id);
    assert.ok(await root.locator('h1').innerText());
    const nav = root.locator('.tk-tool-nav');
    assert.equal(await nav.count(), 1, tool.id);
    for (const control of ['back', 'help', 'feedback', 'settings', 'minimize', 'maximize', 'close']) {
      assert.ok(await nav.locator(`.tk-nav-${control}`).isVisible(), `${tool.id}: ${control}`);
    }
    await close();
  }
  console.log('All 28 new entry routes opened from the production homepage');
  await open('invoice-print');
  await field('files').setInputFiles([pdf, image]);
  await run('generate');
  const invoice = await download('save', 'invoice-result.pdf');
  assert.equal((await PDFDocument.load(invoice)).getPageCount(), 1);
  await field('layout').selectOption('4');
  await action('save').click();
  await page.waitForFunction(() => document.querySelector('[data-expand-status]')?.classList.contains('productivity-error'));
  assert.match(await status(), /请先生成排版/);
  await field('margin').fill('');
  await action('generate').click();
  await page.waitForFunction(() => document.querySelector('[data-expand-status]')?.textContent.includes('有效范围'));
  await field('margin').fill('10');
  await run('generate');
  await close();
  console.log('Invoice A4 PDF + image layout passed');
  await open('id-card-copy');
  await field('front').setInputFiles(image);
  await field('back').setInputFiles(image);
  await run('generate');
  const id = await download('pdf', 'id-copy.pdf');
  assert.equal((await PDFDocument.load(id)).getPageCount(), 1);
  await field('watermark').fill('Updated watermark');
  await field('watermark').press('Tab');
  await action('pdf').click();
  await page.waitForFunction(() => document.querySelector('[data-expand-status]')?.classList.contains('productivity-error'));
  assert.match(await status(), /请先合成/);
  await close();
  console.log('ID card A4 PDF passed');
  await open('image-editor');
  const pendingSource = 'delayed-editor.png';
  await field('source').setInputFiles({ ...image, name: pendingSource, buffer: oldImage });
  await waitForFile(pendingSource);
  await field('source').setInputFiles(image);
  await root.locator('canvas').waitFor();
  await releaseFile(pendingSource);
  assert.equal(await root.locator('canvas').evaluate(canvas => canvas.width), 96);
  await brush(root.locator('canvas'));
  const edited = await download('save', 'editor.png');
  assert.equal((await sharp(edited).metadata()).width, 96);
  await close();
  await open('image-watermark');
  await field('files').setInputFiles(image);
  await run('preview');
  await download('save', 'watermark.png');
  await close();
  await open('image-upscale');
  await field('image').setInputFiles(image);
  await field('scale').selectOption('2');
  await run('preview');
  const up = await download('save', 'upscale.png');
  assert.equal((await sharp(up).metadata()).width, 192);
  await close();
  await open('id-photo');
  await field('image').setInputFiles(image);
  await run('simple');
  const photo = await download('photo', 'photo.jpg');
  assert.equal((await sharp(photo).metadata()).width, 295);
  await close();
  await open('image-remove-watermark');
  await field('image').setInputFiles(image);
  await root.locator('canvas').waitFor();
  await brush(root.locator('canvas'));
  await run('repair');
  const repair = await download('save', 'repair.png');
  assert.equal((await sharp(repair).metadata()).width, 96);
  await close();
  await open('image-grid-split');
  const pendingGrid = 'delayed-grid.png';
  await field('image').setInputFiles({ ...image, name: pendingGrid, buffer: oldImage });
  await action('preview').click();
  await waitForFile(pendingGrid);
  await field('image').setInputFiles(image);
  await page.evaluate(() => { window.holdFirstGridTile = true; });
  const gridDownload = download('save', 'grid.zip');
  await waitForFile('first-grid-tile');
  const mascot = root.locator('[data-expand-mascot]');
  assert.equal(await mascot.isVisible(), true, 'expanded tools show the original mascot while processing');
  assert.match(await mascot.evaluate(node => getComputedStyle(node).backgroundImage), /spider\.png/);
  await releaseFile(pendingGrid);
  await releaseFile('first-grid-tile');
  const grid = await JSZip.loadAsync(await gridDownload);
  await mascot.waitFor({ state: 'hidden' });
  const tiles = Object.values(grid.files);
  assert.equal(tiles.length, 9);
  for (const tile of tiles) {
    const { width } = await sharp(await tile.async('nodebuffer')).metadata();
    assert.equal(width, 32, `${tile.name} uses the current 96px image`);
  }
  await close();
  await open('image-metadata');
  await field('image').setInputFiles(image);
  await run('inspect');
  const clean = await download('strip', 'clean.png');
  assert.equal((await sharp(clean).metadata()).width, 96);
  await close();
  console.log('Seven image-tool output paths passed');
  await open('qr-tool');
  await field('text').fill('https://toolknit.com');
  await action('generate').click();
  await page.waitForFunction(() => document.querySelector('[data-qr]')?.width === 512);
  const qr = await download('save', 'qr.png');
  await field('image').setInputFiles({ name: 'qr.png', mimeType: 'image/png', buffer: qr });
  await action('decode').click();
  await page.waitForFunction(() => document.querySelector('[data-output]')?.value === 'https://toolknit.com');
  await close();
  await open('csv-chart');
  await action('parse').click();
  const chart = await download('save', 'chart.png');
  assert.ok(chart.length > 100);
  await field('data').fill('label,value\n' + Array.from({ length: 1001 }, (_, i) => `row${i},${i}`).join('\n'));
  await action('parse').click();
  await page.waitForFunction(() => document.querySelector('[data-expand-status]')?.classList.contains('productivity-error'));
  assert.match(await status(), /1000/);
  await field('data').fill('label,value\ninvalid,abc');
  await action('parse').click();
  assert.match(await status(), /数据列需为数值/);
  const staleDownload = page.waitForEvent('download', { timeout: 700 }).catch(error => {
    if (error.name !== 'TimeoutError') throw error;
    return null;
  });
  await action('save').click();
  assert.equal(await staleDownload, null, 'An invalid CSV cannot download the last chart');
  assert.match(await status(), /请先生成图表/);
  const pendingCsv = 'delayed-paste.csv';
  await field('csv').setInputFiles({ name: pendingCsv, mimeType: 'text/csv', buffer: Buffer.from('old,data\nlate,1') });
  await waitForFile(pendingCsv);
  const pasted = 'latest,value\nnew,2';
  await field('data').fill(pasted);
  await action('parse').click();
  await releaseFile(pendingCsv);
  assert.equal(await field('data').inputValue(), pasted);
  assert.match(await root.locator('[data-preview]').textContent(), /new \| 2/);
  // Hold a pending upload while closing and reopening the reused overlay.
  const closingCsv = 'delayed-reopen.csv';
  await field('csv').setInputFiles({ name: closingCsv, mimeType: 'text/csv', buffer: Buffer.from('old,data\nlate,1') });
  await waitForFile(closingCsv);
  await close();
  await open('csv-chart');
  await releaseFile(closingCsv);
  assert.match(await field('data').inputValue(), /月份,销售额/);
  await close();
  await open('signature-maker');
  await brush(root.locator('canvas'));
  await field('pdf').setInputFiles(pdf);
  await field('y').fill('40');
  await download('sign', 'signed.pdf');
  await close();
  await page.setViewportSize({ width: 720, height: 480 });
  await open('whiteboard');
  const navRect = await root.locator('.tk-tool-nav').boundingBox();
  const railRect = await root.locator('.expanded-rail').boundingBox();
  assert.ok(railRect.y >= navRect.y + navRect.height, 'Compact toolbar does not cover the settings');
  const board = root.locator('canvas');
  const boardRect = await board.boundingBox();
  assert.ok(boardRect.width >= 300 && boardRect.y + boardRect.height <= 480, 'Compact canvas stays on screen');
  assert.ok(Math.abs(boardRect.width / boardRect.height - 1200 / 720) < .03, 'Scaled canvas preserves drawing coordinates');
  const widthField = field('width');
  assert.notEqual(await widthField.evaluate(el => getComputedStyle(el).backgroundImage), 'none');
  await widthField.focus();
  await page.waitForFunction(() => getComputedStyle(document.activeElement).getPropertyValue('--tk-field-fill').trim() === '100%');
  await brush(board);
  const boardPng = await download('save', 'board.png');
  const { data: drawnPixels, info: drawnInfo } = await sharp(boardPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(drawnInfo.width, 1200);
  assert.ok(drawnPixels.some((value, index) => index % 4 === 3 && value > 0), 'Compact canvas exports the drawn stroke');
  await close();
  await page.setViewportSize({ width: 1440, height: 900 });
  await open('gradient-maker');
  await field('width').fill('96');
  await field('height').fill('64');
  const gradient = await download('save', 'gradient.png');
  assert.equal((await sharp(gradient).metadata()).height, 64);
  await close();
  await open('screen-measure');
  await field('image').setInputFiles(image);
  const surface = root.locator('canvas');
  await surface.waitFor();
  const bounds = await surface.boundingBox();
  await page.mouse.click(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.2);
  await page.mouse.click(bounds.x + bounds.width * 0.6, bounds.y + bounds.height * 0.6);
  assert.match(await root.locator('[data-result]').innerText(), /距离/);
  await close();
  console.log('QR, chart, signature, whiteboard, gradient and measure passed');
  await open('unit-converter');
  await field('value').fill('100');
  await field('from').selectOption('cm');
  await field('to').selectOption('m');
  assert.equal(await root.locator('[data-result]').innerText(), '1 m');
  await close();
  await open('number-to-words');
  await field('value').fill('10001.23');
  assert.equal(await root.locator('[data-result]').innerText(), '壹万零壹元贰角叁分');
  await close();
  await open('percentage-calculator');
  await field('mode').selectOption('change');
  await field('a').fill('80');
  await field('b').fill('100');
  assert.equal(await root.locator('[data-result]').innerText(), '25%');
  await field('b').fill('');
  assert.equal(await root.locator('[data-result]').innerText(), '—');
  await close();
  await open('focus-timer');
  await field('mode').selectOption('stopwatch');
  await action('start').click();
  await page.waitForTimeout(1100);
  await action('start').click();
  assert.notEqual(await root.locator('[data-clock]').innerText(), '00:00:00');
  await field('mode').selectOption('countdown');
  await field('minutes').fill('7');
  await field('minutes').press('Tab');
  await action('reset').click();
  await close();
  await open('focus-timer');
  assert.equal(await field('minutes').inputValue(), '7');
  assert.equal(await root.locator('[data-clock]').innerText(), '00:07:00');
  await close();
  await open('daily-planner');
  await field('title').fill('Example appointment');
  await action('add').click();
  assert.match(await root.locator('[data-plan]').innerText(), /Example appointment/);
  await root.locator('[data-plan] button').first().click();
  await close();
  await open('device-test');
  await action('start').click();
  await page.keyboard.down('A');
  assert.equal(
    await root.locator('[data-code="KeyA"]').evaluate((el) => el.classList.contains('is-pressed')),
    true,
  );
  await page.keyboard.up('A');
  await close();
  console.log('All calculation, timer, planner and keyboard workflows passed');
  assert.deepEqual(errors, []);
  console.log('No page errors');
} finally {
  await browser.close();
  await port.close();
}
