import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createServer } from 'vite';
import { pdfjsAssets } from './lib/pdfjs-assets.mjs';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
  ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const runRoot = path.resolve('tmp/test-runs');
await mkdir(runRoot, { recursive: true });
const run = await mkdtemp(path.join(runRoot, 'session-file-picker-'));
process.env.TEMP = run;
process.env.TMP = run;

const server = await createServer({
  configFile: false,
  plugins: [pdfjsAssets()],
  cacheDir: path.join(run, 'vite-cache'),
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: ['jszip'] }
});

const imageCases = [
  ['imageConvert', 'initImageConvertTool', 'convert_image_batch'],
  ['imageCompress', 'initImageCompressTool', 'compress_image_batch']
].map(([id, initializer, commandToStart]) => ({
  module: 'image-batch/tool.js', initializer, id, button: `#${id}Cta`,
  target: `#${id}Files`, extension: 'png', multiple: true,
  progressEvent: 'convert-task-progress', start: `#${id}ProcessBtn`, commandToStart, argument: 'inputPaths'
}));
const pptCases = [
  ['pptToPdf', 'ppt-render/tool.js', 'initPptToPdfTool'],
  ['pptToImage', 'ppt-render/tool.js', 'initPptToImageTool'],
  ['pptImages', 'ppt-images/tool.js', 'initPptImagesTool'],
  ['pptCompress', 'ppt-workflows/tool.js', 'initPptCompressTool'],
  ['pptText', 'ppt-workflows/tool.js', 'initPptTextTool']
].map(([id, module, initializer]) => ({
  module, initializer, id, button: `#${id}Cta`, extension: 'pptx', command: 'read_file_binary_limited'
}));
const videoConversion = {
  module: 'video-tools/convert-controller.js', template: 'video-tools', initializer: 'createVideoConvertController',
  id: 'videoConvert', button: '#videoConvertCta', target: '#videoConvertFiles', extension: 'mp4', multiple: true,
  progressEvent: 'convert-task-progress', start: '#videoConvertProcessBtn', commandToStart: 'convert_video_batch', argument: 'inputPaths'
};
const gifConversion = {
  module: 'video-tools/gif-controller.js', template: 'video-tools', initializer: 'createVideoGifController',
  id: 'videoGif', button: '[data-video-pick="gif"]', target: '#videoGifName',
  extension: 'mp4', command: 'probe_video',
  progressEvent: 'video-gif-progress', start: '#videoGifExport', commandToStart: 'extract_video_gif', argument: 'inputPath'
};
const frameExport = {
  module: 'video-tools/frame-controller.js', template: 'video-tools', initializer: 'createVideoFrameController',
  id: 'videoFrame', button: '[data-video-pick="frame"]', target: '#videoFrameName',
  extension: 'mp4', command: 'probe_video',
  progressEvent: 'video-frame-progress', start: '#videoFrameExport', commandToStart: 'extract_video_frame', argument: 'inputPath'
};
const audioConversion = {
  module: 'audio-convert/tool.js', initializer: 'initAudioConvertTool',
  id: 'audioConvert', button: '[data-audio-convert-action="choose"]', target: '[data-audio-convert-files]',
  extension: 'wav', multiple: true, command: 'get_file_size',
  progressEvent: 'convert-task-progress', start: '[data-audio-convert-action="start"]', commandToStart: 'convert_audio_batch', argument: 'inputPaths'
};
const audioExtraction = {
  module: 'audio-extract/tool.js', initializer: 'initAudioExtractTool',
  id: 'audioExtract', button: '[data-audio-extract-action="choose"]', target: '[data-audio-extract-file-name]',
  extension: 'mp4', command: 'probe_video',
  progressEvent: 'audio-extract-progress', start: '[data-audio-extract-action="start"]', commandToStart: 'extract_audio', argument: 'inputPath'
};
const exportCases = [...imageCases, videoConversion, gifConversion, frameExport, audioConversion, audioExtraction];
const draftCases = [
  ['OutlineImportBtn', 'OutlineStatus', 'json', false],
  ['AssetPickBtn', 'AssetList', 'png', true]
].map(([button, target, extension, multiple]) => ({
  module: 'ppt-draft/tool.js', initializer: 'initPptDraftTool', id: 'pptDraft',
  button: `#pptDraft${button}`, target: `#pptDraft${target}`, extension, multiple, command: 'read_file_binary_limited'
}));
const audioCases = [
  ['audioClip', 'createAudioClipController', 'clip-controller.js'],
  ['bpmDetect', 'createBpmDetectController', 'bpm-controller.js']
].map(([id, initializer, controller]) => ({
  module: `audio-tools/${controller}`, initializer, template: 'audio-tools', id,
  button: `#${id}Cta`, extension: 'wav', command: 'read_file_binary_limited'
}));

async function initialize(browser, spec, isTauri = true) {
  const page = await browser.newPage();
  try {
    await page.route('**/__session_file_picker.html', route => route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html data-tk-auxiliary><body></body></html>'
    }));
    await page.goto(new URL('__session_file_picker.html', server.resolvedUrls.local[0]).href);
    await page.evaluate(async ({ spec, isTauri }) => {
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j/bIAAAAASUVORK5CYII='), value => value.charCodeAt(0));
      const outline = new TextEncoder().encode(JSON.stringify({
        ready: true, title: 'Fixture outline', request: { prompt: 'Fixture outline' },
        slides: [
          { title: 'Introduction', layout: 'cover', bullets: ['One'] },
          { title: 'Body', layout: 'bullets', bullets: ['Two'] },
          { title: 'Summary', layout: 'bullets', bullets: ['Three'] }
        ]
      }));
      const mock = window.mock = { calls: [], dialogs: [], subscriptions: [], nativeRuns: [], notifications: [], blockedReads: [] };
      if (isTauri) {
        const tickets = new Set();
        window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
        window.__TAURI_INTERNALS__ = {
          metadata: { currentWebview: { label: 'main' }, currentWindow: { label: 'main' } },
          transformCallback: () => 1,
          invoke(command, args = {}) {
            mock.calls.push({ command, args });
            if (command === 'plugin:dialog|open') {
              return new Promise((resolve, reject) => mock.dialogs.push({ resolve, reject }));
            }
            if (command === 'plugin:event|listen' && args.event === spec.progressEvent) {
              return new Promise(resolve => mock.subscriptions.push(resolve));
            }
            if (command === 'prepare_conversion') {
              if (!args.taskId || tickets.has(args.taskId)) return Promise.reject(new Error('Invalid conversion ticket'));
              tickets.add(args.taskId);
              return Promise.resolve(true);
            }
            if (command === 'cancel_convert') return Promise.resolve(tickets.has(args.taskId));
            if (command === 'release_conversion') return Promise.resolve(tickets.delete(args.taskId));
            if (command === spec.commandToStart) {
              if (!tickets.has(args.taskId)) return Promise.reject(new Error('Unregistered conversion'));
              return new Promise(resolve => mock.nativeRuns.push(resolve));
            }
            if (command === 'probe_video') {
              return Promise.resolve({
                duration: 4, width: 640, height: 360, frame_rate: 30, file_size: 64,
                audio_tracks: [{ index: 0, codec: 'aac', channels: 2 }]
              });
            }
            if (command === 'get_file_size') return Promise.resolve(64);
            if (command === 'read_file_binary_limited') {
              const bytes = args.path.endsWith('.json') ? outline : png;
              if (args.path.includes('delayed-')) return new Promise(resolve => mock.blockedReads.push(() => resolve(bytes)));
              return Promise.resolve(bytes);
            }
            return Promise.resolve(1);
          }
        };
      }
      if (spec.template) {
        document.body.innerHTML = (await import('/src/features/' + spec.template + '/template.html?raw')).default;
      } else {
        const overlay = document.createElement('section');
        overlay.id = spec.id + 'Overlay';
        document.body.append(overlay);
      }
      const module = await import('/src/features/' + spec.module);
      window.controller = module[spec.initializer]({
        overlay: document.getElementById(spec.id + 'Overlay'),
        isTauri,
        t: key => key,
        getOutputDir: async () => 'C:/fixtures/output',
        onLangChange: () => () => {},
        notify: value => mock.notifications.push(String(value))
      });
      await window.controller.open();
    }, { spec, isTauri });
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
}

const click = (page, selector) => page.locator(selector).evaluate(node => node.click());
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const reopen = page => page.evaluate(async () => {
  window.controller.close();
  await window.controller.open();
});
const waitForDialogs = (page, count) => page.waitForFunction(count => window.mock.dialogs.length >= count, count);
const dialogCount = page => page.evaluate(() => window.mock.dialogs.length);
const response = (spec, name) => {
  const path = `C:/fixtures/${name}.${spec.extension}`;
  return spec.multiple ? [path] : path;
};
const resolveDialog = (page, index, value) => page.evaluate(({ index, value }) => window.mock.dialogs[index].resolve(value), { index, value });

async function assertNativeSelection(browser, spec) {
  const page = await initialize(browser, spec);
  try {
    await page.locator(spec.button).evaluate(node => { node.click(); node.click(); });
    await waitForDialogs(page, 1);
    await settle(page);
    assert.equal(await dialogCount(page), 1, `${spec.button} should open one picker`);
    await reopen(page);
    await click(page, spec.button);
    await waitForDialogs(page, 2);
    await resolveDialog(page, 0, response(spec, 'old-selection'));
    await settle(page);
    await click(page, spec.button);
    await settle(page);
    assert.equal(await dialogCount(page), 2, 'The stale result must keep the current picker locked');
    assert.equal(await page.evaluate(() => window.mock.calls.some(({ args }) =>
      String(args.path || args.inputPath || '').includes('old-selection'))), false);
    if (spec.target) assert.doesNotMatch(await page.locator(spec.target).textContent(), /old-selection/);

    await resolveDialog(page, 1, null);
    await settle(page);
    await click(page, spec.button);
    await waitForDialogs(page, 3);
    await page.evaluate(() => window.mock.dialogs[2].reject(new Error('mock dialog failure')));
    await settle(page);
    await click(page, spec.button);
    await waitForDialogs(page, 4);
    await resolveDialog(page, 3, response(spec, 'new-selection'));
    if (spec.target) {
      await page.waitForFunction(({ target }) => document.querySelector(target)?.textContent.includes('new-selection'), spec);
    } else {
      await page.waitForFunction(({ command }) => window.mock.calls.some(call => call.command === command
        && String(call.args.path || call.args.inputPath || '').includes('new-selection')), spec);
    }
    console.log(`Verified selection lifecycle for ${spec.button}`);
  } finally {
    await page.close();
  }
}

async function assertDraftRead(browser, spec) {
  const page = await initialize(browser, spec);
  try {
    await click(page, spec.button);
    await waitForDialogs(page, 1);
    await resolveDialog(page, 0, response(spec, 'delayed-selection'));
    await page.waitForFunction(() => window.mock.blockedReads.length > 0);
    await reopen(page);
    await page.evaluate(() => window.mock.blockedReads[0]());
    await settle(page);
    assert.doesNotMatch(await page.locator(spec.target).textContent(), /delayed-selection/);
    if (spec.extension === 'json') {
      assert.notEqual(await page.locator('#pptDraftPrompt').inputValue(), 'Fixture outline');
    }
  } finally {
    await page.close();
  }
}

async function assertLateConversion(browser, spec) {
  const page = await initialize(browser, spec);
  try {
    const queue = async name => {
      const count = await dialogCount(page);
      await click(page, spec.button);
      await waitForDialogs(page, count + 1);
      await resolveDialog(page, count, response(spec, name));
      await page.waitForFunction(({ selector, name }) => document.querySelector(selector)?.textContent.includes(name),
        { selector: spec.target, name });
      await page.waitForFunction(selector => document.querySelector(selector)?.disabled === false, spec.start);
    };
    await queue('old-video');
    await click(page, spec.start);
    await page.waitForFunction(() => window.mock.subscriptions.length === 1);
    await reopen(page);
    await page.evaluate(() => window.mock.subscriptions[0](41));
    await page.waitForFunction(() => window.mock.calls.some(call =>
      call.command === 'plugin:event|unlisten' && call.args.eventId === 41));
    assert.equal(await page.evaluate(() => window.mock.nativeRuns.length), 0);
    assert.equal(await page.evaluate(() => window.mock.calls.some(call => call.command === 'cancel_convert')), false);

    await queue('new-video');
    await click(page, spec.start);
    await page.waitForFunction(() => window.mock.subscriptions.length === 2);
    await page.evaluate(() => window.mock.subscriptions[1](42));
    await page.waitForFunction(() => window.mock.nativeRuns.length === 1);
    const value = await page.evaluate(({ commandToStart, argument }) =>
      window.mock.calls.find(call => call.command === commandToStart).args[argument], spec);
    assert.equal(String(value), `C:/fixtures/new-video.${spec.extension}`);
    await reopen(page);
    await page.waitForFunction(() => window.mock.calls.some(call => call.command === 'cancel_convert'));
    await queue('retry-after-cancel');
    await click(page, spec.start);
    await page.waitForFunction(() => window.mock.subscriptions.length === 3);
    await page.evaluate(() => window.mock.subscriptions[2](43));
    await page.waitForFunction(() => window.mock.nativeRuns.length === 2);
    await page.evaluate(() => {
      window.mock.nativeRuns[0]({ success: true, output_path: 'C:/fixtures/old-output' });
      window.mock.nativeRuns[1]({ success: true, output_path: 'C:/fixtures/retry-output' });
    });
    await settle(page);
    const inputs = await page.evaluate(({ commandToStart, argument }) =>
      window.mock.calls.filter(call => call.command === commandToStart).map(call => String(call.args[argument])), spec);
    assert.deepEqual(inputs, [`C:/fixtures/new-video.${spec.extension}`, `C:/fixtures/retry-after-cancel.${spec.extension}`]);
    await page.waitForFunction(() => window.mock.calls.filter(call => call.command === 'release_conversion').length === 2);
    const ids = await page.evaluate(commandToStart => {
      const taskIds = command => window.mock.calls.filter(call => call.command === command).map(call => call.args.taskId);
      return { native: taskIds(commandToStart), prepared: taskIds('prepare_conversion'),
        cancelled: taskIds('cancel_convert'), released: taskIds('release_conversion') };
    }, spec.commandToStart);
    assert.ok(ids.native.every(id => /^[\da-f-]{36}$/.test(id)));
    assert.notEqual(ids.native[0], ids.native[1]);
    assert.deepEqual(ids.prepared, ids.native);
    assert.deepEqual(ids.cancelled, [ids.native[0]]);
    assert.deepEqual(ids.released.sort(), [...ids.native].sort());
    console.log(`Verified late cancellation for ${spec.commandToStart}`);
  } finally {
    await page.close();
  }
}

async function assertBrowserPicker(browser) {
  const page = await initialize(browser, videoConversion, false);
  try {
    const choose = async () => {
      const picker = page.waitForEvent('filechooser');
      await page.locator(videoConversion.button).click();
      return picker;
    };
    const first = await choose();
    await first.element().dispatchEvent('cancel');
    const stale = await choose();
    await reopen(page);
    const current = await choose();
    const file = name => ({ name, mimeType: 'video/mp4', buffer: Buffer.from([1, 2, 3]) });
    await stale.setFiles([file('old-browser.mp4')]);
    await settle(page);
    assert.doesNotMatch(await page.locator(videoConversion.target).textContent(), /old-browser/);
    await current.setFiles([file('new-browser.mp4')]);
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('new-browser.mp4'),
      videoConversion.target);
  } finally {
    await page.close();
  }
}

let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    headless: true,
    ...(process.env.TOOLKNIT_TEST_BROWSER ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER } : {})
  });
  for (const spec of [...exportCases, ...pptCases, ...draftCases, ...audioCases]) {
    await assertNativeSelection(browser, spec);
  }
  for (const spec of draftCases) await assertDraftRead(browser, spec);
  for (const spec of exportCases) await assertLateConversion(browser, spec);
  await assertBrowserPicker(browser);
  console.log('Session file picker browser tests passed');
} finally {
  await browser?.close();
  await server.close();
}
