import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { encode as encodeBmp } from 'bmp-ts';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { PDFDocument } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';

const root = path.resolve('tmp/test-runs');
await mkdir(root, { recursive: true });
const output = await mkdtemp(path.join(root, 'document-scan-'));
console.log(output);
const outDir = process.env.TOOLKNIT_TEST_DIST || 'dist';
const server = await preview({ configFile: false, logLevel: 'error', build: { outDir },
  preview: { host: '127.0.0.1', port: 0 } });
const browser = await chromium.launch({ executablePath: process.env.TOOLKNIT_TEST_BROWSER });
const url = server.resolvedUrls.local[0];
const errors = [];
const page = await browser.newPage({ viewport: { width: 1100, height: 700 }, acceptDownloads: true });
page.setDefaultTimeout(7000);
page.on('pageerror', e => { errors.push(e.message); console.error(e); });
await page.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin
  ? route.continue() : route.fulfill({ body: '{}', contentType: 'application/json' }));
await page.addInitScript(() => {
  localStorage.setItem('toolknit-lang', 'zh');
  localStorage.setItem('toolknit.theme.v3', 'light');
  localStorage.setItem('toolknit.recording-mode.prompt-dismissed.v1', 'true');
});
const pdf = await PDFDocument.create();
pdf.addPage([100, 200]);
pdf.addPage([300, 150]);
const canvas = createCanvas(320, 160);
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#4094c4';
ctx.fillRect(0, 0, 320, 160);
const image = { name: 'contract.png', mimeType: 'image/png', buffer: canvas.toBuffer('image/png') };
const scanBmp = encodeBmp({ width: 320, height: 160, data: Buffer.from(ctx.getImageData(0,0,320,160).data) }).data;
const jpg = { name: 'receipt.jpg', mimeType: 'image/jpeg', buffer: canvas.toBuffer('image/jpeg') };
const file = { name: 'invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
const q = id => page.locator('#ds-' + id);
const click = id => q(id).click();
const labels = () => page.locator('.ds-select').evaluateAll(nodes => nodes.map(n => n.title));
const shot = name => page.screenshot({ path: path.join(output, name + '.png') });
const ready = () => page.waitForFunction(() => !document.querySelector('#ds-import').disabled);
try {
  await page.goto(url);
  await page.locator('[data-tool="document-scan"]').first().evaluate(el => el.click());
  await page.waitForSelector('#documentScanOverlay.visible');
  await page.waitForFunction(() => !document.querySelector('[data-tk-page-transition-veil]') ||
    getComputedStyle(document.querySelector('[data-tk-page-transition-veil]')).visibility === 'hidden');
  await q('input').setInputFiles([image, { ...image, name: 'broken.png', buffer: Buffer.from('bad') }, file, jpg]);
  await ready();
  assert.match(await q('status').innerText(), /broken.png/);
  assert.deepEqual(await labels(), [image.name, file.name, file.name, jpg.name]);
  const rows = page.locator('.ds-select');
  const a = await rows.first().boundingBox(), b = await rows.nth(1).boundingBox();
  await page.mouse.move(a.x + 20, a.y + 10);
  await page.mouse.down();
  await page.mouse.move(b.x + 20, b.y + 14, { steps: 10 });
  await page.mouse.up();
  assert.deepEqual(await labels(), [file.name, image.name, file.name, jpg.name]);
  await click('rotate');
  await click('exportTab');
  await shot('mixed');
  const download = page.waitForEvent('download');
  await click('save');
  const pdfPath = path.join(output, 'mixed.pdf');
  await (await download).saveAs(pdfPath);
  const result = await PDFDocument.load(await readFile(pdfPath));
  assert.deepEqual(result.getPages().map(p => [p.getWidth(), p.getHeight()]), [[100,200],[120,240],[300,150],[240,120]]);
  await page.locator('.ds-row input').nth(1).check();
  await q('format').selectOption('jpg');
  const imageDownload = page.waitForEvent('download');
  await click('save');
  const imagePath = path.join(output, 'rotated.jpg');
  await (await imageDownload).saveAs(imagePath);
  const { loadImage } = await import('@napi-rs/canvas');
  const rotated = await loadImage(imagePath);
  assert.deepEqual([rotated.width, rotated.height], [160,320]);
  await click('remove');
  assert.deepEqual(await labels(), [file.name, file.name, jpg.name]);

  // Exercise the production Channel adapter and real media encoders with a
  // deterministic WIA transport. No test devices are registered in the app.
  let moduleUrl;
  for (const filename of await readdir(path.join(outDir, 'assets'))) {
    if (!/^tool-.*\.js$/.test(filename)) continue;
    if ((await readFile(path.join(outDir, 'assets', filename), 'utf8')).includes('as initDocumentScanTool')) {
      moduleUrl = '/assets/' + filename;
      break;
    }
  }
  assert.ok(moduleUrl);
  await page.evaluate(async ({ moduleUrl, image }) => {
    const { initDocumentScanTool } = await import(moduleUrl);
    const previous = document.querySelector('#documentScanOverlay');
    const overlay = previous.cloneNode(true);
    previous.replaceWith(overlay);
    overlay.querySelector('#ds-list').replaceChildren();
    const callbacks = new Map();
    let serial = 0, feed, end;
    window.writes = [];
    window.jobs = [];
    window.__TAURI_INTERNALS__ = {
      transformCallback(cb) { callbacks.set(++serial, cb); return serial; },
      unregisterCallback(id) { callbacks.delete(id); },
      async invoke(command, args, opts) {
        if (command === 'scan_discover') return ['A','B'].map(id => ({ id, name: 'M500', connection: id === 'A' ? 'usb' : 'lan' }));
        if (command === 'scan_connect') return [{ feeder: false, duplex: false, paper: [0,1], dpi: window.changed ? [150] : [300,200], color: [3,2] },
          { feeder: true, duplex: true, paper: [0], dpi: [300,200], color: [3,2] }];
        if (command === 'scan_start') {
          const callback = callbacks.get(args.pages.id);
          let index = 0;
          window.jobs.push([args.id, args.settings]);
          feed = () => callback({ index: index++, message: Uint8Array.from(atob(image), c => c.charCodeAt(0)).buffer });
          return new Promise(resolve => {
            end = status => {
              callback({ index: index++, message: new TextEncoder().encode(status).buffer });
              callback({ index, end: true });
              resolve();
            };
          });
        }
        if (command === 'scan_cancel') return end('cancelled');
        if (command === 'scan_folder') return window.nextFolder || 'D:/first';
        if (command === 'scan_conflicts') return window.conflict ? [args.names[0]] : [];
        if (command === 'scan_write') {
          const target = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(opts.headers['x-toolknit-output']), c => c.charCodeAt(0))));
          if (target.name.endsWith('.pdf')) {
            window.pdfBytes = Array.from(args);
            return target.folder + '/' + target.name;
          }
          window.writes.push({ ...target, bytes: [...args.slice(0, 4)] });
          if (target.name.endsWith('002.png') && target.folder.endsWith('first')) throw new Error('disk full');
          return target.folder + '/' + target.name;
        }
        if (command === 'scan_open' || command === 'open_path') return;
        throw new Error(command);
      }
    };
    window.feed = () => feed();
    window.end = status => end(status);
    window.scanner = initDocumentScanTool({ overlay, isTauri: true });
    window.scanner.open();
  }, { moduleUrl, image: scanBmp.toString('base64') });
  await q('demo').uncheck();
  const add = async (alias, index) => {
    if (await q('manager').isHidden()) await click('manage');
    await q('found').locator('button').nth(index).click();
    await q('settings').waitFor();
    await click('manage');
    await q('alias').fill(alias);
    await q('alias').blur();
    await click('manage');
  };
  await add('前台', 0);
  await q('source').selectOption('true');
  await q('duplex').check();
  await add('财务室', 0);
  await q('device').selectOption('A');
  assert.equal(await q('duplex').isChecked(), true);
  await click('start');
  assert.equal(await q('mascot').isVisible(), true, 'the scan mascot is displayed during scanning');
  assert.match(await q('mascot').evaluate(node => getComputedStyle(node).backgroundImage), /spider\.png/);
  await q('device').selectOption('B');
  await page.evaluate(() => { feed(); feed(); end('offline'); });
  await ready();
  assert.equal(await q('mascot').isHidden(), true, 'the mascot is removed when scanning ends');
  assert.deepEqual(await labels(), ['前台','前台']);
  assert.match(await q('status').innerText(), /前台.*2.*\n.*断开/);
  assert.equal(await q('device').inputValue(), 'B');
  const scan = async (n, status = 'ok') => {
    await click('start');
    await page.evaluate(({ n, status }) => { for (let i = 0; i < n; ++i) feed(); end(status); }, { n, status });
    await page.waitForFunction(() => document.querySelector('#ds-cancel').hidden);
  };
  await scan(1);
  await q('input').setInputFiles([file]);
  await ready();
  const before = ['前台','前台','财务室',file.name,file.name];
  assert.deepEqual(await labels(), before);
  await rows.nth(1).click();
  await q('mode').selectOption('after');
  await scan(2);
  assert.deepEqual(await labels(), [...before.slice(0,2),'财务室','财务室',...before.slice(2)]);
  assert.match(await q('caption').innerText(), /第 3 页/);
  await click('undo');
  assert.deepEqual(await labels(), before);
  await q('filter').selectOption('A');
  assert.deepEqual(await labels(), ['前台','前台']);
  await q('filter').selectOption('');
  await rows.nth(2).click();
  await q('mode').selectOption('replace');
  await scan(1,'jam');
  assert.deepEqual(await labels(), before);
  assert.equal(await q('review').isHidden(), true);
  await q('device').selectOption('A');
  await click('reconnect');
  await scan(1);
  await shot('replacement');
  await click('keep');
  assert.deepEqual(await labels(), before);
  await scan(1);
  await click('accept');
  assert.deepEqual(await labels(), ['前台','前台','前台',file.name,file.name]);
  await click('exportTab');
  await q('format').selectOption('pdf');
  await q('range').selectOption('all');
  await click('save');
  await ready();
  const confirmed = await PDFDocument.load(Uint8Array.from(await page.evaluate(() => window.pdfBytes)));
  assert.equal(confirmed.getPageCount(), 5);
  assert.deepEqual(confirmed.getPages().map(p => Math.round(p.getWidth())), [77,77,77,100,300]);
  await click('scanTab');
  await click('undo');
  assert.deepEqual(await labels(), before);
  await q('mode').selectOption('before');
  await click('start');
  await page.evaluate(() => feed());
  await click('cancel');
  await ready();
  assert.deepEqual(await labels(), ['前台','前台','前台','财务室',file.name,file.name]);
  await click('undo');
  await click('rotate');
  await page.locator('.ds-row input').nth(0).check();
  await page.locator('.ds-row input').nth(2).check();
  await click('exportTab');
  await q('format').selectOption('png');
  await page.evaluate(() => { window.conflict = true; });
  await click('save');
  await q('conflicts').waitFor();
  await click('rename');
  await q('name').fill('测试');
  await click('save');
  await click('overwrite');
  await q('retry').waitFor();
  await page.evaluate(() => { window.conflict = false; window.nextFolder = 'D:/second'; });
  await click('folder');
  await click('retry');
  await ready();
  const writes = await page.evaluate(() => window.writes);
  assert.deepEqual(writes.map(w => [w.name,w.folder,w.overwrite]), [
    ['测试-001.png','D:/first',true],['测试-002.png','D:/first',false],['测试-002.png','D:/second',false]
  ]);
  assert.ok(writes.every(w => w.bytes.join() === '137,80,78,71'));
  assert.equal(await q('retry').isHidden(), true);
  await click('scanTab');
  await q('device').selectOption('B');
  await page.evaluate(() => { window.changed = true; scanner.close(); scanner.open(); });
  await q('confirm').waitFor();
  assert.equal(await q('device').inputValue(), 'B');
  assert.equal(await q('start').isDisabled(), true);
  await click('confirm');
  assert.equal(await q('dpi').inputValue(), '150');
  await page.setViewportSize({ width: 720, height: 480 });
  await shot('compact');
  assert.deepEqual(await page.evaluate(() => window.jobs.map(([id]) => id)), ['A','B','B','B','A','A','A']);
  const dark = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  dark.setDefaultTimeout(10000);
  dark.on('pageerror', error => errors.push(error.message));
  await dark.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin
    ? route.continue() : route.fulfill({ body: '{}', contentType: 'application/json' }));
  await dark.addInitScript(() => {
    localStorage.setItem('toolknit-lang', 'en');
    localStorage.setItem('toolknit.theme.v3', 'dark');
    localStorage.setItem('toolknit.recording-mode.prompt-dismissed.v1', 'true');
  });
  await dark.goto(url);
  await dark.locator('[data-tool="document-scan"]').first().evaluate(el => el.click());
  await dark.waitForSelector('#documentScanOverlay.visible');
  await dark.locator('#ds-input').setInputFiles(image);
  await dark.waitForSelector('.ds-select');
  assert.equal(await dark.locator('.ds-bar h1').textContent(), 'Document scanner');
  await dark.waitForFunction(() => !document.querySelector('[data-tk-page-transition-veil]') ||
    getComputedStyle(document.querySelector('[data-tk-page-transition-veil]')).visibility === 'hidden');
  await dark.screenshot({ path: path.join(output, 'dark.png') });
  await dark.locator('[data-ds-close]').click();
  await dark.waitForSelector('#documentScanOverlay.visible', { state: 'hidden' });
  await dark.locator('[data-tool="document-scan"]').first().evaluate(el => el.click());
  await dark.waitForSelector('#documentScanOverlay.visible .ds-select');
  // With no hardware, exercise the built-in sample acquisition source end to end.
  const sample = id => dark.locator('#ds-' + id);
  const sampleStart = async () => {
    await sample('start').click();
    await dark.waitForFunction(() => document.querySelector('#ds-cancel').hidden);
  };
  const names = () => dark.locator('.ds-select').evaluateAll(rows => rows.map(button => button.title));
  assert.equal(await sample('device').inputValue(), 'demo-front');
  await sample('sheets').fill('3');
  await sample('event').selectOption('disconnect');
  await sample('start').click();
  await sample('device').selectOption('demo-finance');
  await dark.waitForFunction(() => document.querySelector('#ds-cancel').hidden);
  const front = 'Front desk · Sample scan', finance = 'Finance · Sample scan';
  assert.deepEqual(await names(), [image.name, front, front]);
  assert.match(await sample('status').textContent(), /disconnected/);
  await sampleStart();
  assert.deepEqual(await names(), [image.name, front, front, finance]);
  await dark.locator('.ds-select').nth(1).click();
  await sample('mode').selectOption('replace');
  await sample('event').selectOption('jam');
  await sampleStart();
  assert.match(await sample('status').textContent(), /Paper jam/);
  assert.equal(await sample('review').isHidden(), true);
  assert.deepEqual(await names(), [image.name, front, front, finance]);
  await sampleStart();
  await sample('compare').click();
  assert.match(await sample('caption').textContent(), /Original · Front desk/);
  await sample('compare').click();
  assert.match(await sample('caption').textContent(), /Replacement preview · Finance/);
  await dark.screenshot({ path: path.join(output, 'sample-review.png') });
  await sample('accept').click();
  assert.deepEqual(await names(), [image.name, finance, front, finance]);
  await sample('undo').click();
  await sample('device').selectOption('demo-front');
  await sample('reconnect').click();
  await sample('duplex').check();
  await sample('sheets').fill('1');
  await sample('mode').selectOption('after');
  await sampleStart();
  assert.deepEqual(await names(), [image.name, front, front, front, front, finance]);
  await sample('undo').click();
  await sample('sheets').fill('3');
  await sample('start').click();
  await dark.waitForFunction(() => document.querySelectorAll('.ds-select').length === 5);
  await sample('cancel').click();
  await dark.waitForFunction(() => document.querySelector('#ds-cancel').hidden);
  assert.equal((await names()).length, 5);
  await sample('exportTab').click();
  const sampleDownload = dark.waitForEvent('download');
  await sample('save').click();
  const samplePath = path.join(output, 'sample-batch.pdf');
  await (await sampleDownload).saveAs(samplePath);
  const samplePdf = await PDFDocument.load(await readFile(samplePath));
  assert.equal(samplePdf.getPageCount(), 5);
  assert.ok(Math.abs(samplePdf.getPage(1).getWidth() - 595) < 1);
  await dark.close();
  assert.deepEqual(errors, []);
  console.log('Document scan browser checks passed');
} catch (error) {
  await shot('failure');
  throw error;
} finally { await browser.close(); await server.close(); }
