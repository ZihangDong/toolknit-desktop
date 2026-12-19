import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { preview, createServer } from 'vite';
import { checkUpdateDialogTheme } from './lib/update-dialog-theme-browser.mjs';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const runRoot = path.resolve('tmp/test-runs');
await mkdir(runRoot, { recursive: true });
const output = process.env.TOOLKNIT_TEST_OUTPUT || await mkdtemp(path.join(runRoot, 'update-dialog-browser-'));
await mkdir(output, { recursive: true });
const server = await preview({
  configFile: false,
  build: { outDir: process.env.TOOLKNIT_TEST_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 0, open: false }
});
let browser;
const report = { passed: false, errors: [] };
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.TOOLKNIT_TEST_BROWSER });
  console.log(`Browser artifacts: ${output}`);
  console.log(await checkUpdateDialogTheme(browser, server.resolvedUrls.local[0], output));
  const dev = await createServer({ configFile: false, cacheDir: path.join(output, 'vite-cache'),
    optimizeDeps: { entries: [] },
    server: { host: '127.0.0.1', port: 0, hmr: false,
      watch: { ignored: ['**/tmp/**', '**/src-tauri/**', '**/cli/vendor/**', '**/cli/resources/**'] } } });
  try {
    await dev.listen();
    const page = await browser.newPage();
    page.on('pageerror', error => console.error('Update harness page error:', error.message));
    page.on('requestfailed', request => console.error('Update harness request failed:', request.url(), request.failure()?.errorText));
    // Serve JSON imports as JavaScript modules so the browser can load them
    // without import attributes in this harness.
    await page.route(/\/src\/locales\/(en|zh)\.json\?import$/, async route => {
      const filename = path.posix.basename(new URL(route.request().url()).pathname);
      const body = await readFile(new URL(`../src/locales/${filename}`, import.meta.url));
      await route.fulfill({ contentType: 'application/javascript', body: `export default ${body.toString()};` });
    });
    await page.route('**/__update-dialog-harness.html', route => route.fulfill({ contentType: 'text/html',
      body: '<html data-tk-auxiliary><head><link rel="stylesheet" href="/src/styles/index.css"></head><body><button id="origin">Origin</button></body></html>' }));
    await page.goto(new URL('/__update-dialog-harness.html', dev.resolvedUrls.local[0]).href);
    let timer;
    const result = await Promise.race([new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Update controller browser test exceeded 30 seconds')), 30_000);
    }), page.evaluate(async () => {
      const { default: markup } = await import('/src/app/templates/update-dialog.html?raw');
      const { initUpdateDialog } = await import('/src/update-dialog.js');
      const { applyTranslations, setLangWithoutFade, t } = await import('/src/i18n.js');
      document.body.insertAdjacentHTML('beforeend', markup);
      applyTranslations();
      const dialog = document.querySelector('#updateDialog');
      const button = dialog.querySelector('[data-update-download]');
      const closeButton = dialog.querySelector('[data-update-close]');
      const origin = document.querySelector('#origin');
      const urls = [];
      let mode = 'false';
      let finish;
      const controller = initUpdateDialog({ openExternalUrl: async url => {
        urls.push(url);
        if (mode === 'throw') throw Error('Unable to launch browser');
        if (mode === 'pending') return new Promise(resolve => { finish = resolve; });
        return mode === 'true';
      } });
      const check = (value, message) => { if (!value) throw Error(message); };
      check(t('updateDialog.title') !== 'updateDialog.title', 'Harness renders translated messages');
      const settle = async () => { await Promise.resolve(); await Promise.resolve(); };
      check(!controller.open({ version: '3.1.0', currentVersion: '3.1.0' }), 'Current version must not lock');
      check(!controller.open({ version: '4.0.0-rc.1', currentVersion: '3.1.0' }), 'Prerelease must not lock');
      origin.focus();
      check(controller.open({ version: '4.0.0', currentVersion: '3.1.0' }), 'Valid update opens');
      button.click(); await settle();
      check(dialog.querySelector('[data-error="true"]') && !button.disabled && dialog.open, 'False opener visibly fails and allows retry');
      mode = 'throw'; button.click(); await settle();
      check(dialog.querySelector('[data-error="true"]') && !button.disabled && dialog.open, 'Thrown opener visibly fails and allows retry');
      mode = 'true'; button.click(); await settle();
      check(dialog.querySelector('.update-dialog-status').textContent === t('updateDialog.opened') && dialog.open, 'Successful retry keeps the prompt visible');
      await setLangWithoutFade('en');
      check(dialog.querySelector('h2').textContent === t('updateDialog.title'), 'Open modal title follows language');
      check(dialog.querySelector('.update-dialog-status').textContent === t('updateDialog.opened'), 'Open modal status follows language');
      check(closeButton.getAttribute('aria-label') === t('common.close'), 'Close label follows language');
      closeButton.click();
      check(!dialog.open && !document.body.classList.contains('update-dialog-open') && dialog.inert, 'Close releases the modal and page lock');
      check(document.activeElement === origin, 'Close restores focus for continued use');
      check(controller.open({ version: '4.0.0', currentVersion: '3.1.0' }), 'Manual check can reopen a dismissed update');
      check(!controller.open({ version: '3.9.0', currentVersion: '3.1.0' }), 'Older result cannot downgrade modal');
      mode = 'pending'; button.click(); button.click();
      check(urls.length === 4 && button.disabled, 'Repeated clicks share opening');
      closeButton.click();
      check(!dialog.open && document.activeElement === origin, 'Close remains usable while the download page is opening');
      finish(true); await settle();
      check(!dialog.open && document.activeElement === origin, 'Late download response cannot reopen or steal focus');
      controller.open({ version: '4.0.0', currentVersion: '3.1.0' });
      mode = 'pending'; button.click();
      controller.dispose(); controller.dispose();
      finish(true); await settle();
      check(!dialog.open && !document.body.classList.contains('update-dialog-open'), 'Dispose removes modal lock');
      check(document.activeElement === origin, 'Dispose restores focus');
      const prior = dialog.querySelector('.update-dialog-status').textContent;
      await setLangWithoutFade('zh');
      check(dialog.querySelector('.update-dialog-status').textContent === prior, 'Disposed callback cannot render');
      check(!controller.open({ version: '5.0.0', currentVersion: '3.1.0' }), 'Disposed controller cannot reopen');
      button.click(); await settle();
      check(urls.length === 5, 'Dispose removes download listener');
      return urls;
    })]).finally(() => clearTimeout(timer));
    assert.deepEqual(result, Array(5).fill('https://toolknit.com/exe.html'));
    console.log('Update controller passed: close/reopen, pending download dismissal, opener false/error/retry, repeated click, live language, stale version, late response, disposal and focus recovery.');
    await page.evaluate(async () => {
      const { initUpdateDialog } = await import('/src/update-dialog.js');
      const { createNativeUpdateClient } = await import('/src/app/update-runtime.js');
      const { t } = await import('/src/i18n.js');
      const { createIcons, icons } = await import('/src/shared/icons.js');
      const dialog = document.querySelector('#updateDialog');
      const check = (condition, message) => { if (!condition) throw Error(message); };
      const calls = [];
      let activeWork = true;
      let preserveWork = true;
      let workStartsDuringHandoff = false;
      let saveRequests = 0;
      let completeDownload;
      let progress;
      let attempts = 0;
      const windowRef = new EventTarget();
      windowRef.addEventListener('toolknit:uninstall-local-work', event => { if (activeWork) event.detail.push({ label: 'Meeting' }); });
      windowRef.addEventListener('toolknit:tray-quit', event => {
        saveRequests += 1;
        event.detail.ready = Promise.resolve(preserveWork);
      });
      const recheckWork = () => {
        const detail = { blocked: false };
        windowRef.dispatchEvent(new CustomEvent('toolknit:update-quit-check', { detail }));
        return detail.blocked;
      };
      const client = createNativeUpdateClient({ isTauri: true, windowRef, center: { list: () => [], flush: () => calls.push('flush') },
        tauriCorePromise: Promise.resolve({
          Channel: class { constructor(listener) { this.send = listener; } },
          async invoke(command, args) {
            calls.push([command, args.version]);
            if (command === 'app_update_check') return Promise.resolve({ available: args.version === '5.0.0' });
            if (command === 'app_update_download') {
              if (++attempts === 1) return Promise.reject('update:integrity');
              progress = args.progress;
              return new Promise(resolve => { completeDownload = resolve; });
            }
            if (command === 'app_update_apply') {
              if (recheckWork()) throw 'update:active-tasks';
              const detail = { ready: true };
              windowRef.dispatchEvent(new CustomEvent('toolknit:tray-quit', { detail }));
              if (!await detail.ready) throw 'update:save-work';
              activeWork = workStartsDuringHandoff;
              if (recheckWork()) throw 'update:active-tasks';
              calls.push('handoff');
            }
          }
        })
      });
      const controller = initUpdateDialog({ nativeUpdater: client,
        openExternalUrl: async url => { calls.push(url); return true; }, refreshIcons: () => createIcons({ icons }) });
      const button = dialog.querySelector('[data-update-download]');
      const closeButton = dialog.querySelector('[data-update-close]');
      const website = dialog.querySelector('[data-update-website]');
      const meter = dialog.querySelector('[data-update-meter]');
      const status = dialog.querySelector('.update-dialog-status');
      const settle = () => new Promise(resolve => setTimeout(resolve, 0));
      const matches = key => status.textContent === t(`updateDialog.${key}`);

      controller.open({ version: '4.0.0', currentVersion: '3.5.0' });
      await settle();
      check(website.hidden && button.textContent === t('updateDialog.download'), 'Unsupported installer keeps website-only fallback');
      button.click();
      await settle();
      check(calls.includes('https://toolknit.com/exe.html'), 'Website-only action keeps the original official URL');
      closeButton.click();
      controller.open({ version: '5.0.0', currentVersion: '3.5.0' });
      await settle();
      check(!website.hidden && button.textContent === t('updateDialog.updateNow'), 'Eligible desktop installer enables an independent update action');
      button.click();
      await settle();
      check(matches('integrityFailed') && !button.disabled && !completeDownload, 'Integrity failure exposes a retry and never installs');
      button.click(); button.click();
      await settle();
      check(attempts === 2 && button.disabled && meter.position === -1, 'Repeated click starts only one download and begins with indeterminate progress');
      progress.send({ downloadedBytes: 24 * 1024 * 1024, totalBytes: 48 * 1024 * 1024 });
      check(meter.value === 50 && matches('downloading'), 'Download renders streaming byte progress');
      window.updateDialogAcceptance = { controller, progress, completeDownload, calls, check, matches, button, closeButton, settle,
        endWork: () => { activeWork = false; preserveWork = false; },
        permitSave: () => { preserveWork = true; },
        setHandoffWork: starts => { activeWork = false; workStartsDuringHandoff = starts; },
        saveCount: () => saveRequests
      };
    });
    for (const [width, height] of [[1400, 887], [390, 740]]) {
      await page.setViewportSize({ width, height });
      const dialog = page.locator('#updateDialog');
      assert.ok(await dialog.locator('[data-update-meter]').isVisible());
      assert.ok(await dialog.locator('[data-update-website]').isVisible());
      assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, 'Progress state has no horizontal overflow');
      await dialog.screenshot({ path: path.join(output, `native-download-${width}x${height}.png`) });
    }
    await page.evaluate(async () => {
      const { progress, completeDownload, calls, check, matches, button, closeButton, settle, endWork, permitSave,
        setHandoffWork, saveCount } = window.updateDialogAcceptance;
      progress.send({ downloadedBytes: 48 * 1024 * 1024, totalBytes: 48 * 1024 * 1024 });
      check(matches('verifying'), 'Complete transfer waits for verification before invoking the installer');
      completeDownload();
      await settle();
      const installs = () => calls.filter(call => call[0] === 'app_update_apply');
      check(matches('activeTasks') && installs().length === 0, 'An active local task blocks applying the staged update');
      endWork();
      button.click();
      await settle();
      check(matches('saveWorkFailed') && installs().length === 1 && !calls.includes('handoff'), 'A failed native persistence hook blocks installation');
      permitSave();
      setHandoffWork(true);
      button.click();
      await settle();
      check(matches('activeTasks') && installs().length === 2 && !calls.includes('handoff'), 'Work started during persistence blocks installation');
      setHandoffWork(false);
      button.click();
      await settle();
      check(matches('applying') && button.disabled && closeButton.disabled, 'A verified package is handed off without an intermediate confirmation');
      check(installs().length === 3 && installs().every(call => call[1] === '5.0.0') && calls.at(-1) === 'handoff', 'One successful apply hands off the selected version');
      check(saveCount() === 3, 'Each native apply triggers exactly one persistence request');
      check(calls.at(-3) === 'flush' && calls.filter(call => call[0] === 'app_update_download').length === 2, 'Retry after active work flushes the task center and reuses the download');
    });
    await page.evaluate(async () => {
      const { controller: previousController } = window.updateDialogAcceptance;
      previousController.dispose();
      const { initUpdateDialog } = await import('/src/update-dialog.js');
      const dialog = document.querySelector('#updateDialog');
      let downloads = 0;
      let applies = 0;
      const controller = initUpdateDialog({
        nativeUpdater: {
          check: async () => true,
          download: async (_version, onProgress) => {
            downloads++;
            onProgress({ downloadedBytes: 32, totalBytes: 32 });
          },
          apply: async () => { applies++; }
        }
      });
      const ready = await controller.downloadInBackground({ version: '6.0.0', currentVersion: '5.0.0' });
      if (!ready || downloads !== 1 || applies !== 0 || dialog.open) {
        throw Error('Silent update must stage a verified download without opening a dialog or applying it');
      }
      controller.dispose();

      const started = Promise.withResolvers(), pending = Promise.withResolvers();
      const next = initUpdateDialog({ nativeUpdater: {
        check: async () => true,
        download: (_version, progress) => { started.resolve(progress); return pending.promise; }
      } });
      const background = next.downloadInBackground({ version: '6.0.0', currentVersion: '5.0.0' });
      const progress = await started.promise;
      next.open({ version: '6.1.0', currentVersion: '5.0.0' });
      await new Promise(resolve => setTimeout(resolve, 0));
      progress({ downloadedBytes: 32, totalBytes: 32 });
      pending.resolve();
      if (await background || !dialog.open || dialog.querySelector('[data-update-latest]').textContent !== 'v6.1.0'
        || !dialog.querySelector('[data-update-progress]').hidden || dialog.querySelector('[data-update-download]').disabled) {
        throw Error('A stale silent download replaced the newer manual update');
      }
      next.dispose();
    });
    console.log('Native update UI passed with a mocked IPC bridge: eligibility, independent official link, background staging, download progress, integrity retry, persistence guard and automatic installer handoff.');
    await page.close();
    report.passed = true;
  } finally { await dev.close(); }
} catch (error) {
  report.errors.push(error.stack || String(error));
  for (const context of browser?.contexts() || []) for (const page of context.pages()) await page.screenshot({path:path.join(output, 'failure.png')}).catch(()=>{});
  throw error;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
