import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
  ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const output = path.resolve('tmp/test-runs', `recording-setup-${Date.now()}`);
await mkdir(output, { recursive: true });
const server = await createServer({ configFile: false, logLevel: 'error', cacheDir: path.join(output, 'vite-cache'),
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch({ headless: true,
  ...(process.env.TOOLKNIT_TEST_BROWSER ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER } : {}) });
const results = [];
const errors = [];
const styles = [...(await readFile('index.html', 'utf8')).matchAll(/<link\s+rel="stylesheet"\s+href="([^"]+)"[^>]*>/g)]
  .map(([, href]) => `<link rel="stylesheet" href="${href.replace(/^\.\//, '/')}">`).join('');

async function fixture(lang, savedLayout, outputPrefs, deviceScaleFactor = 1) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 900 }, deviceScaleFactor });
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
  const locale = JSON.parse(await readFile(path.join('src/locales', `${lang}.json`), 'utf8'));
  await page.route('**/src/i18n.js*', route => route.fulfill({ contentType: 'text/javascript', body: `
    const fixture = globalThis.__screenRecordingI18nFixture;
    export const t = (...args) => fixture.t(...args);
    export const getLang = () => fixture.lang;
    export const onLangChange = callback => fixture.onLangChange(callback);
    export const applyTranslations = root => fixture.applyTranslations(root);
    export const setLangWithoutFade = () => {};
  ` }));
  await page.route('**/setup-fixture', route => route.fulfill({ contentType: 'text/html',
    body: `<!doctype html><html data-tk-auxiliary><head><meta charset="utf-8">${styles}</head><body></body></html>` }));
  await page.goto(server.resolvedUrls.local[0] + 'setup-fixture');
  await page.evaluate(async ({ lang, locale, savedLayout, outputPrefs }) => {
    if (outputPrefs) localStorage.setItem('toolknit.screenRecording.output.v1', JSON.stringify(outputPrefs));
    if (savedLayout) localStorage.setItem('toolknit.screenRecording.layout.v1', savedLayout);
    localStorage.setItem('toolknit-lang', lang);
    const localeValue = key => key.split('.').reduce((value, part) => value?.[part], locale);
    const t = (key, vars = {}) => Object.entries(vars).reduce((text, [name, value]) =>
      String(text).replaceAll(`{${name}}`, String(value)), localeValue(key) ?? key);
    const applyTranslations = (root = document) => {
      const nodes = selector => root.matches?.(selector) ? [root, ...root.querySelectorAll(selector)] : root.querySelectorAll(selector);
      nodes('[data-i18n]').forEach(element => {
        const text = t(element.dataset.i18n);
        if (element.hasAttribute('placeholder') || element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
          element.placeholder = text;
        } else {
          element.textContent = text;
        }
      });
      nodes('[data-i18n-title]').forEach(element => { element.title = t(element.dataset.i18nTitle); });
      nodes('[data-i18n-aria-label]').forEach(element => element.setAttribute('aria-label', t(element.dataset.i18nAriaLabel)));
      nodes('[data-i18n-placeholder]').forEach(element => { element.placeholder = t(element.dataset.i18nPlaceholder); });
    };
    window.__screenRecordingI18nFixture = { lang, t, applyTranslations, onLangChange: () => () => {} };
    const pending = new Map();
    const holds = new Map();
    const qa = window.qa = { calls: [], dialogs: [], gates: [], toasts: [], available: true,
      status: { phase: 'idle', elapsedMs: 0 },
      sources: [{ id: 'monitor:1', kind: 'monitor', title: 'Current display', width: 1920, height: 1080, refreshHz: 180, frameRates: [24, 30, 60, 120, 180] }],
      devices: [{ id: 'current-mic', name: 'Current microphone' }],
      profiles: { items: [{ id: 'current', name: 'Current profile' }], selected: 'current' },
      recoveries: [{ id: 'current', name: 'current-recovery.mp4' }], interruptions: [], checks: [],
      history: [{ id: 1, path: 'C:/Videos/saved.mp4', savedAtMs: 1796400000000, durationMs: 5000 }] };
    qa.hold = (action, key = action) => holds.set(action, [...(holds.get(action) || []), key]);
    qa.pending = key => pending.has(key);
    qa.release = (key, value, reject = false) => {
      const operation = pending.get(key);
      if (!operation) throw Error(`No pending operation: ${key}`);
      pending.delete(key);
      operation[reject ? 'reject' : 'resolve'](value);
    };
    const response = (action, value) => {
      const key = holds.get(action)?.shift();
      return key ? new Promise((resolve, reject) => pending.set(key, { resolve, reject })) : value;
    };
    window.showToast = (...args) => qa.toasts.push(args);
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback: callback => callback,
      convertFileSrc: path => qa.mediaUrls?.[path] ?? '',
      invoke: async (command, args = {}) => {
        if (command === 'plugin:event|listen' && args.event === 'recording-toolbar-dismiss') {
          qa.dismiss = args.handler;
          return 2;
        }
        if (command === 'plugin:event|listen' && args.event === 'recording-toolbar-start') {
          qa.toolbarStart = args.handler;
          return 1;
        }
        if (command === 'plugin:event|unlisten') return;
        if (command.startsWith('plugin:dialog|')) {
          qa.dialogs.push({ command, args });
          if (command.endsWith('|open')) return 'C:/Videos';
          return response(command.endsWith('|save') ? 'dialogSave' : 'dialogConfirm',
            command.endsWith('|save') ? 'C:/Videos/chosen.mp4' : args.buttons.OkCancelCustom[0]);
        }
        if (command === 'capture_operation_report') return { operationId: args.operationId, appVersion: '3.4.0', platform: 'windows', architecture: 'x86_64', entries: qa.reports?.[args.operationId] ?? [
          { stage: 'encoder-init', timestamp: '2026-12-05T12:34:56Z', outcome: 'failed', errorId: 'TK-REC-002', codes: ['hresult:0xC00D6D60'] }
        ] };
        if (command === 'write_unique_file_binary') {
          qa.exported = JSON.parse(new TextDecoder().decode(new Uint8Array(args)));
          return 'C:/Videos/report.json';
        }
        if (command === 'record_tool_failure') return;
        if (command !== 'screen_recording') throw Error(command);
        const { action, ...fields } = args.request;
        qa.calls.push({ action, ...fields });
        const data = {
          setupToolbar: null, toolbarAvailability: null,
          sourceRates: qa.liveRates?.[fields.source] ?? qa.sources.find(item => item.id === fields.source),
          sources: qa.sources, status: qa.status, audioDevices: qa.devices, audioLevels: [0.25, 0.5],
          profiles: qa.profiles, selectProfile: qa.profiles, saveProfile: qa.profiles,
          recoveries: qa.recoveries, interruptions: qa.interruptions, history: qa.history,
          preflight: { operationId: fields.operationId, checks: qa.checks },
          acknowledgeInterruption: null,
          defaultVideoPath: 'C:/Videos/default.mp4', diskSpace: { low: false },
          previewSource: { jpeg: qa.previewImage || '', width: 1920, height: 1080, ...qa.geometry },
          previewSaved: { path: qa.status.path, markers: [] },
          previewHistory: { id: fields.id, path: qa.history.find(row => row.id === fields.id)?.path, markers: [1000] },
          start: { phase: 'recording', elapsedMs: 0 }, pickRegion: qa.status,
          recover: { path: fields.path ?? 'C:/Videos/recovered.mp4', partial: false },
          retrySave: { phase: 'saved', path: fields.path, elapsedMs: 1000 },
          deleteHistory: { fileDeleted: true }, removeHistory: null
        };
        if (!(action in data)) throw Error(`Unexpected recording action: ${action}`);
        return response(action, data[action]);
      }
    };
    const [{ default: template }, { initScreenRecordingTool }, { prepareToolPageChrome }] = await Promise.all([
      import('/src/features/screen-recording/template.js'), import('/src/features/screen-recording/tool.js'),
      import('/src/shared/tool-page-chrome.js')
    ]);
    document.body.innerHTML = template;
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    const overlay = document.querySelector('#screenRecordingOverlay');
    window.q = key => overlay.querySelector(`[data-rec-${key}]`);
    qa.tool = initScreenRecordingTool({ overlay, isTauri: true, t, getLang: () => lang,
      onLangChange: () => () => {}, refreshIcons: () => prepareToolPageChrome(overlay), displayFilesystemPath: value => value,
      openOutputFolder() {}, ensureFfmpegAvailable: () => response('dependency', qa.available),
      showDependencyGate: gate => qa.gates.push(gate) });
    qa.tool.open();
  }, { lang, locale, savedLayout, outputPrefs });
  await ready(page);
  return page;
}

const ready = page => page.waitForFunction(() => !q('start').disabled && q('profile-list').value === 'current');
const reopen = page => page.evaluate(() => { qa.tool.close(); qa.tool.open(); });
const settled = page => page.waitForFunction(() => !q('choose').disabled);

async function showAll(page) {
  await page.locator('[data-rec-components]').click();
  await page.locator('[data-rec-layout-all]').click();
}

const tab = (page, key) => page.locator('[data-rec-tab="' + key + '"]').click();
async function compactToolbar(lang) {
  const page = await browser.newPage({ viewport: { width: 744, height: 52 }, deviceScaleFactor: lang === 'zh' ? 1 : 1.75 });
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(lang => {
    localStorage.setItem('toolknit-lang', lang);
    const status = window.toolbar = { lang, phase: 'recording', annotation: 'off', elapsedMs: 3661000,
      cameraConfigured: true, cameraVisible: true, microphone: { enabled: true }, systemSound: { enabled: true } };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'screen-recording-toolbar' } },
      invoke: async (command, args) => {
        if (command !== 'screen_recording_toolbar') return;
        if (args.action.compact) status.compact = args.action.compact.value;
        return { ...status };
      }
    };
  }, lang);
  try {
    await page.goto(server.resolvedUrls.local[0] + 'recording-toolbar.html');
    const size = page.locator('#recordingToolbarSize');
    const visible = () => page.locator('button:visible').evaluateAll(nodes => nodes.map(b => b.id));
    await size.click();
    await page.waitForSelector('body.is-mini');
    await page.setViewportSize({ width: 138, height: 38 });
    assert.deepEqual(await visible(), ['recordingToolbarSize']);
    assert.equal(await page.locator('time').textContent(), '01:01:01');
    assert.ok(await page.locator('.recording-toolbar-dot').isVisible());
    assert.equal(await size.getAttribute('aria-expanded'), 'false');
    const timer = await page.locator('time').boundingBox();
    assert.ok(timer.x + timer.width < (await size.boundingBox()).x);
    await page.screenshot({ path: path.join(output, lang + '-compact.png') });
    await page.evaluate(() => { toolbar.phase = 'paused'; });
    await page.waitForSelector('body.is-mini[data-phase=paused]');
    await size.click();
    await page.waitForSelector('body:not(.is-mini)');
    await page.setViewportSize({ width: 744, height: 52 });
    assert.ok((await visible()).includes('recordingToolbarStop'));
    assert.ok(await page.locator('#recordingToolbarPhase').evaluate(el => el.clientWidth >= el.scrollWidth));
    assert.equal(await size.getAttribute('aria-expanded'), 'true');
    await page.screenshot({ path: path.join(output, lang + '-expanded.png') });
    await size.click();
    await page.waitForSelector('body.is-mini');
    await page.evaluate(() => { toolbar.lowSpace = true; });
    await page.waitForSelector('body:not(.is-mini).is-low-space');
  } finally {
    await page.close();
  }
}

const cases = [
  ['studio cards, theme and collapsible source masks survive resize', async (page, lang) => {
    await page.evaluate(async lang => {
      const { applyTheme } = await import('/src/app/theme-palette.js');
      applyTheme(document.documentElement, { mode: lang === 'zh' ? 'light' : 'dark', preset: 'custom', customColor: '#905226' });
      window.dispatchEvent(new Event('toolknit-theme-change'));
    }, lang);
    for (const [width, height] of [[1280,720], [1366,768], [1920,1080], [1400,900]]) {
      await page.setViewportSize({ width, height });
      const bounds = await page.evaluate(() => {
        const poster = document.querySelector('.rec-poster');
        return [poster.scrollWidth - poster.clientWidth, poster.scrollHeight - poster.clientHeight,
          q('scroll').scrollWidth - q('scroll').clientWidth, q('start').getBoundingClientRect().bottom - innerHeight];
      });
      assert.ok(bounds.every(n => n <= 1), width + ': ' + bounds);
    }
    await page.waitForFunction(() => getComputedStyle(q('float').nextElementSibling).backgroundColor === getComputedStyle(q('start')).backgroundColor);
    assert.equal(await page.evaluate(() => qa.calls.filter(c => c.action === 'setupToolbar').at(-1).themeColor), '#905226');
    await page.screenshot({ path: path.join(output, lang + '-setup.png') });
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#334756';
      ctx.fillRect(0, 0, 1280, 720);
      ctx.fillStyle = '#deecfa';
      ctx.fillRect(320, 180, 640, 360);
      qa.previewImage = canvas.toDataURL('image/jpeg').split(',')[1];
    });
    const field = name => page.locator('[data-rec-' + name + ']');
    await field('preview-source').click();
    await field('mask-draw').click();
    await field('source-image').scrollIntoViewIfNeeded();
    const rect = await field('source-image').boundingBox();
    const parent = await field('source-stage').boundingBox();
    assert.ok(rect.width >= 640 && Math.abs(rect.x + rect.width/2 - parent.x - parent.width/2) < 1);
    assert.ok((await field('mask-draw').boundingBox()).y >= rect.y + rect.height + 15);
    await page.mouse.move(rect.x + rect.width * .25, rect.y + rect.height * .25);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width * .75, rect.y + rect.height * .75);
    await page.mouse.up();
    await page.screenshot({ path: path.join(output, lang + '-mask.png') });
    assert.equal(await page.locator('.screen-recording-mask').count(), 1, JSON.stringify(rect));
    await field('preview-source').click();
    assert.ok(await field('mask-actions').isHidden());
    await page.setViewportSize({ width: 1024, height: 720 });
    await field('preview-source').click();
    await page.locator('.screen-recording-mask').waitFor();
    const ratio = await page.evaluate(() => document.querySelector('.screen-recording-mask').getBoundingClientRect().width / q('source-image').getBoundingClientRect().width);
    assert.ok(Math.abs(ratio - .5) < .01);
    await field('preview-source').click();
    await page.evaluate(() => qa.geometry = { width: 1080, height: 1920 });
    await field('preview-source').click();
    await field('message').waitFor();
    assert.ok(await field('source-image').isHidden());
    await field('mask-undo').click();
    assert.equal(await page.locator('.screen-recording-mask').count(), 0);
    for (const [width, height] of [[1080,1920], [3440,1440]]) {
      await page.evaluate(([width, height]) => qa.geometry = { width, height }, [width, height]);
      await field('preview-source').click();
      const image = await field('source-image').boundingBox();
      assert.ok(Math.abs(image.width / image.height - width / height) < .002);
      await field('preview-source').click();
    }
    await tab(page, 'advanced');
    await page.screenshot({ path: path.join(output, lang + '-advanced.png') });
  }],
  ['setup dismissal persists without closing the page and is reversible', async page => {
    await page.waitForFunction(() => qa.dismiss);
    await page.evaluate(() => qa.dismiss());
    await page.waitForFunction(() => !q('float').checked);
    await reopen(page);
    await ready(page);
    await page.waitForFunction(() => qa.calls.filter(c => c.action === 'setupToolbar').length >= 4);
    const setup = () => page.evaluate(() => qa.calls.filter(c => c.action === 'setupToolbar').at(-1));
    assert.equal((await setup()).visible, false);
    assert.equal((await setup()).pageOpen, true);
    await page.locator('[data-rec-float]').check();
    await page.waitForFunction(() => qa.calls.filter(c => c.action === 'setupToolbar').at(-1).visible);
    assert.ok(await page.locator('[data-rec-start]').isEnabled());
  }],
  ['background and opt-out saves keep the setup page and never open an editor', async page => {
    for (const autoEdit of [false, undefined]) {
      if (autoEdit === undefined) {
        await tab(page, 'advanced');
        await page.locator('[data-rec-show-main]').uncheck();
      }
      await page.evaluate(() => { qa.status = { phase: 'recording', elapsedMs: 900 }; });
      await page.locator('[data-rec-pause-toggle]').waitFor();
      assert.ok(await page.locator('[data-rec-quality]').isDisabled());
      assert.ok(await page.locator('[data-rec-frame-rate]').isDisabled());
      await page.evaluate(autoEdit => {
        qa.status = { phase: 'saved', path: 'C:/Videos/no-preview.mp4', elapsedMs: 1000, autoEdit };
      }, autoEdit);
      await page.locator('[data-rec-saved-path]').waitFor();
      assert.equal(await page.locator('[data-rec-setup]').isVisible(), true);
      assert.equal(await page.evaluate(() => qa.calls.some(c => c.action === 'previewSaved')), false);
    }
  }],
  ['main window preferences survive restart independently of toolbar visibility', async (page, lang) => {
    await tab(page, 'advanced');
    await page.locator('[data-rec-minimize-main]').uncheck();
    await page.locator('[data-rec-show-main]').uncheck();
    assert.match(await page.locator('[data-rec-main-hint]').textContent(), /系统托盘|system tray/);
    const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem('toolknit.screenRecording.output.v1')));
    const next = await fixture(lang, null, prefs);
    try {
      const checked = key => next.locator('[data-rec-' + key + ']').isChecked();
      assert.equal(await checked('hide-main'), true);
      assert.equal(await checked('minimize-main'), false);
      assert.equal(await checked('show-main'), false);
      assert.equal(await checked('include-toolbar'), true);
    } finally { await next.close(); }
  }],
  ['component defaults, keyboard dismissal and saved layouts survive a fresh session', async (page, lang) => {
    const field = name => page.locator('[data-rec-' + name + ']');
    const toggle = part => page.locator('[data-layout-part="' + part + '"]');
    for (const name of ['source', 'audio', 'quality', 'frame-rate', 'start', 'choose', 'rate-info']) {
      assert.ok(await field(name).isVisible(), name);
    }
    for (const name of ['container','codec','camera','mark','profiles','stop-minutes','size-estimate']) {
      assert.ok(await field(name).isHidden(), name);
    }
    assert.ok(await page.locator('#screenRecordingSystemSoundHint').isHidden());
    await field('components').click();
    assert.equal(await page.locator('[data-layout-part]').count(), 16);
    await toggle('format').check();
    await toggle('history').uncheck();
    await page.keyboard.press('Escape');
    assert.ok(await field('layout-panel').isHidden());
    assert.equal(await page.evaluate(() => document.activeElement === q('components')), true);
    await tab(page, 'advanced');
    assert.ok(await field('container').isVisible());
    assert.ok(await field('history').isHidden());
    await field('compact').click();
    assert.ok(await field('container').isHidden());
    assert.ok(await field('cursor').isHidden());
    await tab(page, 'settings');
    assert.ok(await field('audio').isVisible());
    assert.ok(await field('audio').isVisible());
    const saved = await page.evaluate(() => localStorage.getItem('toolknit.screenRecording.layout.v1'));
    assert.ok(saved);
    const next = await fixture(lang, saved);
    try {
      assert.equal(await next.locator('[data-rec-compact]').getAttribute('aria-pressed'), 'true');
      await next.locator('[data-rec-compact]').click();
      await tab(next, 'advanced');
      assert.ok(await next.locator('[data-rec-container]').isVisible());
      assert.ok(await next.locator('[data-rec-history]').isHidden());
      await next.locator('[data-rec-components]').click();
      await next.locator('[data-rec-layout-reset]').click();
      assert.ok(await next.locator('[data-rec-container]').isHidden());
      await tab(next, 'history');
      assert.ok(await next.locator('[data-rec-history]').isVisible());
    } finally { await next.close(); }
    await field('components').click();
    await field('layout-exit').click();
    assert.ok(await toggle('format').isChecked());
    await page.locator('#screenRecordingTitle').click();
    assert.ok(await field('layout-panel').isHidden());
  }],
  ['hidden settings keep the exact recording request and leave stop available', async page => {
    const field = name => page.locator('[data-rec-' + name + ']');
    await showAll(page);
    assert.ok(await field('audio').isVisible());
    await field('frame-rate').selectOption('120');
    await tab(page, 'advanced');
    await field('countdown').selectOption('0');
    await field('stop-minutes').fill('5');
    await field('split-mb').fill('800');
    await field('cursor').selectOption('ring');
    for (const key of ['hide-main', 'minimize-main', 'show-main']) assert.ok(await field(key).isChecked());
    assert.match(await field('main-hint').textContent(), /先最小化再隐藏|minimizes and then hides/);
    await field('hide-main').uncheck();
    assert.match(await field('main-hint').textContent(), /任务栏|taskbar/);
    await field('minimize-main').uncheck();
    assert.ok(await field('main-hint').isHidden());
    await field('show-main').uncheck();
    assert.equal(await field('include-toolbar').isChecked(), true);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('toolknit.screenRecording.output.v1')).hideMainOnStart), false);
    await field('include-toolbar').uncheck();
    await tab(page, 'settings');
    await field('microphone').check();
    await tab(page, 'advanced');
    await field('camera').check();
    await field('preflight').click();
    await settled(page);
    await field('components').click();
    await page.evaluate(() => document.querySelectorAll('[data-layout-part]:checked').forEach(el => el.click()));
    await page.keyboard.press('Escape');
    for (const name of ['source','options','audio','history','camera-control','profiles','mark']) assert.ok(await field(name).isHidden(),name);
    assert.ok(await field('hidden-summary').isVisible());
    await tab(page, 'settings');
    assert.ok(await field('choose').isVisible());
    await field('start').click();
    await page.waitForFunction(() => qa.calls.some(c => c.action === 'start'));
    const [first, last] = await page.evaluate(() => [qa.calls.find(c => c.action === 'preflight'), qa.calls.find(c => c.action === 'start')]);
    assert.deepEqual(first.options, last.options);
    assert.deepEqual(first.audio, last.audio);
    assert.equal(last.options.frameRate, 120);
    assert.equal(last.options.stopAfterSeconds, 300);
    assert.equal(last.options.splitSizeMb, 800);
    assert.ok(last.options.camera);
    assert.equal(last.options.includeToolbar, false);
    assert.equal(last.options.hideMainOnStart, false);
    assert.equal(last.options.minimizeMainOnStart, false);
    assert.equal(last.options.showMainOnFinish, false);
    assert.ok(await field('stop').isVisible());
    assert.ok(await field('phase').isVisible());
  }],
  ['hidden invalid limits can be fixed, and the layout picker fits small screens', async (page, lang) => {
    const field = name => page.locator('[data-rec-' + name + ']');
    await showAll(page);
    await tab(page, 'advanced');
    await field('stop-minutes').fill('0');
    await field('compact').click();
    await field('fix-limits').click();
    assert.equal(await page.evaluate(() => document.activeElement === q('stop-minutes')), true);
    await field('stop-minutes').fill('4');
    await page.setViewportSize({width: 390, height: 670});
    await page.locator('.screen-recording-workbench').evaluate(el => el.scrollTop = 0);
    await field('components').click();
    await field('layout-panel').waitFor();
    const box = await field('layout-panel').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y + box.height <= 670, JSON.stringify(box));
    await field('layout-reset').click();
    assert.ok(await field('start').isEnabled());
  }],
  ['live display refresh and window moves update the target without reopening', async page => {
    const rate = page.locator('[data-rec-frame-rate]');
    const info = page.locator('[data-rec-rate-info]');
    assert.match(await info.textContent(), /Current display.*180 Hz.*30 FPS/);
    await rate.selectOption('180');
    await page.evaluate(() => {
      qa.liveRates = { 'monitor:1': { displayName: 'Studio', refreshHz: 155, frameRates: [30, 75, 155] } };
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForFunction(() => q('rate-info').textContent.includes('155 Hz'));
    assert.match(await info.textContent(), /Studio.*155 Hz.*30 FPS/);
    assert.deepEqual(await rate.locator('option').allTextContents(), ['30 FPS','75 FPS','155 FPS']);
    await page.evaluate(() => {
      qa.sources.push({ id: 'window:1', kind: 'window', title: 'Sample', displayName: 'Studio', refreshHz: 155, frameRates: [30, 75, 155] });
    });
    await reopen(page);
    await ready(page);
    await page.locator('[data-rec-source]').selectOption('window:1');
    await rate.selectOption('155');
    await page.evaluate(() => {
      qa.liveRates['window:1'] = { displayName: 'Laptop', refreshHz: 60, frameRates: [30, 60] };
    });
    await page.waitForFunction(() => q('rate-info').textContent.includes('Laptop'));
    assert.match(await info.textContent(), /Laptop.*60 Hz.*30 FPS/);
    assert.equal(await rate.inputValue(), '30');
    await page.evaluate(() => {
      qa.liveRates['window:1'] = { displayName: '', refreshHz: null, frameRates: [30] };
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForFunction(() => q('frame-rate').options.length === 1);
    assert.doesNotMatch(await info.textContent(), /[0-9]+ Hz/);
  }],
  ['frame rates follow the selected monitor and switches align right', async page => {
    const rate = page.locator('[data-rec-frame-rate]');
    assert.equal(await rate.inputValue(), '30');
    assert.match(await page.locator('[data-rec-rate-info]').textContent(), /180/);
    assert.equal(await page.locator('.screen-recording-controls .rec-toggle input[role=switch]').count(), 11);
    assert.ok(await page.locator('[data-rec-application-field]').isHidden());
    assert.ok(await page.locator('[data-rec-tracks-field]').isHidden());
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.rec-switch-field')].every(field => {
      const box = field.getBoundingClientRect();
      if (!box.width) return true;
      const toggle = field.querySelector('.rec-toggle');
      return toggle.getBoundingClientRect().left >= field.firstElementChild.getBoundingClientRect().right &&
        Math.abs(toggle.getBoundingClientRect().right - box.right) <= 1;
    })));
    assert.equal(await page.evaluate(() => getComputedStyle(q('show-cursor').nextElementSibling, '::after').backgroundColor), 'rgb(255, 255, 255)');
    await rate.selectOption('180');
    await page.evaluate(() => {
      qa.sources.push({ id: 'monitor:2', kind: 'monitor', title: 'Other display', refreshHz: 60, frameRates: [30, 60] });
      qa.status.regionDisplay = 'monitor:1';
      qa.status.region = { width: 640, height: 480 };
    });
    await reopen(page);
    await ready(page);
    const source = page.locator('[data-rec-source]');
    await source.selectOption('monitor:2');
    assert.equal(await rate.inputValue(), '30');
    assert.equal(await rate.locator('option[value="180"]').count(), 0);
    await source.selectOption('region');
    assert.equal(await rate.inputValue(), '180');
    await source.selectOption('monitor:1');
    await showAll(page);
    await tab(page, 'advanced');
    await page.locator('[data-rec-hide-main]').uncheck();
    await page.locator('[data-rec-profile-name]').fill('180 FPS');
    await page.locator('[data-rec-profile-save]').click();
    await page.waitForFunction(() => qa.calls.some(c => c.action === 'saveProfile'));
    assert.equal(await page.evaluate(() => qa.calls.find(c => c.action === 'saveProfile').options.frameRate), 180);
    assert.equal(await page.evaluate(() => qa.calls.find(c => c.action === 'saveProfile').options.hideMainOnStart), false);
    await page.locator('[data-rec-countdown]').selectOption('0');
    await page.locator('[data-rec-start]').click();
    await page.waitForFunction(() => qa.calls.some(c => c.action === 'start'));
    assert.deepEqual(await page.evaluate(() => qa.calls.filter(c => ['preflight','start'].includes(c.action)).map(c => c.options.frameRate)), [180, 180]);
  }],
  ['saving B preserves the active history video A, cuts, draft, and focus until explicit switch', async page => {
    await page.evaluate(() => {
      qa.status = { phase: 'recording', elapsedMs: 1200 };
      qa.mediaUrls = { 'C:/Videos/saved.mp4': 'blob:history-A', 'C:/Videos/new.mp4': 'blob:saved-B' };
      const media = q('video');
      Object.defineProperty(media, 'duration', { get: () => 2 });
      Object.defineProperty(media, 'src', { get: () => qa.src, set(value) {
        qa.src = value;
        queueMicrotask(() => media.dispatchEvent(new Event('loadedmetadata')));
      } });
    });
    await page.locator('[data-rec-pause-toggle]').waitFor();
    await tab(page, 'history');
    await page.locator('[data-history-action="review"]').click();
    await page.waitForFunction(() => !q('trim-end').disabled);
    await page.evaluate(() => {
      q('trim-end').value = '0.750';
      q('trim-end').dispatchEvent(new Event('input'));
      q('cut').click();
      q('trim-start').value = '0.900';
      q('trim-start').dispatchEvent(new Event('input'));
    });
    const title = page.locator('[data-rec-review-marks] input');
    await title.fill('Chapter draft');
    const cut = await page.locator('[data-rec-cuts] button').innerText();
    assert.match(cut, /00:00:00\.750/);
    await page.evaluate(() => { qa.status = { phase: 'saved', path: 'C:/Videos/new.mp4', elapsedMs: 2000 }; });
    await page.locator('[data-rec-review-notice]').waitFor();
    assert.deepEqual(await page.evaluate(() => qa.calls.filter(c => ['previewHistory', 'previewSaved', 'saveChapterTitles', 'trim'].includes(c.action))),
      [{ action: 'previewHistory', id: 1 }]);
    assert.equal(await page.evaluate(() => q('video').src), 'blob:history-A');
    assert.equal(await title.inputValue(), 'Chapter draft');
    assert.equal(await title.evaluate(node => node === document.activeElement), true);
    assert.equal(await page.locator('[data-rec-cuts] button').innerText(), cut);
    assert.equal(await page.locator('[data-rec-trim-start]').inputValue(), '0.9');
    await page.locator('[data-rec-review-latest]').click();
    await page.locator('[data-rec-discard] [value=leave]').click();
    await page.waitForFunction(() => q('video').src === 'blob:saved-B');
    assert.equal(await page.evaluate(() => qa.calls.filter(c => c.action === 'previewSaved').length), 1);
    assert.equal(await page.locator('[data-rec-review-notice]').isHidden(), true);
  }],
  ['saving while a history preview loads does not replace the pending selection', async page => {
    await page.evaluate(() => { qa.hold('previewHistory'); qa.status = { phase: 'recording', elapsedMs: 500 }; });
    await page.locator('[data-rec-pause-toggle]').waitFor();
    await tab(page, 'history');
    await page.locator('[data-history-action="review"]').click();
    await page.waitForFunction(() => qa.pending('previewHistory'));
    await page.evaluate(() => { qa.status = { phase: 'saved', path: 'C:/Videos/new.mp4', elapsedMs: 2000 }; });
    await page.locator('[data-rec-review-notice]').waitFor();
    assert.equal(await page.evaluate(() => qa.calls.some(c => c.action === 'previewSaved')), false);
    await page.evaluate(() => qa.release('previewHistory', { id: 1, path: qa.history[0].path, markers: [1000] }));
    await page.locator('[data-rec-review-marks] input').waitFor();
    await page.locator('[data-rec-review-close]').click();
    assert.equal(await page.locator('[data-rec-review-panel]').isHidden(), true);
  }],
  ['only a newly saved recording opens preview and trim, once per recording', async page => {
    const panel = page.locator('[data-rec-review-panel]');
    const previews = () => page.evaluate(() => qa.calls.filter(c => c.action === 'previewSaved').length);
    await page.evaluate(() => { qa.status = { phase: 'saved', path: 'C:/Videos/old.mp4', elapsedMs: 1500 }; });
    await page.locator('[data-rec-saved-path]').waitFor();
    assert.equal(await previews(), 0);
    for (const name of ['one', 'two']) {
      await page.evaluate(() => { qa.status = { phase: 'recording', elapsedMs: 500 }; });
      await page.locator('[data-rec-pause-toggle]').waitFor();
      await page.evaluate(name => { qa.status = { phase: 'saved', path: 'C:/Videos/' + name + '.mp4', elapsedMs: 2000 }; }, name);
      await panel.waitFor();
      assert.equal(await previews(), 1);
      assert.equal(await page.evaluate(() => document.activeElement === q('player')), true);
      assert.equal(await page.evaluate(() => {
        const bounds = q('review-panel').getBoundingClientRect();
        return bounds.top >= 0 && q('trim-start').getBoundingClientRect().bottom <= innerHeight;
      }), true, 'the preview and trim controls are in view');
      await page.locator('[data-rec-review-close]').click();
      await page.evaluate(() => { qa.calls.length = 0; });
      await page.waitForFunction(() => qa.calls.some(c => c.action === 'status'));
      assert.equal(await previews(), 0);
      assert.equal(await panel.isHidden(), true);
    }
    await reopen(page);
    await ready(page);
    assert.equal(await previews(), 0);
    assert.equal(await panel.isHidden(), true);
  }],
  ['an unsuccessful recording leaves the settings and recovery actions in view', async page => {
    await page.evaluate(() => { qa.status = { phase: 'recording', elapsedMs: 200 }; });
    await page.locator('[data-rec-pause-toggle]').waitFor();
    await page.evaluate(() => { qa.status = { phase: 'failed', error: 'captureFailed', elapsedMs: 200 }; });
    await page.locator('[data-rec-message]').waitFor();
    assert.equal(await page.locator('[data-rec-review-panel]').isHidden(), true);
    assert.equal(await page.evaluate(() => qa.calls.some(c => c.action === 'previewSaved')), false);
  }],
  ['toolbar follows the setup session and uses the configured preflight and countdown', async page => {
    await page.waitForFunction(() => qa.toolbarStart && qa.calls.some(c => c.action === 'toolbarAvailability' && c.canStart));
    assert.equal(await page.evaluate(() => qa.calls.some(c => c.action === 'start')), false);
    await page.evaluate(() => {
      qa.stale = qa.toolbarStart;
      qa.tool.close();
      qa.tool.open();
    });
    await ready(page);
    await page.waitForFunction(() => qa.toolbarStart !== qa.stale && qa.calls.filter(c => c.action === 'setupToolbar').length === 3);
    assert.deepEqual(await page.evaluate(() => qa.calls.filter(c => c.action === 'setupToolbar').map(c => c.visible)), [true, false, true]);
    await page.evaluate(() => { qa.stale(); });
    assert.equal(await page.evaluate(() => qa.calls.some(c => c.action === 'preflight')), false);
    await tab(page, 'advanced');
    await page.locator('[data-rec-countdown]').selectOption('3');
    await page.evaluate(() => { qa.toolbarStart(); });
    await page.waitForFunction(() => qa.calls.some(c => c.action === 'toolbarAvailability' && !c.canStart && c.countdown > 0));
    await page.locator('[data-rec-stop]').click();
    await page.locator('[data-rec-countdown]').selectOption('0');
    assert.equal(await page.locator('[data-rec-include-toolbar]').isChecked(), true);
    await page.locator('[data-rec-include-toolbar]').uncheck();
    await page.locator('[data-rec-cursor]').selectOption('highlight');
    await page.locator('[data-rec-show-cursor]').uncheck();
    assert.equal(await page.locator('[data-rec-cursor]').isDisabled(), true);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      qa.toolbarStart();
    });
    await page.waitForFunction(() => qa.calls.some(c => c.action === 'start'));
    const calls = await page.evaluate(() => qa.calls.filter(c => ['preflight', 'start'].includes(c.action)));
    assert.deepEqual(calls.map(c => c.action), ['preflight', 'preflight', 'start']);
    assert.equal(calls[1].operationId, calls[2].operationId);
    assert.equal(calls[2].path, 'C:/Videos/default.mp4');
    assert.equal(calls[2].options.includeToolbar, false);
    assert.equal(calls[2].options.hideMainOnStart, true);
    assert.equal(calls[2].options.minimizeMainOnStart, true);
    assert.equal(calls[2].options.showMainOnFinish, true);
    assert.equal(calls[2].options.cursor, 'hide');
  }],
  ['reopening diagnostics before the previous close event keeps one report and the new opener', async page => {
    const result = await page.evaluate(async () => {
      const { showCaptureReport } = await import('/src/platform/capture-diagnostics.js');
      q('start').focus();
      await showCaptureReport('op-' + '1'.repeat(32));
      // close() hides the dialog now but dispatches its close event in a later task.
      document.querySelector('.capture-report').close();
      q('choose').focus();
      await showCaptureReport('op-' + '2'.repeat(32));
      return {
        titles: document.querySelectorAll('#captureReportTitle').length,
        ids: [...document.querySelectorAll('.capture-report code')].map(node => node.textContent)
      };
    });
    assert.deepEqual(result, { titles: 1, ids: ['op-' + '2'.repeat(32)] });
    await page.keyboard.press('Escape');
    await page.locator('.capture-report').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement === q('choose')), true);
  }],
  ['disabling a missing microphone retries with the other settings intact', async page => {
    await page.locator('[data-rec-microphone]').check();
    await page.locator('[data-rec-microphone-device]').selectOption('current-mic');
    await page.evaluate(() => { qa.checks = [{ key: 'microphone', error: 'microphoneFailed', blocking: true }]; });
    await page.locator('[data-rec-start]').click();
    await page.locator('[data-rec-fix-microphone]').click();
    await page.waitForFunction(() => document.activeElement === q('microphone-device'));
    await page.evaluate(() => { qa.checks = []; });
    await page.locator('[data-rec-disable-microphone]').click();
    await page.waitForFunction(() => qa.calls.some(call => call.action === 'start'));
    const [failed, start] = await page.evaluate(() => [qa.calls.find(call => call.action === 'preflight'), qa.calls.find(call => call.action === 'start')]);
    assert.equal(start.audio.microphone, false);
    assert.equal(start.path, failed.path);
    assert.equal(start.source, failed.source);
    assert.deepEqual(start.options, failed.options);
  }],
  ['a completed file and recoverable segments can be saved at a new destination', async page => {
    await page.evaluate(() => {
      qa.status = { phase: 'saved', path: 'C:/Videos/recording.partial.mp4', elapsedMs: 1000, error: 'savedTemporary' };
    });
    await page.locator('[data-rec-retry-save]').waitFor();
    assert.equal(await page.locator('[data-rec-review-panel]').isHidden(), true);
    await page.locator('[data-rec-retry-save]').click();
    await page.waitForFunction(() => qa.calls.some(call => call.action === 'retrySave'));
    await page.locator('[data-rec-review-panel]').waitFor();
    await page.locator('[data-rec-review-close]').click();
    await tab(page, 'history');
    const recovery = page.locator('[data-recovery-save-as]');
    await recovery.click();
    await page.waitForFunction(() => qa.calls.some(call => call.action === 'recover'));
    const [resave, recover] = await page.evaluate(() => qa.calls.filter(call => ['retrySave', 'recover'].includes(call.action)));
    assert.equal(resave.path, 'C:/Videos/chosen.mp4');
    assert.deepEqual(recover, { action: 'recover', id: 'current', path: 'C:/Videos/chosen.mp4' });
    assert.equal(await page.evaluate(() => qa.calls.some(call => call.action === 'start')), false);
  }],
  ['partial recovery keeps its retry actions when refreshing fails', async (page, lang) => {
    await tab(page, 'history');
    const recording = page.locator('[data-rec-recovery-list] li').filter({ hasText: 'current-recovery.mp4' });
    const recover = recording.locator('[data-recovery-id]').first();
    await page.evaluate(() => {
      qa.hold('recover');
      qa.hold('recoveries');
    });
    await recover.click();
    await page.waitForFunction(() => qa.pending('recover'));
    await page.evaluate(() => qa.release('recover', { path: 'C:/Videos/recovered.mp4', partial: true }));
    await page.waitForFunction(() => qa.pending('recoveries'));
    await page.evaluate(() => qa.release('recoveries', 'recoveryFailed', true));
    await page.locator('[data-rec-recoveries-error]').waitFor();
    await settled(page);
    const locale = JSON.parse(await readFile(path.join('src/locales', `${lang}.json`), 'utf8'));
    const notice = page.locator('[data-rec-recovery-action-error]');
    assert.equal(await notice.isVisible(), true);
    assert.equal(await notice.textContent(), locale.home.screenRecording.recoveryPartial);
    assert.equal(await recording.locator('[data-recovery-id]:enabled').count(), 2);

    await page.evaluate(() => qa.hold('recover'));
    await recover.click();
    await page.waitForFunction(() => qa.pending('recover'));
    await page.evaluate(() => {
      qa.recoveries = [];
      qa.release('recover', { path: 'C:/Videos/recovered-in-full.mp4', partial: false });
    });
    await recording.waitFor({ state: 'detached' });
    await settled(page);
    assert.equal(await notice.isHidden(), true);
  }],
  ['failed preflight blocks recording and opens the scoped diagnostic report', async page => {
    await page.evaluate(() => {
      qa.checks = [{ key: 'encoder', error: 'nativeEncoderUnavailable', blocking: true }];
    });
    await page.locator('[data-rec-start]').click();
    await page.locator('[data-rec-diagnosis]').waitFor();
    assert.equal(await page.evaluate(() => qa.calls.some(call => call.action === 'start')), false);
    await page.locator('[data-rec-diagnosis]').click();
    const dialog = page.locator('.capture-report');
    await dialog.locator('[data-summary=issues]').waitFor();
    assert.ok(await dialog.locator('code').isHidden());
    await page.screenshot({ path: path.join(output, 'report-' + await page.evaluate(() => window.__screenRecordingI18nFixture.lang) + '.png') });
    await dialog.locator('summary').click();
    await dialog.getByText('hresult:0xC00D6D60').waitFor();
    assert.equal(await dialog.locator('code').textContent(), await page.evaluate(() => qa.calls.find(call => call.action === 'preflight').operationId));
    assert.match(await dialog.locator('ul').textContent(), /编码|encoder/i);
    await dialog.getByRole('button', { name: /导出 JSON|Export JSON/ }).click();
    await page.waitForFunction(() => qa.exported?.entries[0]?.errorId === 'TK-REC-002');
    assert.equal(await page.evaluate(() => qa.exported.operationId), await dialog.locator('code').textContent());
    await page.screenshot({ path: path.join(output, 'operation-diagnostics.png') });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('[data-rec-start]').isVisible(), true);
  }],
  ['a recovered microphone can still be diagnosed from the saved result and recording history', async page => {
    const operationId = 'op-0123456789abcdef0123456789abcdef';
    await page.evaluate(id => {
      qa.reports = { [id]: [
        { stage: 'microphone-live', outcome: 'warning', errorId: 'TK-REC-003', codes: ['microphoneDisconnected', 'hresult:0x88890004'] },
        { stage: 'microphone-live', outcome: 'ok', codes: [] },
        { stage: 'published', outcome: 'ok', codes: [] }
      ] };
      qa.status = { phase: 'recording', operationId: id, elapsedMs: 1000, audioDisconnected: 'microphoneDisconnected' };
    }, operationId);
    await page.locator('[data-rec-health]').waitFor();
    const diagnosis = page.locator('[data-rec-diagnosis]');
    await diagnosis.waitFor();
    await page.evaluate(() => {
      qa.status = { ...qa.status, audioDisconnected: null, elapsedMs: 3000 };
    });
    await page.locator('[data-rec-health]').waitFor({ state: 'hidden' });
    assert.equal(await diagnosis.isVisible(), true);
    await page.evaluate(id => {
      const row = { id: 2, path: 'C:/Videos/mic-session.mp4', savedAtMs: 1796400000000, durationMs: 4000, operationId: id };
      qa.history.unshift(row);
      qa.status = { phase: 'saved', path: row.path, elapsedMs: row.durationMs, operationId: id };
    }, operationId);
    await page.locator('[data-rec-review-close]').click();
    await page.locator('[data-rec-saved-path]').waitFor();
    const dialog = page.locator('.capture-report');
    await diagnosis.click();
    await page.waitForFunction(() => [...document.querySelectorAll('.capture-report small')]
      .some(element => element.textContent.includes('hresult:0x88890004')));
    assert.equal(await dialog.locator('code').textContent(), operationId);
    assert.match(await dialog.locator('ul').textContent(), /原设备|original device/i);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });

    await page.evaluate(() => { qa.status = { phase: 'idle', elapsedMs: 0 }; });
    await ready(page);
    await reopen(page);
    await tab(page, 'history');
    const historyDiagnosis = page.locator('[data-history-action=diagnosis]');
    await historyDiagnosis.waitFor();
    assert.equal(await historyDiagnosis.count(), 1);
    await historyDiagnosis.focus();
    await page.keyboard.press('Enter');
    await dialog.locator('[data-summary=warnings]').waitFor();
    await dialog.locator('summary').click();
    await dialog.getByText(/hresult:0x88890004/).waitFor();
    assert.equal(await dialog.locator('code').textContent(), operationId);
    await page.screenshot({ path: path.join(output, `history-operation-diagnostics-${await page.locator('html').getAttribute('lang')}.png`) });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.dataset.historyAction === 'diagnosis');
  }],
  ['successful preflight and start share a single operation ID', async page => {
    await page.locator('[data-rec-start]').click();
    await page.waitForFunction(() => qa.calls.some(call => call.action === 'start'));
    const [first, second] = await page.evaluate(() => qa.calls.filter(call => ['preflight', 'start'].includes(call.action)));
    assert.match(first.operationId, /^op-[a-f0-9]{32}$/);
    assert.equal(first.operationId, second.operationId);
  }],
  ['startup notice shows an empty interruption once and keeps the next interruption independent', async page => {
    const first = 'op-' + '1'.repeat(32), next = 'op-' + '2'.repeat(32);
    await page.evaluate(async id => {
      qa.tool.close();
      qa.recoveries = [];
      qa.interruptions = [id];
      const { bindCaptureRecovery } = await import('/src/app/capture-recovery-runtime.js');
      qa.startup = homeReady => bindCaptureRecovery({ homeReady, openRecording: () => { qa.tool.open(); return { raw: qa.tool }; } });
      qa.startup(new Promise(resolve => { qa.revealHome = resolve; }));
    }, first);
    const notice = page.locator('.capture-startup-notice');
    assert.equal(await notice.count(), 0, 'the release announcement must finish before marking an interruption seen');
    await page.evaluate(() => qa.revealHome());
    await notice.waitFor();
    await notice.getByRole('button', { name: /查看本次诊断|View operation diagnostics/ }).click();
    assert.equal(await page.locator('.capture-report code').textContent(), first);
    await page.keyboard.press('Escape');
    await notice.waitFor({ state: 'detached' });
    await page.evaluate(() => qa.startup());
    assert.equal(await notice.count(), 0, 'opening diagnostics does not leave a permanent startup message');
    await page.evaluate(id => {
      qa.interruptions.unshift(id);
      qa.hold('acknowledgeInterruption');
      qa.startup();
    }, next);
    const dismiss = notice.getByRole('button', { name: /清除此提示|Dismiss this notice/ });
    await dismiss.click();
    await page.waitForFunction(() => qa.pending('acknowledgeInterruption'));
    assert(await dismiss.isDisabled());
    await page.evaluate(() => qa.release('acknowledgeInterruption', 'recoveryFailed', true));
    await notice.getByRole('status').filter({ hasText: /暂时无法清除|Could not dismiss/ }).waitFor();
    await dismiss.click();
    await notice.waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => qa.calls.filter(c => c.action === 'acknowledgeInterruption').map(c => c.operationId)), [next, next]);
    await page.evaluate(() => {
      qa.recoveries = [{ id: 'pending', name: 'not-yet-saved.mp4', kind: 'pending-save', operationId: qa.interruptions[1] }];
      qa.startup();
    });
    await notice.getByRole('status').filter({ hasText: /等待重新保存|waiting to be saved/ }).waitFor();
    await page.evaluate(() => qa.tool.open());
    await notice.waitFor({ state: 'detached' });
    await tab(page, 'history');
    await page.locator('[data-rec-recovery-list]').getByText('not-yet-saved.mp4').waitFor();
  }],
  ['startup notice never treats a failed recovery read as an empty recording', async page => {
    await page.evaluate(async () => {
      qa.tool.close();
      qa.interruptions = ['op-' + '3'.repeat(32)];
      qa.hold('recoveries');
      const { bindCaptureRecovery } = await import('/src/app/capture-recovery-runtime.js');
      bindCaptureRecovery({ openRecording: () => { qa.tool.open(); return { raw: qa.tool }; } });
    });
    await page.waitForFunction(() => qa.pending('recoveries'));
    await page.evaluate(() => qa.release('recoveries', 'unavailable', true));
    const notice = page.locator('.capture-startup-notice');
    await notice.getByRole('status').filter({ hasText: /暂时无法确认|Could not check/ }).waitFor();
    await notice.getByRole('button', { name: /稍后|Later/ }).click();
    assert(!await page.evaluate(() => qa.calls.some(c => c.action === 'acknowledgeInterruption')));
  }],
  ['legacy recovery and interrupted operation without segments are both shown', async page => {
    const operationId = 'op-00000000000000000000000000000001';
    await page.evaluate(id => { qa.interruptions = [id]; }, operationId);
    await reopen(page);
    await tab(page, 'history');
    await page.locator('[data-rec-interruption-list] li').waitFor();
    await page.locator('[data-rec-recovery-list]').getByText('current-recovery.mp4').waitFor();
    await page.locator('[data-rec-interruption-list]').getByRole('button', { name: /查看本次诊断|View operation diagnostics/ }).click();
    assert.equal(await page.locator('.capture-report code').textContent(), operationId);
  }],
  ['a recovery-file read failure preserves cached files and new interruptions', async page => {
    await tab(page, 'history');
    await page.locator('[data-rec-recovery-list]').getByText('current-recovery.mp4').waitFor();
    await page.evaluate(() => {
      qa.interruptions = ['op-00000000000000000000000000000001'];
      qa.hold('recoveries');
    });
    await reopen(page);
    await tab(page, 'history');
    const interruption = page.locator('[data-rec-interruption-list] li');
    await interruption.getByText(/暂时无法确认|could not be checked/).waitFor();
    await page.evaluate(() => qa.release('recoveries', 'unavailable', true));
    await page.locator('[data-rec-recoveries-error]').waitFor();
    await page.locator('[data-rec-recovery-list]').getByText('current-recovery.mp4').waitFor();
    assert.equal(await page.locator('[data-rec-interruptions-error]').isVisible(), false);
    await page.evaluate(() => {
      qa.calls.length = 0;
      qa.recoveries = [{ id: 'new', name: 'fresh-recovery.mp4' }];
    });
    await page.locator('[data-rec-retry-recovery-read]').click();
    await page.locator('[data-rec-recovery-list]').getByText('fresh-recovery.mp4').waitFor();
    await interruption.getByText(/未找到可用|No usable segments/).waitFor();
    assert.equal(await page.locator('[data-rec-retry-recovery-read]').isVisible(), false);
    assert.equal(await page.evaluate(() => qa.calls.some(call => call.action === 'interruptions')), false);
  }],
  ['an interruption read failure preserves known interruptions and fresh recovery files', async page => {
    await page.evaluate(() => { qa.interruptions = ['op-00000000000000000000000000000001']; });
    await reopen(page);
    await tab(page, 'history');
    const interruption = page.locator('[data-rec-interruption-list] li');
    await interruption.waitFor();
    await page.evaluate(() => {
      qa.recoveries = [{ id: 'new', name: 'fresh-recovery.mp4' }];
      qa.hold('interruptions');
    });
    await reopen(page);
    await tab(page, 'history');
    await page.locator('[data-rec-recovery-list]').getByText('fresh-recovery.mp4').waitFor();
    await page.evaluate(() => qa.release('interruptions', 'unavailable', true));
    await page.locator('[data-rec-interruptions-error]').waitFor();
    assert.equal(await page.locator('[data-rec-recoveries-error]').isVisible(), false);
    assert.equal(await interruption.count(), 1);
    await page.evaluate(() => { qa.calls.length = 0; qa.interruptions = []; });
    await page.locator('[data-rec-retry-recovery-read]').click();
    await interruption.waitFor({ state: 'detached' });
    assert.equal(await page.locator('[data-rec-retry-recovery-read]').isVisible(), false);
    assert.equal(await page.evaluate(() => qa.calls.some(call => call.action === 'recoveries')), false);
  }],
  ['offline recovery records stay visible until the original storage is available again', async page => {
    const operationId = 'op-00000000000000000000000000000001';
    await page.evaluate(async id => {
      qa.recoveries = [
        { id: 'offline', name: 'offline-recording.mp4', operationId: id, sourceUnavailable: true },
        { id: 'ready', name: 'available-recording.mp4' }
      ];
      qa.interruptions = [id];
      qa.tool.close();
      const { bindCaptureRecovery } = await import('/src/app/capture-recovery-runtime.js');
      bindCaptureRecovery({ openRecording: () => { qa.tool.open(); return { raw: qa.tool }; } });
    }, operationId);
    const notice = page.locator('.capture-startup-notice');
    await notice.getByRole('status').filter({ hasText: /存储位置暂时无法访问|storage location.*temporarily unavailable/ }).waitFor();
    await notice.getByRole('button', { name: /查看录屏恢复|Open recording recovery/ }).click();
    const list = page.locator('[data-rec-recovery-list]');
    const offline = list.locator('li').filter({ hasText: 'offline-recording.mp4' });
    const ready = list.locator('li').filter({ hasText: 'available-recording.mp4' });
    const retry = page.locator('[data-rec-retry-recovery-read]');
    await offline.getByRole('status').waitFor();
    assert.equal(await offline.locator('[data-recovery-id]:disabled').count(), 2, 'offline actions disabled');
    assert.equal(await ready.locator('[data-recovery-id]:enabled').count(), 2, 'other recovery actions enabled');
    assert.equal(await page.locator('[data-rec-interruption-list] li').count(), 0);
    await offline.getByRole('button', { name: /查看本次诊断|View operation diagnostics/ }).click();
    assert.equal(await page.locator('.capture-report code').textContent(), operationId);
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      qa.recoveries = qa.recoveries.map(job => job.id === 'offline' ? { ...job, sourceUnavailable: false } : job);
    });
    await retry.click();
    await retry.waitFor({ state: 'hidden' });
    assert.equal(await offline.locator('[data-recovery-id]:enabled').count(), 2, 'reconnected actions enabled');
    assert.equal(await page.locator('[data-rec-recovery-title]').evaluate(title => title === document.activeElement), true);
    await page.evaluate(() => qa.hold('recover', 'storage-removed'));
    await offline.locator('[data-recovery-id]').first().click();
    await page.waitForFunction(() => qa.pending('storage-removed'));
    await page.evaluate(() => qa.release('storage-removed', 'recoverySourceUnavailable', true));
    await offline.getByRole('status').waitFor();
    assert.equal(await retry.evaluate(button => button === document.activeElement), true);
  }],
  ['a pending save reopens from recovery and can be saved to a new path after a collision', async page => {
    await page.evaluate(async () => {
      qa.recoveries = [{ id: 'pending', kind: 'pending-save', name: 'recording.mp4', parts: 1,
        operationId: 'op-00000000000000000000000000000001' }];
      qa.hold('recover', 'retry-original');
      qa.tool.close();
      const { bindCaptureRecovery } = await import('/src/app/capture-recovery-runtime.js');
      bindCaptureRecovery({ openRecording: () => { qa.tool.open(); return { raw: qa.tool }; } });
    });
    const notice = page.locator('.capture-startup-notice');
    await notice.getByRole('status').filter({ hasText: /等待重新保存|waiting to be saved/ }).waitFor();
    await notice.getByRole('button', { name: /查看录屏恢复|Open recording recovery/ }).click();
    const recording = page.locator('[data-rec-recovery-list] li').filter({ hasText: 'recording.mp4' });
    await recording.getByText(/等待保存|waiting to be saved/).waitFor();
    await recording.getByRole('button', { name: /重新保存|Retry save/ }).click();
    await page.waitForFunction(() => qa.pending('retry-original'));
    await page.evaluate(() => qa.release('retry-original', 'fileExists', true));
    await page.locator('[data-rec-recovery-action-error]').filter({ hasText: /文件已存在|file already exists/ }).waitFor();
    await page.evaluate(() => qa.hold('recover', 'retry-elsewhere'));
    await recording.locator('[data-recovery-save-as]').click();
    await page.waitForFunction(() => qa.pending('retry-elsewhere'));
    const recovery = await page.evaluate(() => qa.calls.filter(call => call.action === 'recover'));
    assert.deepEqual(recovery, [
      { action: 'recover', id: 'pending', operationId: 'op-00000000000000000000000000000001' },
      { action: 'recover', id: 'pending', path: 'C:/Videos/chosen.mp4', operationId: 'op-00000000000000000000000000000001' }
    ]);
    await page.evaluate(() => {
      qa.recoveries = [];
      qa.history = [{ id: 2, path: 'C:/Videos/chosen.mp4', savedAtMs: 1796400000000, durationMs: 5000 }];
      qa.release('retry-elsewhere', 'C:/Videos/chosen.mp4');
    });
    await recording.waitFor({ state: 'detached' });
    await page.locator('[data-history-list]').getByText('chosen.mp4').waitFor();
  }],
  ['source refresh from a closed page cannot replace current sources', async page => {
    await page.evaluate(() => { qa.tool.close(); qa.hold('sources'); qa.tool.open(); });
    await page.waitForFunction(() => qa.pending('sources'));
    await reopen(page);
    await page.evaluate(() => qa.release('sources', [{ id: 'monitor:old', kind: 'monitor', title: 'Stale display' }]));
    await page.waitForFunction(() => !q('refresh').disabled);
    assert.equal(await page.locator('[data-rec-source]').inputValue(), 'monitor:1');
  }],
  ['old source failure cannot disable a reopened page', async page => {
    await page.evaluate(() => { qa.tool.close(); qa.hold('sources'); qa.tool.open(); });
    await page.waitForFunction(() => qa.pending('sources'));
    await reopen(page);
    await page.evaluate(() => qa.release('sources', 'unavailable', true));
    await page.waitForFunction(() => !q('refresh').disabled);
    assert.equal(await page.locator('[data-rec-source-error]').textContent(), '');
    assert.equal(await page.locator('[data-rec-start]').isEnabled(), true);
  }],
  ...[
    ['audioDevices', 'microphone-device', [{ id: 'old', name: 'Stale microphone' }], 'current-mic'],
    ['profiles', 'profile-list', { items: [{ id: 'old', name: 'Stale profile' }], selected: 'old' }, 'current'],
    ['recoveries', 'recovery-list', [{ id: 'old', name: 'stale-recovery.mp4' }], 'current-recovery.mp4']
  ].map(([action, control, old, expected]) => [`late ${action} cannot overwrite the reopened page`, async page => {
    await page.evaluate(action => { qa.tool.close(); qa.hold(action); qa.tool.open(); }, action);
    await page.waitForFunction(action => qa.pending(action), action);
    await reopen(page);
    await page.waitForFunction(({ action, expected }) => action === 'recoveries'
      ? q('recovery-list').textContent.includes(expected)
      : Array.from(q(action === 'profiles' ? 'profile-list' : 'microphone-device').options).some(option => option.value === expected), { action, expected });
    await page.evaluate(({ action, old }) => qa.release(action, old), { action, old });
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    const actual = await page.locator(`[data-rec-${control}]`).evaluate(node => node.tagName === 'SELECT'
      ? Array.from(node.options).map(option => option.value).join(',') : node.textContent);
    assert.ok(actual.includes(expected), actual);
  }]),
  ['old preview rejection cannot show an error in a reopened page', async page => {
    await page.evaluate(() => qa.hold('previewSource'));
    await page.locator('[data-rec-preview-source]').click();
    await page.waitForFunction(() => qa.pending('previewSource'));
    await reopen(page);
    await page.evaluate(() => qa.release('previewSource', 'previewFailed', true));
    await settled(page);
    assert.equal(await page.locator('[data-rec-message]').textContent(), '');
  }],
  ['old save-dialog result cannot replace the reopened output path', async page => {
    await page.evaluate(() => qa.hold('dialogSave'));
    await page.locator('[data-rec-choose]').click();
    await page.waitForFunction(() => qa.pending('dialogSave'));
    await reopen(page);
    await page.evaluate(() => qa.release('dialogSave', 'C:/Videos/old-choice.mp4'));
    await settled(page);
    assert.equal(await page.locator('[data-rec-output]').textContent(), 'C:/Videos/default.mp4');
  }],
  ['closing before the dialog module resolves prevents a late save dialog', async page => {
    await page.evaluate(() => { q('choose').click(); qa.tool.close(); qa.tool.open(); });
    await settled(page);
    assert.equal(await page.evaluate(() => qa.dialogs.length), 0);
  }],
  ['closing before the confirmation module resolves prevents a late delete dialog', async page => {
    await page.evaluate(() => {
      document.querySelector('[data-history-action="deleteHistory"]').click();
      qa.tool.close(); qa.tool.open();
    });
    // Resolve the same lazy module boundary before checking the native calls.
    await page.evaluate(async () => { await import('/src/platform/tauri-runtime.js').then(module => module.loadTauriDialog()); });
    assert.equal(await page.evaluate(() => qa.dialogs.length), 0);
  }],
  ['late default-path lookups cannot open a save dialog after reopening', async page => {
    await page.evaluate(() => {
      qa.hold('defaultVideoPath', 'automatic'); qa.hold('defaultVideoPath', 'chooser');
      q('container').value = 'webm'; q('container').dispatchEvent(new Event('change'));
      q('choose').click();
    });
    await page.waitForFunction(() => qa.pending('automatic') && qa.pending('chooser'));
    await reopen(page);
    await page.evaluate(() => {
      qa.release('automatic', 'C:/Videos/stale.webm'); qa.release('chooser', 'C:/Videos/stale.webm');
    });
    await settled(page);
    assert.equal(await page.evaluate(() => qa.dialogs.length), 0);
  }],
  ['old disk-space warnings cannot overwrite the reopened page', async page => {
    await page.evaluate(() => qa.hold('diskSpace'));
    await page.locator('[data-rec-choose]').click();
    await page.waitForFunction(() => qa.pending('diskSpace'));
    await reopen(page);
    await page.evaluate(() => qa.release('diskSpace', { low: true }));
    await settled(page);
    assert.equal(await page.locator('[data-rec-disk]').isHidden(), true);
  }],
  ['old profile save cannot clear new input or replace current selection', async page => {
    await showAll(page);
    await tab(page, 'advanced');
    await page.locator('[data-rec-profile-name]').fill('Original profile');
    await page.evaluate(() => qa.hold('saveProfile'));
    await page.locator('[data-rec-profile-save]').click();
    await page.waitForFunction(() => qa.pending('saveProfile'));
    await reopen(page);
    await page.evaluate(() => { q('profile-name').value = 'New draft'; qa.release('saveProfile', { items: [], selected: null }); });
    await settled(page);
    assert.equal(await page.locator('[data-rec-profile-name]').inputValue(), 'New draft');
    assert.equal(await page.locator('[data-rec-profile-list]').inputValue(), 'current');
  }],
  ['dependency retry from a closed page cannot start a new recording', async page => {
    await tab(page, 'advanced');
    await page.locator('[data-rec-recovery]').check();
    await page.locator('[data-rec-countdown]').selectOption('0');
    await page.evaluate(() => qa.available = false);
    await page.locator('[data-rec-start]').click();
    await page.waitForFunction(() => qa.gates.length === 1);
    await reopen(page);
    await ready(page);
    await page.evaluate(async () => { qa.available = true; await qa.gates[0].openFn(); });
    assert.equal(await page.evaluate(() => qa.calls.some(call => call.action === 'start')), false);
  }],
  ['audio meter response is discarded when its inputs change', async page => {
    await page.evaluate(() => { qa.hold('audioLevels'); q('system-sound').click(); });
    await page.waitForFunction(() => qa.pending('audioLevels'));
    await page.evaluate(() => { q('system-sound').click(); q('microphone').click(); qa.release('audioLevels', [null, null]); });
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    assert.equal(await page.locator('[data-rec-audio-warning]').isHidden(), true);
    assert.equal(await page.locator('[data-rec-microphone-level]').evaluate(node => node.value), 0);
  }],
  ['current audio-meter failures still announce and recover on the next reading', async page => {
    await page.evaluate(() => { qa.hold('audioLevels'); q('microphone').click(); });
    await page.waitForFunction(() => qa.pending('audioLevels'));
    await page.evaluate(() => qa.release('audioLevels', 'audioFailed', true));
    await page.waitForFunction(() => !q('audio-warning').hidden);
    await page.waitForFunction(() => q('audio-warning').hidden && q('microphone-level').value === 0.5);
  }],
  ['confirmation from a closed page cannot delete a recording after reopen', async page => {
    await page.evaluate(() => qa.hold('dialogConfirm'));
    await tab(page, 'history');
    await page.locator('[data-history-action="deleteHistory"]').click();
    await page.waitForFunction(() => qa.pending('dialogConfirm'));
    await reopen(page);
    await page.evaluate(() => qa.release('dialogConfirm', qa.dialogs[0].args.buttons.OkCancelCustom[0]));
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    assert.equal(await page.evaluate(() => qa.calls.some(call => call.action === 'deleteHistory')), false);
  }],
  ['late history failure cannot announce on a reopened page', async page => {
    await page.evaluate(() => qa.hold('deleteHistory'));
    await tab(page, 'history');
    await page.locator('[data-history-action="deleteHistory"]').click();
    await page.waitForFunction(() => qa.pending('deleteHistory'));
    await reopen(page);
    await page.evaluate(() => qa.release('deleteHistory', 'historyDeleteFailed', true));
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    assert.deepEqual(await page.evaluate(() => qa.toasts), []);
  }],
  ['a replaced history file retains the entry and explains how to remove it', async page => {
    await page.evaluate(() => qa.hold('deleteHistory'));
    await tab(page, 'history');
    await page.locator('[data-history-action="deleteHistory"]').click();
    await page.waitForFunction(() => qa.pending('deleteHistory'));
    await page.evaluate(() => qa.release('deleteHistory', 'historyIdentityMismatch', true));
    await page.waitForFunction(() => qa.toasts.length === 1);
    const [message, options] = await page.evaluate(() => qa.toasts[0]);
    assert.match(message, /移除历史|Remove from history/);
    assert.equal(options.kind, 'error');
    assert.equal(await page.locator('[data-history-action="removeHistory"]').count(), 1);
  }],
  ['a deletion already submitted refreshes current history when it finishes', async page => {
    await page.evaluate(() => qa.hold('deleteHistory'));
    await tab(page, 'history');
    await page.locator('[data-history-action="deleteHistory"]').click();
    await page.waitForFunction(() => qa.pending('deleteHistory'));
    await reopen(page);
    await page.evaluate(() => { qa.history = []; qa.release('deleteHistory', { fileDeleted: true }); });
    await page.waitForFunction(() => !document.querySelector('[data-history-action="deleteHistory"]'));
    assert.deepEqual(await page.evaluate(() => qa.toasts), []);
  }],
  ['native action result from the previous opening cannot replace fresh status', async page => {
    await page.locator('[data-rec-source]').selectOption('region');
    await page.evaluate(() => qa.hold('pickRegion'));
    await page.locator('[data-rec-pick-region]').click();
    await page.waitForFunction(() => qa.pending('pickRegion'));
    await reopen(page);
    await page.evaluate(() => qa.release('pickRegion', { phase: 'failed', elapsedMs: 0, error: 'captureFailed' }));
    await settled(page);
    assert.equal(await page.locator('[data-rec-message]').textContent(), '');
  }],
  ['recording continues across page close and fresh native status is restored', async page => {
    await tab(page, 'advanced');
    await page.locator('[data-rec-countdown]').selectOption('0');
    await page.evaluate(() => qa.hold('start'));
    await page.locator('[data-rec-start]').click();
    await page.waitForFunction(() => qa.pending('start'));
    await reopen(page);
    await page.evaluate(() => {
      qa.status = { phase: 'recording', elapsedMs: 1200 };
      qa.release('start', { phase: 'recording', elapsedMs: 0 });
    });
    await page.waitForFunction(() => !q('stop').disabled && q('clock').textContent === '00:00:01');
    assert.equal(await page.evaluate(() => qa.calls.some(call => call.action === 'stop')), false);
    assert.equal(await page.locator('[data-rec-start]').isHidden(), true);
  }],
  ['disposed tool cannot reopen or apply a pending preview', async page => {
    await page.evaluate(() => qa.hold('previewSource'));
    await page.locator('[data-rec-preview-source]').click();
    await page.waitForFunction(() => qa.pending('previewSource'));
    await page.evaluate(() => {
      qa.tool.dispose(); qa.tool.open(); qa.release('previewSource', { jpeg: '', width: 1920, height: 1080 });
    });
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    assert.equal(await page.locator('#screenRecordingOverlay').evaluate(node => node.inert), true);
    assert.equal(await page.locator('[data-rec-source-image]').isHidden(), true);
  }],
  ['valid save, profile save, dependency retry and history deletion remain available', async page => {
    await page.locator('[data-rec-choose]').click();
    await settled(page);
    assert.equal(await page.locator('[data-rec-output]').textContent(), 'C:/Videos/chosen.mp4');
    await showAll(page);
    await tab(page, 'advanced');
    await page.locator('[data-rec-profile-name]').fill('New profile');
    await page.locator('[data-rec-profile-save]').click();
    await settled(page);
    assert.equal(await page.locator('[data-rec-profile-name]').inputValue(), '');
    await tab(page, 'history');
    await page.locator('[data-history-action="deleteHistory"]').click();
    await page.waitForFunction(() => qa.toasts.length === 1);
    assert.equal(await page.evaluate(() => qa.calls.filter(call => call.action === 'deleteHistory').length), 1);
    await tab(page, 'advanced');
    await page.locator('[data-rec-recovery]').check();
    await page.locator('[data-rec-countdown]').selectOption('0');
    await page.evaluate(() => qa.available = false);
    await page.locator('[data-rec-start]').click();
    await page.waitForFunction(() => qa.gates.length === 1);
    await page.evaluate(async () => { qa.available = true; await qa.gates[0].openFn(); });
    const start = await page.evaluate(() => qa.calls.find(call => call.action === 'start'));
    assert.equal(start.path, 'C:/Videos/chosen.mp4');
    assert.equal(start.options.recoverable, true);
  }]
];

try {
  for (const lang of ['zh', 'en']) {
    await compactToolbar(lang);
    for (const [name, run] of cases) {
      if (process.env.TOOLKNIT_RECORDING_CASE && !name.includes(process.env.TOOLKNIT_RECORDING_CASE)) continue;
      const page = await fixture(lang);
      try { await run(page, lang); results.push({ lang, name, passed: true }); }
      catch (error) { results.push({ lang, name, passed: false, error: error.message }); }
      await page.close();
    }
  }
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ results, errors }, null, 2));
  for (const [lang, theme, width, scale] of [['zh', 'light', 1024, 1], ['en', 'dark', 700, 1.75],
    ['en', 'dark', 1024, 1.5], ['en', 'dark', 1440, 1.25]]) {
    const page = await fixture(lang, undefined, undefined, scale);
    assert.equal(await page.evaluate(() => devicePixelRatio), scale);
    await page.setViewportSize({ width, height: 900 });
    await showAll(page);
    await page.evaluate(async theme => {
      const { applyTheme } = await import('/src/app/theme-palette.js');
      applyTheme(document.documentElement, { mode: theme, preset: 'neutral' });
    }, theme);
    await page.evaluate(() => {
      qa.history = [{ id: 42, path: 'C:/Videos/ToolKnit-2026-12-14_10-30-00-123.mp4',
        savedAtMs: 1797244200000, durationMs: 65000, operationId: `op-${'a'.repeat(32)}` }];
    });
    await tab(page, 'history');
    await page.locator('[data-history-refresh]').click();
    await page.locator('[data-history-list] li').waitFor();
    const beforeFonts = await page.locator('.screen-recording-workbench').evaluate(node => ({
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
      fontsStatus: document.fonts.status,
      pendingFonts: [...document.fonts].filter(face => face.status === 'loading').map(face => face.family)
    }));
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const layout = await page.locator('.screen-recording-workbench').evaluate(node => {
      const bounds = node.getBoundingClientRect();
      const historyItem = document.querySelector('[data-history-list] li');
      const historyListBounds = document.querySelector('[data-history-list]')?.getBoundingClientRect();
      const historyFile = historyItem?.querySelector('.screen-recording-history-file');
      const filename = historyFile?.querySelector('strong');
      const historyButtons = [...(historyItem?.querySelectorAll('.screen-recording-actions button') ?? [])]
        .map(button => {
          const rect = button.getBoundingClientRect();
          const style = getComputedStyle(button);
          return { text: button.textContent.trim(), left: rect.left, right: rect.right, width: rect.width,
            height: rect.height, scrollWidth: button.scrollWidth, clientWidth: button.clientWidth,
            enabled: !button.disabled && button.getAttribute('aria-disabled') !== 'true',
            display: style.display, visibility: style.visibility };
        });
      const overflowing = [node, ...node.querySelectorAll('*')].map(element => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return { element: element.tagName.toLowerCase(), className: typeof element.className === 'string' ? element.className : '',
          text: element.innerText?.trim().slice(0, 100), left: Math.round(rect.left), right: Math.round(rect.right),
          width: Math.round(rect.width), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
          overflowX: style.overflowX, display: style.display, minWidth: style.minWidth,
          font: style.font, whiteSpace: style.whiteSpace };
      }).filter(element => element.right > bounds.right + 1 || element.left < bounds.left - 1
        || element.scrollWidth > element.clientWidth + 1);
      const historyBounds = historyItem?.getBoundingClientRect();
      const filenameBounds = filename?.getBoundingClientRect();
      const filenameStyle = filename ? getComputedStyle(filename) : null;
      return { clientWidth: node.clientWidth, scrollWidth: node.scrollWidth, bounds: { left: bounds.left, right: bounds.right },
        historyList: { left: historyListBounds?.left, right: historyListBounds?.right, width: historyListBounds?.width },
        historyItem: { width: historyBounds?.width, height: historyBounds?.height },
        historyFile: { text: filename?.textContent.trim(), width: historyFile?.clientWidth,
          filenameWidth: filenameBounds?.width, filenameScrollWidth: filename?.scrollWidth,
          filenameHeight: filenameBounds?.height, lineHeight: filenameStyle?.lineHeight,
          wordBreak: filenameStyle?.wordBreak, overflowWrap: filenameStyle?.overflowWrap,
          scrollWidth: historyFile?.scrollWidth },
        historyButtons, readyState: document.readyState, fontsStatus: document.fonts.status,
        fontFaces: [...document.fonts].map(face => ({ family: face.family, status: face.status })), overflowing };
    });
    const evidence = { lang, theme, width, beforeFonts, afterFontsAndLayout: layout };
    await writeFile(path.join(output, `${lang}-${theme}-${width}.json`), JSON.stringify(evidence, null, 2));
    await page.screenshot({ path: path.join(output, `${lang}-${theme}-${width}.png`), fullPage: true });
    assert.ok(layout.scrollWidth <= layout.clientWidth + 1,
      `${lang} ${width}px workbench overflow: ${JSON.stringify(evidence)}`);
    assert.ok(layout.historyFile?.width > 0, `${lang} ${width}px history filename remains visible: ${JSON.stringify(evidence)}`);
    assert.ok(layout.historyItem?.width >= 260 && layout.historyItem?.height < 180,
      `${lang} ${width}px history row remains compact and has usable width: ${JSON.stringify(evidence)}`);
    assert.ok(layout.historyFile?.filenameWidth >= 260 && layout.historyFile?.filenameScrollWidth <= layout.historyFile?.filenameWidth + 1
      && layout.historyFile?.filenameHeight <= 24,
    `${lang} ${width}px filename stays readable in the actual history row: ${JSON.stringify(evidence)}`);
    assert.equal(layout.historyButtons.length, 6, `${lang} ${width}px history row exposes all six actions`);
    assert.ok(layout.historyButtons.every(button => button.enabled && button.visibility === 'visible'
      && button.display !== 'none' && button.width >= 44 && button.height >= 28),
    `${lang} ${width}px history actions remain enabled and usable: ${JSON.stringify(evidence)}`);
    if (lang === 'en' && [700, 1024, 1440].includes(width)) {
      assert.equal(layout.historyButtons.length, 6, `${width}px diagnostic history row exposes all six actions`);
    }
    assert.ok(layout.historyButtons.every(button => button.left >= (layout.historyList.left ?? layout.bounds.left) - 1
      && button.right <= (layout.historyList.right ?? layout.bounds.right) + 1
      && button.scrollWidth <= button.clientWidth + 1),
    `${lang} ${width}px history actions fit and remain readable: ${JSON.stringify(evidence)}`);
    for (const selector of ['[data-rec-source]', '[data-rec-refresh]',
      '[data-rec-preview-source]', '[data-rec-choose]', '[data-rec-container]', '[data-rec-start]',
      '[data-rec-preflight]', '[data-rec-profile-list]', '[data-rec-profile-save]']) {
      await tab(page, /container|preflight|profile/.test(selector) ? 'advanced' : 'settings');
      const control = page.locator(selector);
      assert.equal(await control.isVisible(), true, `${lang} ${selector} is visible`);
      if (selector !== '[data-rec-profile-save]' && await control.evaluate(node => node.matches('button, select, input'))) {
        assert.equal(await control.isEnabled(), true, `${lang} ${selector} is enabled`);
      }
    }
    await page.close();
  }
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ results, errors }, null, 2));
  for (const result of results) console.log(`${result.passed ? 'PASS' : 'FAIL'} ${result.lang}: ${result.name}${result.error ? ': ' + result.error : ''}`);
  console.log(`Evidence: ${output}`);
  assert.deepEqual(errors, [], 'no browser exceptions');
  assert.equal(results.filter(result => !result.passed).length, 0, 'recording setup regressions');
} finally {
  await browser.close();
  await server.close();
}
