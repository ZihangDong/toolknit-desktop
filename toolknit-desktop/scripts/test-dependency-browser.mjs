import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { preview } from 'vite';
import { APP_VERSION } from '../src/app/release-series.js';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
  ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
await mkdir('tmp/test-runs', { recursive: true });
const out = await mkdtemp(path.resolve('tmp/test-runs/components-'));
const server = await preview({ configFile: false, logLevel: 'error', build: { outDir: process.env.TOOLKNIT_TEST_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 0, open: false } });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const url = server.resolvedUrls.local[0], errors = [];
const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
page.setDefaultTimeout(6000);
page.on('pageerror', error => errors.push(error.message));
await page.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin
  ? route.continue() : route.fulfill({ body: '[]', contentType: 'application/json' }));
await page.addInitScript(version => {
  localStorage.setItem('toolknit-lang', 'zh');
  localStorage.setItem('toolknit_release_notice_acknowledged_version', version);
  const callbacks = new Map(), listeners = new Map();
  const test = window.components = { calls: [], pending: {}, ready: {}, cancelled: [] };
  const status = key => ({ installed: !!test.ready[key], source: test.ready[key] ? 'managed' : null });
  const commands = { download_ffmpeg_runtime: 'ffmpeg', download_transcription_model: 'model',
    download_libreoffice_runtime: 'libreoffice', download_matting_model: 'matting' };
  test.emit = (name, payload) => {
    for (const [id, item] of listeners) if (item.event === name) callbacks.get(item.handler)?.({ event: name, id, payload });
  };
  let id = 0;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (_, key) => listeners.delete(key) };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback: fn => { callbacks.set(++id, fn); return id; }, unregisterCallback: key => callbacks.delete(key),
    invoke: async (command, args = {}) => {
      test.calls.push(command);
      if (command === 'plugin:event|listen') { listeners.set(++id, args); return id; }
      if (command === 'plugin:app|version') return version;
      if (command === 'get_install_lang') return 'zh';
      if (command === 'plugin:dialog|open') return test.selection;
      if (command === 'get_file_size') return 4096;
      if (command === 'convert_excel_to_pdf') return { outputs: [{ output_path: 'C:/TestOutput/book.pdf', pageCount: 1 }] };
      if (command === 'convert_word_to_pdf') {
        test.encrypted = Boolean(args.encryption?.password);
        return { files: [{ inputPath: args.inputPaths[0], outputPath: 'C:/TestOutput/file.pdf', status: 'success' }] };
      }
      if (command === 'transcribe_meeting_media') return { raw_txt_path: 'C:/TestOutput/audio.txt' };
      if (command === 'read_binary_file') return [97, 98, 99];
      if (command === 'plugin:window|current_monitor') return { scaleFactor: 1, size: { width: 1920, height: 1080 }, workArea: { position: { x: 0, y: 0 }, size: { width: 1920, height: 1040 } } };
      if (/get_(?:output_root|default_output_root|documents_dir|download_dir)/.test(command)) return 'C:/TestOutput';
      if (command === 'get_autostart' || command === 'get_f12_devtools') return { supported: true, enabled: false };
      if (command === 'shortcut_scopes') return {};
      if (command === 'get_screen_picker_shortcut') return { value: null };
      if (command === 'launcher_settings' || command === 'screen_recording_hotkey') return { shortcut: null };
      if (command === 'clipboard_history') return { enabled: false, total: 0, items: [] };
      if (command === 'quick_screenshot') return { history: false, shortcut: 'Alt+Q' };
      if (command === 'local_translation' || command === 'local_ocr') {
        if (args.request.action === 'install') return new Promise((resolve, reject) => {
          test.pending[command] = () => { delete test.pending[command]; reject('cancelled'); };
        });
        if (args.request.action === 'cancel-install') return test.pending[command]();
        return { ready: false, installing: false, progress: {} };
      }
      if (command === 'check_ffmpeg') {
        if (test.hold) return new Promise(resolve => { test.release = () => { test.hold = false; resolve(false); }; });
        return !!test.ready.ffmpeg;
      }
      if (command === 'get_ffmpeg_runtime_status') return status('ffmpeg');
      if (command === 'get_libreoffice_runtime_status') return status('libreoffice');
      if (command === 'is_libreoffice_runtime_available') return !!test.ready.libreoffice;
      if (command === 'check_transcription_engine') return true;
      if (command === 'list_transcription_models') return [{ id: 'small', display_name: 'Whisper Small', ...status('model'), current: !!test.current }];
      if (command === 'set_current_transcription_model') { test.current = true; return; }
      if (command === 'list_matting_models') return [{ id: 'modnet', display_name: 'MODNet', ...status('matting'), bytes: 24000000 }];
      if (command === 'cancel_dependency_downloads' || command === 'cancel_matting_model_download') {
        const key = command === 'cancel_matting_model_download' ? 'matting' : args.component;
        test.cancelled.push(key);
        if (test.deferStop) test.finishStop = () => {
          test.deferStop = false; test.pending[key]?.('dependency-download:cancelled');
        };
        else test.pending[key]?.('dependency-download:cancelled');
        return;
      }
      const key = commands[command];
      if (key) return new Promise((resolve, reject) => {
        test.pending[key] = error => {
          delete test.pending[key];
          if (error) reject(error);
          else { test.ready[key] = true; resolve(status(key)); }
        };
      });
      if (command.startsWith('list_')) return [];
      if (/^(?:check_|is_|plugin:window\|is_)/.test(command)) return false;
      return null;
    }
  };
}, APP_VERSION);
const settle = () => page.waitForFunction(() => {
  const el = document.querySelector('[data-tk-page-transition-veil]');
  return !el || getComputedStyle(el).visibility === 'hidden';
});
const home = async () => { await page.goto(url); await page.waitForSelector('#homeToolGrid .tool-result-card'); await settle(); };
const click = id => page.locator('#' + id).click();
const gate = async tool => {
  await page.locator('[data-tool="' + tool + '"]').first().evaluate(el => el.click());
  await page.waitForSelector('#dependencyGateOverlay.visible');
  await settle();
  assert(await page.evaluate(() => dependencyGateOverlay.contains(document.activeElement)), tool + ' owns keyboard focus');
};
const hidden = () => page.waitForFunction(() => !document.querySelector('#dependencyGateOverlay.visible'));
const pending = key => page.waitForFunction(key => !!components.pending[key], key);
const finish = (key, error) => page.evaluate(([key, error]) => components.pending[key](error), [key, error]);
try {
  await home();
  // Open Settings before any tool can load the PDF workbench's legacy styles.
  await click('homeV2Settings'); await settle();
  await page.waitForFunction(() => document.activeElement.id === 'settingsBack');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'usagePolicyLink', 'reverse Tab stays inside Settings');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'settingsBack', 'Tab wraps to the first Settings control');
  for (const [trigger, manager] of [
    ['localOcrManage', 'localOcr'],
    ['localTranslationManage', 'localTranslation'],
    ['manageOfflineModels', 'transcriptionModel'],
    ['manageFfmpegRuntime', 'ffmpegRuntime'],
    ['manageLibreOfficeRuntime', 'libreOfficeRuntime']
  ]) {
    await click(trigger);
    const overlay = page.locator('#' + manager + 'Overlay.visible');
    // An inert Settings page can pass clicks through even when it visually covers the dialog.
    const layers = await overlay.evaluate(el => ({
      dialog: Number(getComputedStyle(el).zIndex),
      settings: Number(getComputedStyle(document.getElementById('settingsOverlay')).zIndex)
    }));
    assert(layers.dialog > layers.settings, manager + ' must appear above Settings');
    await click(manager + 'Close');
    await overlay.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement.id), trigger, manager + ' restores focus');
  }
  await click('settingsBack'); await settle();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'homeV2Settings', 'closing Settings restores its opener');
  for (const id of ['audio-extract', 'convert', 'audio-clip', 'video-convert', 'video-frame', 'video-gif', 'teleprompter', 'ppt-to-image']) {
    await gate(id);
    await page.keyboard.press('Escape'); await hidden();
  }
  await gate('convert');
  await page.evaluate(() => {
    const mask = document.createElement('div'); mask.id = 'busyMask';
    mask.style.cssText = 'position:fixed;inset:0;z-index:43000'; document.body.append(mask);
    components.hold = true;
  });
  await click('dependencyGateInstall');
  await page.waitForFunction(() => components.release);
  await click('dependencyGateCancel'); await hidden();
  await page.evaluate(() => busyMask.remove());
  await gate('bg-removal');
  await page.evaluate(() => { components.release(); components.deferStop = true; });
  await click('dependencyGateInstall'); await pending('matting');
  await click('dependencyGateCancel'); await hidden();
  assert.deepEqual(await page.evaluate(() => components.cancelled), ['matting']);
  assert(!await page.evaluate(() => components.calls.includes('download_ffmpeg_runtime')), 'cancelled checks cannot start a transfer');
  await gate('bg-removal');
  assert(await page.locator('#dependencyGateInstall').isEnabled(), 'a cancelled download cannot own the next confirmation');
  await click('dependencyGateInstall');
  await page.evaluate(() => components.finishStop());
  await page.waitForFunction(() => components.calls.filter(c => c === 'download_matting_model').length === 2);
  await finish('matting'); await page.waitForSelector('#bgRemovalOverlay.visible');
  await home();
  await page.setViewportSize({ width: 720, height: 480 });
  await gate('transcription'); await click('dependencyGateInstall'); await pending('ffmpeg');
  assert.match(await page.locator('#dependencyGateList').innerText(), /FFmpeg · 14 MB/);
  assert.equal(await page.locator('#dependencyGateProgress').getAttribute('data-indeterminate'), 'true');
  await finish('ffmpeg'); await pending('model');
  await page.evaluate(() => components.emit('transcription-model-download-progress',
    { phase: 'downloading', model_id: 'small', downloaded_bytes: 7150000, total_bytes: 487601967 }));
  assert.match(await page.locator('#dependencyGateProgressText').innerText(), /2\/2.*6.8 MB \/ 465.0 MB/);
  assert.equal(await page.locator('#dependencyGateProgress [role=progressbar]').getAttribute('aria-valuenow'), '1');
  assert.equal(await page.locator('#dependencyGateProgressFill').evaluate(el => el.style.width), '1%');
  await finish('model', 'dependency-download:network');
  await page.waitForSelector('#dependencyGateError:not([hidden])');
  assert.equal(await page.locator('#dependencyGateInstall').innerText(), '重试');
  assert(await page.evaluate(() => dependencyGateInstall === document.activeElement && dependencyGateInstall.getBoundingClientRect().bottom <= innerHeight));
  await page.keyboard.press('Enter'); await pending('model'); await finish('model'); await hidden();
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.waitForSelector('#transcriptionOverlay.visible');
  assert.equal(await page.evaluate(() => components.calls.filter(c => c === 'download_ffmpeg_runtime').length), 1);
  await home(); await gate('ppt-to-pdf'); await click('dependencyGateInstall'); await pending('libreoffice');
  await page.evaluate(() => components.emit('libreoffice-runtime-download-progress',
    { phase: 'installing', extraction: { elapsed_seconds: 95, extracted_files: 32, extracted_bytes: 1048576 } }));
  assert.match(await page.locator('#dependencyGateProgressText').innerText(), /32.*1.0 MB.*1:35/);
  await finish('libreoffice'); await page.waitForSelector('#pptToPdfOverlay.visible');
  for (const [tool, overlay, selection, pick, start, command] of [
    ['word-to-pdf', 'wordToPdfOverlay', ['C:/Input/file.docx'], '#wordPdfPick', '#wordPdfConvert', 'convert_word_to_pdf'],
    ['excel-to-pdf', 'excelToPdfOverlay', ['C:/Input/book.xlsx'], '[data-excel-action="upload"]', '[data-excel-action="convert"]', 'convert_excel_to_pdf'],
    ['meeting-notes', 'meetingOverlay', 'C:/Input/audio.wav', '#meetingPick', '#meetingTranscribe', 'transcribe_meeting_media']
  ]) {
    await home();
    await page.evaluate(value => { components.selection = value; components.ready.model = true; components.current = true; }, selection);
    await page.locator('[data-tool="' + tool + '"]').first().evaluate(el => el.click());
    await page.waitForSelector('#' + overlay + '.visible'); await settle();
    await page.locator(pick).first().click();
    if (tool === 'word-to-pdf') {
      await page.locator('#wordPdfEncryptionEnabled').check();
      for (const id of ['Password', 'Confirm']) await page.locator('#wordPdfEncryption' + id).fill('example-only-2026');
    }
    const key = tool === 'meeting-notes' ? 'ffmpeg' : 'libreoffice';
    await page.locator(start).first().click();
    await page.waitForSelector('#dependencyGateOverlay.visible');
    await page.keyboard.press('Escape'); await hidden();
    assert(!await page.evaluate(command => components.calls.includes(command), command), 'dismissal does not start a job');
    await page.locator(start).first().click();
    await page.waitForSelector('#dependencyGateOverlay.visible'); await click('dependencyGateInstall');
    await pending(key); await finish(key); await hidden();
    await page.waitForFunction(command => components.calls.includes(command), command);
    if (tool === 'word-to-pdf') assert(await page.evaluate(() => components.encrypted), 'installation preserves encryption settings');
    assert.equal(await page.evaluate(command => components.calls.filter(c => c === command).length, command), 1);
  }
  await home(); await click('homeV2Settings'); await settle();
  await page.evaluate(() => { components.ready.libreoffice = true; });
  await click('manageLibreOfficeRuntime'); await page.waitForSelector('#libreOfficeRuntimeList button');
  await page.keyboard.press('Escape');
  await click('manageFfmpegRuntime'); await page.locator('#ffmpegRuntimeList button').click(); await pending('ffmpeg');
  await page.keyboard.press('Escape');
  await click('manageOfflineModels'); await page.locator('#transcriptionModelList button').first().click(); await pending('model');
  await page.locator('#transcriptionModelList button').first().click();
  await page.waitForFunction(() => !components.pending.model); await click('transcriptionModelClose');
  assert(await page.evaluate(() => !!components.pending.ffmpeg));
  await click('manageFfmpegRuntime');
  const cancelButton = page.locator('#ffmpegRuntimeList .transcription-model-current + button');
  await cancelButton.click({ trial: true });
  const rect = await cancelButton.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2); await page.mouse.down();
  await page.evaluate(() => components.emit('ffmpeg-runtime-download-progress',
    { phase: 'downloading', downloaded_bytes: 830001, total_bytes: 14642939 }));
  await page.mouse.up();
  await page.waitForFunction(() => !components.pending.ffmpeg); await click('ffmpegRuntimeClose');
  assert.deepEqual(await page.evaluate(() => components.cancelled), ['model', 'ffmpeg']);
  await click('manageMattingModelsBtn'); await page.locator('#mattingModelList button').first().click(); await pending('matting');
  await page.locator('#mattingModelList .transcription-model-current + button').click();
  await page.waitForFunction(() => !components.pending.matting); await click('mattingModelClose');
  for (const prefix of ['localTranslation', 'localOcr']) {
    await click(prefix + 'Manage'); await click(prefix + 'Install');
    await click(prefix + 'Cancel'); await page.waitForFunction(prefix => !document.getElementById(prefix + 'Install').disabled, prefix);
    await page.evaluate(prefix => components.emit(prefix === 'localOcr' ? 'local-ocr-progress' : 'local-translation-progress',
      { phase: 'download', received: 5, total: 10 }), prefix);
    assert(await page.locator('#' + prefix + 'Install').isEnabled());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#' + prefix + 'Overlay').getAttribute('aria-hidden'), 'true');
  }
  await page.evaluate(() => components.emit('ffmpeg-runtime-download-progress',
    { phase: 'downloading', downloaded_bytes: 20, total_bytes: 100 }));
  await click('manageFfmpegRuntime');
  assert.equal(await page.locator('#ffmpegRuntimeList .transcription-model-progress').count(), 0);
  await page.locator('#ffmpegRuntimeList .settings-btn').click();
  await pending('ffmpeg'); await finish('ffmpeg', 'dependency-download:storage');
  await page.waitForSelector('#ffmpegRuntimeList .dependency-download-error');
  await click('ffmpegRuntimeClose'); await click('manageFfmpegRuntime');
  assert.match(await page.locator('#ffmpegRuntimeList .dependency-download-error').innerText(), /空间/);
  assert.equal(await page.locator('#ffmpegRuntimeList button').innerText(), '重试');
  await page.locator('#ffmpegRuntimeList button').click(); await pending('ffmpeg');
  await page.evaluate(() => components.emit('ffmpeg-runtime-download-progress',
    { phase: 'downloading', downloaded_bytes: 42, total_bytes: 100 }));
  await click('ffmpegRuntimeClose'); await click('settingsBack'); await settle();
  await gate('convert');
  await page.waitForFunction(() => dependencyGateProgressFill.style.width === '42%');
  await finish('ffmpeg'); await hidden();
  await page.waitForSelector('#audioConvertFeatureOverlay.visible');
  assert.equal(await page.evaluate(() => components.calls.filter(c => c === 'download_ffmpeg_runtime').length), 3,
    'the active settings transfer is shared with the converter after a retry');
  assert.deepEqual(errors, []);
  console.log('Component dialogs passed: first use, layering, delayed checks, retry, continuation, scoped cancellation, manager reopen and stale progress.');
} catch (error) {
  await page.screenshot({ path: path.join(out, 'failure.png') });
  console.error(out, errors, await page.evaluate(() => ({ focus: document.activeElement.id,
    dialogs: [...document.querySelectorAll('[id$="Overlay"].visible')].map(el => el.id), calls: window.components?.calls.slice(-10) })));
  throw error;
} finally { await browser.close(); await server.close(); }
