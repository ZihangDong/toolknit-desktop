import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { reportFeatureFailure } from '../src/platform/feature-diagnostics.js';
import { action } from '../src/features/workbench/ui.js';
import { registerNativeVideoDrop } from '../src/features/video-tools/shared.js';

const events = [];
globalThis.window = { __toolknitFrontendDiagnostics: { report(kind, context) { events.push({ kind, context }); return true; } } };
const privateError = Object.assign(new Error('SECRET API URL /private/customer.txt'), {
  diagnostics: { apiKey: 'SECRET KEY', content: 'SECRET CUSTOMER' }
});
class ProviderError extends Error {}
class LayoutError extends Error {}
const common = { reportFeatureFailure, AiProviderError: ProviderError, copy: key => key, t: key => key,
  AiDocLayoutError: LayoutError, AiTableDataError: LayoutError, AiPolishError: LayoutError, AiTranslateError: LayoutError };
for (const tool of ['ai-polish', 'ai-translate', 'ai-document', 'ai-table']) {
  const source = (await readFile(new URL(`../src/features/${tool}/tool.js`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  let timedOut = false;
  const signal = { aborted: false };
  const messages = [];
  const context = { ...common, alert: message => messages.push(message), addChatMessage: (_role, message) => messages.push(message) };
  let handle;
  if (tool === 'ai-polish' || tool === 'ai-translate') {
    const start = source.indexOf('  function reportRequestError(');
    const end = source.indexOf('\n  async function ', start);
    handle = vm.runInNewContext(`${source.slice(start, end)}\nreportRequestError`, context);
  } else {
    const marker = '    } catch (error) {\n      if (!isCurrent(owner, request.id)) return;';
    const start = source.indexOf(marker);
    const bodyStart = start + '    } catch (error) {\n'.length;
    const end = source.indexOf('\n    } finally {', start);
    assert.ok(start >= 0 && end > bodyStart);
    Object.assign(context, { request: { id: 1, signal, timedOut: () => timedOut }, owner: {}, isCurrent: () => true });
    handle = vm.runInNewContext(`error => {${source.slice(bodyStart, end)}\n}`, context);
  }
  const run = error => handle(error, { signal }, timedOut, 'Analysis');
  events.length = 0;
  signal.aborted = true;
  run(Object.assign(new Error('SECRET cancelled'), { name: 'AbortError' }));
  assert.equal(events.length, 0, `${tool} user cancellation must not report failure`);
  assert.equal(messages.length, 0, `${tool} cancellation UI remains quiet`);
  timedOut = true;
  run(Object.assign(new Error('SECRET timeout'), { name: 'AbortError' }));
  assert.equal(events.length, 1, `${tool} deadline must remain diagnosable even with AbortError`);
  assert.equal(events[0].context.code, `${tool}:request-timeout`);
  assert.equal(messages.length, 1, `${tool} retains timeout UI`);
  signal.aborted = false; timedOut = false;
  events.length = 0;
  run(privateError);
  assert.equal(events.length, 1);
  assert.ok(!JSON.stringify(events).includes('SECRET'));
  assert.ok(!JSON.stringify(events).includes('private'));
  if (tool === 'ai-document' || tool === 'ai-table') {
    const start = source.indexOf('      let parsed;');
    const end = source.indexOf('\n      if (parsed.ready === false', start);
    const parse = vm.runInNewContext(`json => {${source.slice(start, end)}\nreturn parsed;}`, context);
    events.length = 0;
    assert.equal(parse('{"ready":true,"text":"first\nsecond"}').ready, true);
    assert.equal(events.length, 0, `${tool} successful JSON recovery must not report failure`);
    assert.equal(parse('{"ready":'), undefined);
    assert.equal(events.length, 1, `${tool} unrecoverable JSON reports one failure`);
    assert.equal(events[0].context.stage, 'ai-response-parse');
  }
}

globalThis.document = { createElement: () => new EventTarget() };
events.length = 0;
const button = action('SECRET customer title', () => { throw privateError; });
button.dispatchEvent(new Event('click'));
await new Promise(resolve => setImmediate(resolve));
assert.equal(events.length, 1);
assert.equal(events[0].context.tool, 'workbench');
assert.equal(events[0].context.stage, 'action');
assert.ok(!JSON.stringify(events).includes('SECRET'));
events.length = 0;
const unlisten = await registerNativeVideoDrop({ isTauri: false });
assert.equal(typeof unlisten, 'function');
assert.equal(events.length, 0, 'browser native-drop capability check remains a normal fallback');
console.log('PASS: four AI cancellation/deadline handlers, private error redaction, recovered/unrecoverable JSON, workbench async rejection and browser capability fallback');
