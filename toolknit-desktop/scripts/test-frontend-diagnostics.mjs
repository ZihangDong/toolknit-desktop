import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import viteConfig from '../vite.config.js';
import { installFrontendDiagnostics, createFrontendDiagnostics, reportFrontendFailure } from '../src/platform/frontend-diagnostics.js';
import { createLazyToolRegistry } from '../src/app/lazy-tool-registry.js';
import { createStartupRuntime } from '../src/app/startup-runtime.js';
import { reportFeatureFailure } from '../src/platform/feature-diagnostics.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const privateMessage = 'C:\\private\\document.pdf token=secret https://private.example/item';
function event(type, properties = {}) {
  const result = new Event(type);
  for (const [name, value] of Object.entries(properties)) Object.defineProperty(result, name, { value });
  return result;
}
function monitor(options = {}) {
  const view = new EventTarget();
  const records = [];
  let time = 10000;
  const invoke = (command, args) => { assert.equal(command, 'record_tool_failure'); records.push(args); };
  const setup = { view, invoke, isDesktop: () => true, now: () => time,
    createId: () => `tk-${webcrypto.randomUUID()}`, ...options };
  const dispose = installFrontendDiagnostics(setup);
  return { view, records, setup, dispose, advance: ms => { time += ms; } };
}

{
  const state = monitor();
  assert.equal(installFrontendDiagnostics(state.setup), state.dispose, 'installation is idempotent');
  state.view.dispatchEvent(event('error', { error: new Error(privateMessage), filename: privateMessage }));
  state.view.dispatchEvent(event('error', { error: new Error('duplicate') }));
  state.view.dispatchEvent(event('unhandledrejection', { reason: new Error(privateMessage) }));
  state.view.dispatchEvent(event('error', { target: { tagName: 'SCRIPT', src: privateMessage } }));
  state.view.dispatchEvent(event('error', { target: { tagName: 'LINK', href: privateMessage } }));
  state.view.dispatchEvent(event('error', { target: { tagName: 'IMG', src: privateMessage } }));
  state.view.dispatchEvent(event('error', { target: { tagName: 'VIDEO', src: privateMessage } }));
  await tick();
  assert.deepEqual(state.records.map(row => row.codes.at(-1)), [
    'TK-FRONTEND-001', 'TK-FRONTEND-002', 'TK-FRONTEND-003', 'TK-FRONTEND-003'
  ]);
  assert.deepEqual(state.records.map(row => row.action), ['runtime', 'promise', 'script-resource', 'style-resource']);
  for (const row of state.records) {
    assert.equal(row.operation, 'frontend');
    assert.equal(row.outcome, 'rejected');
    assert.match(row.incidentId, /^tk-[a-f0-9-]{36}$/);
    assert.equal(row.durationMs, 0);
    assert.deepEqual(Object.keys(row).sort(), ['action', 'codes', 'durationMs', 'incidentId', 'operation', 'outcome']);
  }
  assert.doesNotMatch(JSON.stringify(state.records), /private|secret|document|https/);
  state.advance(4999);
  state.view.dispatchEvent(event('error', { error: new Error('duplicate') }));
  await tick();
  assert.equal(state.records.length, 4);
  state.advance(1);
  state.view.dispatchEvent(event('error', { error: new Error('duplicate') }));
  await tick();
  assert.equal(state.records.length, 5, 'a repeated incident can be recorded after five seconds');
  assert.notEqual(state.records[0].incidentId, state.records[4].incidentId);
  state.view.dispatchEvent(new Event('pagehide'));
  state.view.dispatchEvent(event('error'));
  reportFrontendFailure('open', { stage: 'open', tool: 'pdf-editor' });
  await tick();
  assert.equal(state.records.length, 5, 'pagehide removes listeners and stops explicit reports');
  assert.equal(state.view.__toolknitFrontendDiagnostics, undefined);
  state.dispose();
  const again = installFrontendDiagnostics(state.setup);
  state.view.dispatchEvent(event('error'));
  await tick();
  assert.equal(state.records.length, 6, 'a disposed page can install again');
  again();
}

{
  const state = monitor();
  state.view.dispatchEvent(event('error', { error: new TypeError(privateMessage), lineno: 425, colno: 17, filename: privateMessage }));
  state.view.dispatchEvent(event('error', { error: new TypeError(privateMessage), lineno: 426, colno: 17 }));
  state.view.dispatchEvent(event('error', { error: new RangeError(privateMessage), lineno: -1, colno: Infinity }));
  state.view.dispatchEvent(event('error', { error: { name: privateMessage }, lineno: 22, colno: 9 }));
  state.view.dispatchEvent(event('error', { error: new SyntaxError(privateMessage), lineno: 10000001, colno: 1000001 }));
  state.view.dispatchEvent(event('error', { error: new ReferenceError(privateMessage), lineno: '123', colno: 1.5 }));
  state.view.dispatchEvent(event('error', { error: new URIError(privateMessage), lineno: 10000000, colno: 1000000 }));
  state.view.dispatchEvent(event('unhandledrejection', { reason: new TypeError(privateMessage) }));
  state.view.dispatchEvent(event('unhandledrejection', { reason: { name: privateMessage } }));
  await tick();
  assert.deepEqual(state.records.map(row => row.codes[0]), [
    'js-runtime:type-error:line_425:column_17', 'js-runtime:type-error:line_426:column_17',
    'js-runtime:range-error', 'TK-FRONTEND-001', 'js-runtime:syntax-error', 'js-runtime:reference-error',
    'js-runtime:uri-error:line_10000000:column_1000000', 'js-promise:type-error', 'TK-FRONTEND-002'
  ]);
  assert.ok(state.records.every(row => row.codes.some(code => /^TK-FRONTEND-00[12]$/.test(code))));
  assert.doesNotMatch(JSON.stringify(state.records), /private|secret|https/);
  state.dispose();
}

{
  const state = monitor();
  for (const reason of [{ name: 'AbortError' }, { code: 'CANCELLED' }]) {
    state.view.dispatchEvent(event('unhandledrejection', { reason }));
  }
  reportFrontendFailure('initialize', { stage: 'icons', tool: 'pdf-editor', error: privateMessage });
  reportFrontendFailure('open', { stage: privateMessage, tool: privateMessage });
  reportFrontendFailure('close', { stage: 'a'.repeat(64), tool: 'b'.repeat(64) });
  reportFrontendFailure('toString');
  await tick();
  assert.deepEqual(state.records.map(row => row.codes[0]), ['TK-FRONTEND-004', 'TK-FRONTEND-005', 'TK-FRONTEND-006']);
  assert.equal(state.records[1].action, 'unknown:unknown');
  assert.equal(state.records[2].action.length, 97);
  assert.ok(state.records.every(row => /^[a-zA-Z0-9_:-]{1,100}$/.test(row.action)));
  assert.doesNotMatch(JSON.stringify(state.records), /private|secret/);
  state.dispose();
}

{
  const state = monitor();
  for (let index = 0; index < 101; index++) reportFrontendFailure('open', { stage: `tool-${index}` });
  reportFrontendFailure('open', { stage: 'tool-0' });
  await tick();
  assert.equal(state.records.length, 102, 'dedup cache is bounded and evicts the oldest entry');
  state.dispose();
}

{
  const consoleRows = [];
  const web = monitor({ isDesktop: () => false, logger: { error: value => consoleRows.push(value) } });
  web.view.dispatchEvent(event('error'));
  reportFrontendFailure('module');
  await tick();
  assert.equal(web.records.length, 0, 'browser preview never writes native diagnostics');
  assert.deepEqual(consoleRows, ['error_id=TK-FRONTEND-001 operation=frontend stage=runtime action=runtime',
    'error_id=TK-FRONTEND-003 operation=frontend stage=module action=module']);
  web.dispose();
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    for (const invoke of [() => { throw new Error(privateMessage); }, () => Promise.reject(new Error(privateMessage))]) {
      const state = monitor({ invoke });
      state.view.dispatchEvent(event('error'));
      reportFrontendFailure('module');
      await tick(); await tick();
      state.dispose();
    }
    for (const source of ['now', 'createId', 'isDesktop']) {
      const state = monitor({ [source]: () => { throw new Error(privateMessage); } });
      state.view.dispatchEvent(event('error'));
      reportFrontendFailure('open');
      await tick();
      assert.equal(state.records.length, 0, `failed ${source} must not escape global listeners`);
      state.dispose();
    }
    assert.deepEqual(unhandled, [], 'diagnostic failures never recursively become unhandled rejections');
  } finally { process.off('unhandledRejection', onUnhandled); }
}

{
  const state = monitor();
  reportFeatureFailure('ai-document', 'generate', { code: 'timeout', message: privateMessage, diagnostics: { raw: privateMessage } });
  reportFeatureFailure('ai-document', 'generate', { code: 'timeout', message: privateMessage });
  reportFeatureFailure('ai-document', 'generate', { code: 'network_error', message: privateMessage });
  reportFeatureFailure('ai-document', 'generate', { code: 'http_error', status: 401, message: privateMessage });
  reportFeatureFailure('ai-document', 'generate', { code: 'http_error', status: 429, message: privateMessage });
  reportFeatureFailure('ai-document', 'generate', { code: 'http_error', status: privateMessage, message: privateMessage });
  reportFeatureFailure('pdf-editor', 'save', new Error('pdf-editor:write-failed'));
  reportFeatureFailure('recording', 'start', { code: 'TK-REC-002', message: privateMessage });
  reportFeatureFailure('application', 'preferences', { code: 'STORAGE_FAILED', message: privateMessage });
  reportFeatureFailure(privateMessage, privateMessage, { code: privateMessage, message: privateMessage });
  for (const error of [{ name: 'AbortError' }, { code: 'CANCELLED' }, { code: 'aborted' }, 'cancelled', new Error('screen-recording:cancelled')]) {
    reportFeatureFailure('cancelled-tool', 'start', error);
  }
  await tick();
  assert.equal(state.records.length, 9, 'operation deduplication includes the safe detail code and ignores cancellations');
  assert.deepEqual(state.records.map(row => row.codes), [
    ['ai-provider:timeout', 'TK-FRONTEND-009'], ['ai-provider:network_error', 'TK-FRONTEND-009'],
    ['ai-provider:http_error:401', 'TK-FRONTEND-009'], ['ai-provider:http_error:429', 'TK-FRONTEND-009'],
    ['ai-provider:http_error', 'TK-FRONTEND-009'],
    ['pdf-editor:write-failed', 'TK-FRONTEND-009'], ['TK-REC-002', 'TK-FRONTEND-009'],
    ['STORAGE_FAILED', 'TK-FRONTEND-009'], ['TK-FRONTEND-009']
  ]);
  assert.equal(state.records.at(-1).action, 'unknown:unknown');
  assert.doesNotMatch(JSON.stringify(state.records), /private|secret|document\.pdf|https/);
  state.dispose();

  const rows = [];
  const originalWarn = console.warn;
  console.warn = line => rows.push(line);
  try {
    reportFeatureFailure('pdf-editor', 'save', new Error(privateMessage));
    reportFeatureFailure('ai-document', 'generate', { code: 'timeout' });
    reportFeatureFailure('ai-document', 'generate', { code: 'an_untrusted_lowercase_value' });
  } finally { console.warn = originalWarn; }
  assert.deepEqual(rows, [
    'error_id=TK-FRONTEND-009 operation=frontend stage=save tool=pdf-editor',
    'error_id=TK-FRONTEND-009 operation=frontend stage=generate tool=ai-document code=ai-provider:timeout',
    'error_id=TK-FRONTEND-009 operation=frontend stage=generate tool=ai-document'
  ]);
  const browserRows = [];
  const browser = monitor({ isDesktop: () => false, logger: { warn: line => browserRows.push(line) } });
  reportFeatureFailure('pdf-editor', 'save', new Error('pdf-editor:write-failed'));
  await tick();
  assert.equal(browserRows.length, 1, 'installed browser monitor handles each failure once');
  assert.match(browserRows[0], /stage=save tool=pdf-editor action=save:pdf-editor code=pdf-editor:write-failed/);
  browser.dispose();
}

function lazyFixture(spec, options = {}) {
  const root = new EventTarget();
  root.getElementById = () => ({ id: 'test-overlay' });
  root.querySelectorAll = () => [];
  const errors = [];
  const registry = createLazyToolRegistry({ root,
    specs: { sample: { overlayId: 'test-overlay', init: 'initTool', ...spec } },
    onError: error => errors.push(error), ...options });
  return { root, registry, errors };
}
{
  const state = monitor();
  const failure = new Error(privateMessage);
  const cases = [
    { spec: { load: () => { throw failure; } }, code: 'TK-FRONTEND-003', action: 'module:sample' },
    { spec: { load: () => ({ initTool() { throw failure; } }) }, code: 'TK-FRONTEND-004', action: 'initialize:sample' },
    { spec: { load: () => ({ initTool: () => ({ open() { throw failure; } }) }) }, code: 'TK-FRONTEND-005', action: 'open:sample' },
    { spec: { load: () => ({ initTool: () => ({ open() {} }) }) }, options: { beforeOpen() { throw failure; } }, code: 'TK-FRONTEND-005', action: 'open:sample' }
  ];
  for (const row of cases) {
    state.advance(5000);
    const fixture = lazyFixture(row.spec, row.options);
    assert.equal(await fixture.registry.open('sample'), null);
    assert.equal(fixture.errors[0], failure, 'the original error still reaches feature error UI');
    await tick();
    assert.equal(state.records.at(-1).codes[0], row.code);
    assert.equal(state.records.at(-1).action, row.action);
    await fixture.registry.dispose();
  }
  const template = lazyFixture({ load() {}, markup() { throw failure; } });
  template.root.getElementById = () => null;
  await template.registry.open('sample');
  await tick();
  assert.equal(state.records.at(-1).action, 'template:sample');
  assert.equal(state.records.at(-1).codes[0], 'TK-FRONTEND-003');
  await template.registry.dispose();
  const icons = lazyFixture({ load: () => ({ initTool: () => ({ open() {} }) }) }, { refreshIcons() { throw failure; } });
  assert.ok(await icons.registry.open('sample'), 'icon refresh failure cannot prevent opening');
  await tick();
  assert.equal(state.records.at(-1).action, 'icons:sample');
  assert.equal(state.records.at(-1).codes[0], 'TK-FRONTEND-004');
  await icons.registry.dispose();
  const close = lazyFixture({ load: () => ({ initTool: () => ({ open() {}, close() { throw failure; }, dispose() { throw failure; } }) }) });
  await close.registry.open('sample');
  await close.registry.closeActive();
  await tick();
  assert.equal(state.records.at(-1).action, 'close:sample');
  assert.equal(state.records.at(-1).codes[0], 'TK-FRONTEND-006');
  await close.registry.dispose();
  assert.equal(close.errors.length, 3, 'close and dispose recovery both retain error callbacks');
  assert.doesNotMatch(JSON.stringify(state.records), /private|secret/);
  state.dispose();
}
{
  const state = monitor();
  let rejectLoad;
  let attempts = 0;
  const firstLoad = new Promise((resolve, reject) => { rejectLoad = reject; });
  const fixture = lazyFixture({ load: () => ++attempts === 1 ? firstLoad : { initTool: () => ({ open() {} }) } });
  const first = fixture.registry.open('sample');
  await tick();
  const second = fixture.registry.open('sample');
  await tick();
  rejectLoad(new Error(privateMessage));
  assert.deepEqual(await Promise.all([first, second]), [null, null]);
  await tick();
  assert.equal(fixture.errors.length, 1, 'a shared pending module failure reports once');
  assert.equal(state.records.length, 1);
  assert.ok(await fixture.registry.open('sample'), 'failed module loads can retry');
  assert.equal(attempts, 2);
  await fixture.registry.dispose();
  state.dispose();
}

function startupFixture(options = {}) {
  const documentRef = new EventTarget();
  const windowRef = new EventTarget();
  windowRef.clearTimeout = clearTimeout;
  windowRef.getComputedStyle = () => ({ opacity: '1' });
  documentRef.documentElement = { dataset: { tkStartup: 'loading' } };
  documentRef.body = { setAttribute() {}, removeAttribute() {} };
  documentRef.fonts = { ready: Promise.resolve() };
  const mask = { style: {}, remove() { this.removed = true; } };
  const app = { inert: false, getBoundingClientRect: () => ({ width: 100, height: 100 }),
    querySelectorAll: () => [{ getBoundingClientRect: () => ({ width: 20, height: 20 }),
      decode: () => Promise.reject(new Error(privateMessage)) }] };
  documentRef.getElementById = () => mask;
  documentRef.querySelector = () => app;
  const runtime = createStartupRuntime({ documentRef, windowRef, revealMs: 1, timeoutMs: 100, ...options });
  return { documentRef, windowRef, mask, app, runtime };
}
{
  const state = monitor();
  const resource = startupFixture({ fontsReady: Promise.reject(new Error(privateMessage)),
    backgroundReady: Promise.reject(new Error(privateMessage)) });
  await resource.runtime.ready;
  await tick();
  assert.equal(resource.mask.removed, true);
  assert.equal(resource.app.inert, false);
  assert.deepEqual(state.records.map(row => row.action), ['fonts', 'background', 'images']);
  assert.ok(state.records.every(row => row.codes[0] === 'TK-FRONTEND-007'));
  const timeout = startupFixture({ fontsReady: new Promise(() => {}), timeoutMs: 5,
    onTimeout() { throw new Error(privateMessage); } });
  await timeout.runtime.ready;
  await tick();
  assert.equal(timeout.mask.removed, true, 'even a broken timeout callback releases startup cover');
  assert.deepEqual(state.records.slice(-2).map(row => [row.codes[0], row.action]), [
    ['TK-FRONTEND-008', 'resource-deadline'], ['TK-FRONTEND-007', 'timeout-handler']
  ]);
  state.dispose();
}

{
  const config = await viteConfig({ mode: 'production' });
  const bootstrap = config.plugins.find(plugin => plugin.name === 'toolknit-frontend-diagnostics-bootstrap');
  assert.equal(bootstrap.transformIndexHtml.order, 'pre');
  for (const name of ['index.html', 'screenshot.html', 'file-search.html', 'recording-toolbar.html']) {
    const html = await readFile(new URL(`../${name}`, import.meta.url), 'utf8');
    const transformed = bootstrap.transformIndexHtml.handler(html);
    const script = transformed.match(/<script data-tk-frontend-diagnostics-bootstrap>([\s\S]*?)<\/script>/)?.[1];
    assert.ok(script, `${name} contains early diagnostic bootstrap`);
    assert.ok(transformed.indexOf('data-tk-frontend-diagnostics-bootstrap') < transformed.indexOf('</head>'));
    const view = new EventTarget();
    const records = [];
    view.__TAURI_INTERNALS__ = { invoke: (command, args) => records.push({ command, args }) };
    const context = { window: view, crypto: webcrypto };
    vm.runInNewContext(script, context);
    view.dispatchEvent(event('error', { target: { tagName: 'SCRIPT', src: privateMessage } }));
    await tick();
    assert.equal(records[0].args.codes[0], 'TK-FRONTEND-003', `${name} records before any application module runs`);
    assert.equal(createFrontendDiagnostics({ view, invoke() {} }), view.__toolknitFrontendDiagnostics);
    if (name === 'index.html') {
      const startup = html.match(/<script data-tk-theme-bootstrap>([\s\S]*?)<\/script>/)?.[1];
      const timers = [];
      view.location = { search: '' };
      view.setTimeout = (callback, delay) => { timers.push({ callback, delay }); return timers.length; };
      vm.runInNewContext(startup, { ...context, URLSearchParams,
        document: { documentElement: { dataset: {} } } });
      assert.equal(timers[0].delay, 15000);
      timers[0].callback();
      await tick();
      assert.equal(records.at(-1).args.codes[0], 'TK-FRONTEND-008');
      assert.equal(records.at(-1).args.action, 'bootstrap-watchdog');
    }
    view.__toolknitFrontendDiagnostics.dispose();
  }
}

console.log('Frontend diagnostics passed: global errors, deduplication, safe fields, logger failure isolation, lazy lifecycle, startup recovery and four independent HTML bootstraps.');
