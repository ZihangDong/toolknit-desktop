import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { preview } from 'vite';
import { PDFDocument } from 'pdf-lib';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
  ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const runs = path.resolve('tmp/test-runs');
await mkdir(runs, { recursive: true });
const out = await mkdtemp(path.join(runs, 'pdf-concurrency-browser-'));
const server = await preview({ configFile: false, logLevel: 'error',
  build: { outDir: process.env.TOOLKNIT_TEST_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 0 }
});
const url = 'http://127.0.0.1:' + server.httpServer.address().port;
const executablePath = process.env.TOOLKNIT_TEST_BROWSER;
const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : process.platform === 'win32' ? { channel: 'msedge' } : {})
});
const report = [];
async function setup(native) {
  const context = await browser.newContext({ viewport: { width: 1320, height: 900 }, reducedMotion: 'reduce' });
  await context.route('**/*', route => new URL(route.request().url()).origin === url
    ? route.continue() : route.fulfill({ body: '{}', contentType: 'application/json' }));
  await context.addInitScript(native => {
    localStorage.setItem('toolknit-lang', 'zh');
    if (!native) return;
    const picker = window.pickerProbe = { calls: [], commands: [] };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: () => 1, unregisterCallback: () => {},
      invoke(command, args) {
        picker.commands.push([command, args]);
        if (command === 'plugin:dialog|open' && !args.options.directory) {
          return new Promise(resolve => picker.calls.push({ resolve, args }));
        }
        if (command === 'get_file_size') return Promise.resolve(500);
        if (command === 'plugin:event|listen') return Promise.resolve(1);
        return Promise.resolve(null);
      },
    };
  }, native);
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(url);
  return page;
}
const nativeSpecs = [
  ['pdf-merge', 'pdfMerge', 'Cta', true],
  ['pdf-split', 'pdfSplit', 'Cta', true],
  ['pdf-rotate', 'pdfRotate', 'Cta', false],
  ['pdf-compress', 'pdfCompress', 'Cta', true],
  ['pdf-to-image', 'pdfToImage', 'Cta', false],
  ['pdf-to-scan', 'pdfScan', 'Pick', false],
  ['pdf-to-ppt', 'pdfPpt', 'Pick', false],
  ['pdf-editor', 'pdfEditor', 'Cta', false],
];
const turn = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const openTool = async (page, tool, prefix) => {
  await page.locator('.audio-list-item[data-tool="' + tool + '"]').first().evaluate(node => node.click());
  await page.locator('#' + prefix + 'Overlay').waitFor();
};
try {
  for (const [tool, prefix, suffix, mult] of nativeSpecs) {
    const page = await setup(true);
    try {
      await openTool(page, tool, prefix);
      const button = page.locator('#' + prefix + suffix);
      await button.evaluate(node => { node.click(); node.click(); });
      await page.waitForFunction(() => pickerProbe.calls.length > 0);
      await turn(page);
      const count = await page.evaluate(() => pickerProbe.calls.length);
      await page.locator('#' + prefix + 'Back').evaluate(node => node.click());
      await page.locator('#' + prefix + 'Overlay').waitFor({ state: 'hidden' });
      await openTool(page, tool, prefix);
      await button.evaluate(node => node.click());
      await page.waitForFunction(() => pickerProbe.calls.length > 1);
      await page.evaluate(mult => pickerProbe.calls[0].resolve(mult ? ['C:\\old-result.pdf'] : 'C:\\old-result.pdf'), mult);
      await turn(page);
      const oldResult = await page.evaluate(prefix => {
        const overlay = document.getElementById(prefix + 'Overlay');
        return {
          fileInUi: overlay.textContent.includes('old-result.pdf'),
          fileCommands: pickerProbe.commands.filter(([command, args]) => command !== 'plugin:dialog|open' &&
            JSON.stringify(args ?? {}).includes('old-result.pdf')).map(([command]) => command)
        };
      }, prefix);
      await button.evaluate(node => node.click());
      await turn(page);
      const currentPickStillPending = await page.evaluate(() => pickerProbe.calls.length === 2);
      await page.evaluate(() => pickerProbe.calls[1].resolve(null));
      await turn(page);
      await button.evaluate(node => node.click());
      await page.waitForFunction(() => pickerProbe.calls.length === 3);
      await page.evaluate(() => pickerProbe.calls[2].resolve(null));
      report.push({ tool, type: 'simulated-native-dialog', outstandingOpensFromTwoClicks: count,
        oldResultAfterReopen: oldResult, currentPickStillPending });
    } catch (error) { report.push({ tool, error: error.message }); }
    await page.context().close();
  }
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const pdfBytes = Buffer.from(await pdf.save());

  {
    const page = await setup(false);
    const tool = 'pdf-merge', prefix = 'pdfMerge';
    try {
      const fixture = await PDFDocument.create();
      fixture.addPage();
      fixture.addPage();
      const bytes = Buffer.from(await fixture.save());
      const upload = async names => {
        const chooser = page.waitForEvent('filechooser');
        await page.locator('#pdfMergeCta').evaluate(node => node.click());
        await (await chooser).setFiles(names.map(name => ({ name, mimeType: 'application/pdf', buffer: bytes })));
        await page.locator('#pdfMergeProcessBtn').waitFor();
        await page.locator('#pdfMergeProcessBtn').evaluate(node => node.click());
      };
      await page.evaluate(() => {
        const read = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = function () {
          if (this.name !== 'old-slow.pdf') return read.call(this);
          return new Promise(resolve => { window.finishOldMergeRead = () => resolve(read.call(this)); });
        };
      });
      await openTool(page, tool, prefix);
      await upload(['old-first.pdf', 'old-slow.pdf']);
      await page.waitForFunction(() => !!window.finishOldMergeRead);
      await openTool(page, 'pdf-to-ppt', 'pdfPpt');
      await openTool(page, tool, prefix);
      await upload(['new-first.pdf', 'new-second.pdf']);
      const tiles = page.locator('#pdfMergeWorkspace .pdf-editor-tile');
      await tiles.last().waitFor();
      const tilesBeforeOldRead = await tiles.count();
      await page.evaluate(() => window.finishOldMergeRead());
      await turn(page);
      const tilesAfterOldRead = await tiles.count();
      report.push({ tool, type: 'browser-stale-load-preview-cleanup', tilesBeforeOldRead, tilesAfterOldRead });
    } catch (error) { report.push({ tool, type: 'browser-stale-load-preview-cleanup', error: error.message }); }
    await page.context().close();
  }


  const exportSpecs = [
    ['pdf-merge', 'pdfMerge', 'CommitBtn'],
    ['pdf-split', 'pdfSplit', 'DownloadCurrentBtn'],
    ['pdf-rotate', 'pdfRotate', 'DownloadAllBtn'],
  ];
  for (const [tool, prefix, exportButton] of exportSpecs) {
    const page = await setup(true);
    try {
      await page.evaluate(bytes => {
        const bridge = window.__TAURI_INTERNALS__;
        const invoke = bridge.invoke;
        bridge.invoke = (command, args) => {
          if (command === 'get_output_root') return Promise.resolve('C:\\mock-output');
          if (command === 'get_file_size') return Promise.resolve(bytes.length);
          if (command === 'read_file_binary_limited') return Promise.resolve(Uint8Array.from(bytes));
          if (command === 'write_unique_file_binary') return new Promise(resolve => { window.finishPdfWrite = resolve; });
          return invoke(command, args);
        };
      }, [...pdfBytes]);
      await openTool(page, tool, prefix);
      await page.locator('#' + prefix + 'Cta').evaluate(node => node.click());
      await page.waitForFunction(() => pickerProbe.calls.length > 0);
      await page.evaluate(tool => pickerProbe.calls[0].resolve(tool === 'pdf-merge' ? ['C:\\one.pdf', 'C:\\two.pdf']
        : tool === 'pdf-split' ? ['C:\\one.pdf'] : 'C:\\one.pdf'), tool);
      await page.locator('#' + prefix + 'ProcessBtn').waitFor();
      await page.locator('#' + prefix + 'ProcessBtn').evaluate(node => node.click());
      if (tool !== 'pdf-merge') await page.locator('#' + prefix + 'Workspace').waitFor();
      if (tool !== 'pdf-merge') await page.locator('#' + prefix + exportButton).evaluate(node => node.click());
      await page.waitForFunction(() => !!window.finishPdfWrite);
      await page.locator('.audio-list-item[data-tool=pdf-to-ppt]').first().evaluate(node => node.click());
      const cancelButton = page.locator(prefix === 'pdfRotate' ? '#pdfRotateProcessMask [data-rotate-cancel]' : '#' + prefix + 'ProcessCancel');
      const cancelDisabled = await cancelButton.isDisabled();
      await page.keyboard.press('Escape');
      await page.locator('#pdfPptOverlay.visible').waitFor({ timeout: 700 }).catch(() => {});
      const closedWhileCommitting = (await page.locator('#' + prefix + 'Overlay.visible').count()) === 0;
      await page.evaluate(() => window.finishPdfWrite('C:\\mock-output\\exported.pdf'));
      await turn(page);
      report.push({ tool, type: 'simulated-native-delayed-atomic-publish',
        closedWhileCommitting, cancelDisabled, successVisible: (await page.locator('#' + prefix + 'SuccessOverlay.visible').count()) > 0 });
    } catch (error) { report.push({ tool, type: 'simulated-native-delayed-atomic-publish', error: error.message }); }
    await page.context().close();
  }


  const scanCommit = await setup(true);
  try {
    await scanCommit.evaluate(() => {
      const bridge = window.__TAURI_INTERNALS__;
      const invoke = bridge.invoke;
      bridge.invoke = (command, args) => {
        if (command === 'get_output_root') return Promise.resolve('C:\\mock-output');
        if (command === 'begin_pdf_enhance_write') return Promise.resolve('scan-sample');
        if (command === 'append_pdf_enhance_chunk') return Promise.resolve();
        if (command === 'finalize_pdf_enhance_write') return new Promise(resolve => { window.finishScanWrite = resolve; });
        return invoke(command, args);
      };
    });
    await openTool(scanCommit, 'pdf-to-scan', 'pdfScan');
    await scanCommit.locator('#pdfScanFileInput').setInputFiles({ name: 'scan-commit.pdf', mimeType: 'application/pdf', buffer: pdfBytes });
    await scanCommit.locator('#pdfScanExport').waitFor();
    await scanCommit.waitForFunction(() => !document.getElementById('pdfScanExport').disabled);
    await scanCommit.locator('#pdfScanExport').evaluate(node => node.click());
    await scanCommit.waitForFunction(() => !!window.finishScanWrite);
    const cancelDisabled = await scanCommit.locator('#pdfScanCancel').isDisabled();
    await scanCommit.keyboard.press('Escape');
    await scanCommit.locator('#pdfScanBack').evaluate(node => node.click());
    await turn(scanCommit);
    const closedWhileCommitting = !(await scanCommit.locator('#pdfScanOverlay').isVisible());
    await scanCommit.evaluate(() => window.finishScanWrite('C:\\mock-output\\scan-commit.pdf'));
    await turn(scanCommit);
    report.push({ tool: 'pdf-to-scan', type: 'simulated-native-delayed-atomic-publish',
      closedWhileCommitting, cancelDisabled, successVisible: (await scanCommit.locator('#pdfScanSuccessOverlay.visible').count()) > 0 });
  } catch (error) { report.push({ tool: 'pdf-to-scan', type: 'simulated-native-delayed-atomic-publish', error: error.message }); }
  await scanCommit.context().close();


  for (const [tool, prefix, suffix] of nativeSpecs) {
    const page = await setup(false);
    try {
      await openTool(page, tool, prefix);
      const originalPick = page.waitForEvent('filechooser');
      await page.locator('#' + prefix + suffix).evaluate(node => node.click());
      const retiredInput = (await originalPick).element();
      await page.locator('#' + prefix + 'Back').evaluate(node => node.click());
      await page.locator('#' + prefix + 'Overlay').waitFor({ state: 'hidden' });
      await openTool(page, tool, prefix);
      const currentPick = page.waitForEvent('filechooser');
      await page.locator('#' + prefix + suffix).evaluate(node => node.click());
      const currentInput = (await currentPick).element();
      await page.evaluate(() => {
        const read = File.prototype.arrayBuffer;
        window.retiredFileReads = [];
        File.prototype.arrayBuffer = function () {
          window.retiredFileReads.push(this.name);
          return read.call(this);
        };
      });
      await retiredInput.evaluate((input, bytes) => {
        input.dispatchEvent(new Event('cancel', { bubbles: true }));
        const transfer = new DataTransfer();
        transfer.items.add(new File([Uint8Array.from(bytes)], 'retired-browser-picker.pdf', { type: 'application/pdf' }));
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, [...pdfBytes]);
      await turn(page);
      const unexpectedChoosers = [];
      const capture = chooser => unexpectedChoosers.push(chooser);
      page.on('filechooser', capture);
      await page.locator('#' + prefix + suffix).evaluate(node => node.click());
      await turn(page);
      page.off('filechooser', capture);
      await currentInput.dispatchEvent('cancel');
      const retryPick = page.waitForEvent('filechooser');
      await page.locator('#' + prefix + suffix).evaluate(node => node.click());
      await (await retryPick).element().dispatchEvent('cancel');
      report.push({ tool, type: 'browser-late-picker-change', unexpectedChooserCount: unexpectedChoosers.length,
        ...(await page.evaluate(prefix => ({
        attached: document.getElementById(prefix + 'Overlay').textContent.includes('retired-browser-picker.pdf'),
        read: window.retiredFileReads.includes('retired-browser-picker.pdf')
      }), prefix)) });
    } catch (error) { report.push({ tool, type: 'browser-late-picker-change', error: error.message }); }
    await page.context().close();
  }

  for (const [tool, prefix] of [['pdf-to-scan', 'pdfScan'], ['pdf-to-ppt', 'pdfPpt']]) {
    const page = await setup(false);
    try {
      await openTool(page, tool, prefix);
      await page.evaluate(() => {
        const read = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = function () {
          const key = this.name === 'slow.pdf' ? 'releasePdfRead' : this.name === 'retry.pdf' ? 'releaseRetryPdfRead' : null;
          if (!key) return read.call(this);
          return new Promise(resolve => { window[key] = () => resolve(read.call(this)); });
        };
      });
      await page.locator('#' + prefix + 'FileInput').setInputFiles({ name: 'slow.pdf', mimeType: 'application/pdf', buffer: pdfBytes });
      await page.waitForFunction(() => !!window.releasePdfRead);
      await page.locator('#' + prefix + 'Cancel').evaluate(node => node.click());
      await turn(page);
      const disabledUntilOldRead = await page.locator('#' + prefix + 'Pick').isDisabled();
      await page.locator('#' + prefix + 'FileInput').setInputFiles({ name: 'retry.pdf', mimeType: 'application/pdf', buffer: pdfBytes });
      await page.waitForFunction(() => !!window.releaseRetryPdfRead);
      await page.evaluate(() => window.releasePdfRead());
      await turn(page);
      const retryStillBusy = await page.locator('#' + prefix + 'Pick').isDisabled();
      await page.evaluate(() => window.releaseRetryPdfRead());
      await page.locator('#' + prefix + 'Export').waitFor();
      await page.waitForFunction(prefix => !document.getElementById(prefix + 'Export').disabled, prefix);
      report.push({ tool, type: 'browser-cancel-holding-file-read', disabledUntilOldRead, retryStillBusy });
    } catch (error) { report.push({ tool, error: error.message }); }
    await page.context().close();
  }
} finally {
  await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}








assert.equal(report.length, 23);
const failures = report.filter(result => {
  if (result.error) return true;
  switch (result.type) {
    case 'simulated-native-dialog':
      return result.outstandingOpensFromTwoClicks !== 1 || result.oldResultAfterReopen.fileInUi
        || result.oldResultAfterReopen.fileCommands.length > 0 || !result.currentPickStillPending;
    case 'browser-late-picker-change':
      return result.attached || result.read || result.unexpectedChooserCount > 0;
    case 'browser-stale-load-preview-cleanup':
      return result.tilesBeforeOldRead !== 4 || result.tilesAfterOldRead !== 4;
    case 'simulated-native-delayed-atomic-publish':
      return result.closedWhileCommitting || !result.cancelDisabled || !result.successVisible;
    case 'browser-cancel-holding-file-read':
      return result.disabledUntilOldRead || !result.retryStillBusy;
    default:
      return true;
  }
});
assert.deepEqual(failures, [], 'PDF concurrency report at ' + path.join(out, 'report.json'));
console.log('PDF concurrency browser checks passed. Report at ' + path.join(out, 'report.json'));
