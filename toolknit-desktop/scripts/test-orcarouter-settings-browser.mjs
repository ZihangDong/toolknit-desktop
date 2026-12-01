import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
  ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const server = await createServer({ configFile: false, logLevel: 'error', server: {
  host: '127.0.0.1', port: 0, hmr: false, watch: { ignored: ['**/tmp/**', '**/src-tauri/**', '**/cli/**'] }
} });
server.middlewares.use('/__orcarouter-settings', (_request, response) => {
  response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><html><body></body></html>');
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__orcarouter-settings`);
  const checks = await page.evaluate(async () => {
    document.body.innerHTML = await (await fetch('/src/app/templates/ai-key.html')).text();
    const { createAiSettingsRuntime } = await import('/src/app/ai-settings-runtime.js');
    let savedKey = '', saves = 0, lastRequest, failWith, resolvePending;
    const key = 'local-browser-orca-fixture-credential', checks = [];
    const check = (condition, name) => { if (!condition) throw new Error(name); checks.push(name); };
    const runtime = createAiSettingsRuntime({
      aiKeyStore: {
        get: async () => savedKey, hasKey: () => Boolean(savedKey), set: async value => { savedKey = value; saves++; }
      },
      nativeModelRequest: async request => {
        lastRequest = request;
        if (failWith === 'pending') return new Promise(resolve => { resolvePending = resolve; });
        if (failWith) throw failWith;
        return ['openai/gpt-4o-mini', 'deepseek/deepseek-chat', 'openai/gpt-4o-mini'];
      },
      onError: error => { throw error; }
    });
    const byId = id => document.getElementById(id);
    const setInput = (id, value) => {
      byId(id).value = value;
      byId(id).dispatchEvent(new Event('input', { bubbles: true }));
    };
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const modelRows = () => [...byId('apiKeyModelList').querySelectorAll('input[type=radio]')];
    try {
      for (const url of ['https://api.orcarouter.ai', 'https://api.orcarouter.ai/v1',
        'https://api.orcarouter.ai/v1/', 'https://api.orcarouter.ai/v1/chat/completions']) {
        await runtime.openApiKeySettings(); runtime.setApiKeyPlatform('custom');
        setInput('apiKeyInput', key);
        setInput('apiKeyCustomUrl', url);
        byId('apiKeySave').click();
        check(byId('apiKeyStatus').textContent === 'apiKey.fetchFirst', 'requires a model for changed or new credentials');
        byId('apiKeyFetchModels').click();
        await tick();
        check(lastRequest.url === 'https://api.orcarouter.ai/v1/models' && lastRequest.apiKey === key,
          `authenticated model list ${new URL(url).pathname}`);
        check(modelRows().length === 2 && modelRows()[0].checked, 'fetched IDs filled in and first model selected');
        byId('apiKeySave').click();
        await tick();
        const config = runtime.getAiPlatformConfig();
        check(config.url === 'https://api.orcarouter.ai/v1/chat/completions'
          && config.model === 'openai/gpt-4o-mini' && !config.allowPrivateHttp, `custom save ${new URL(url).pathname}`);
      }
      check(savedKey === key && saves === 4, 'key passed to dedicated store');
      check(!JSON.stringify({ ...localStorage }).includes(key), 'key absent from configuration storage');
      await runtime.openApiKeySettings();
      check(modelRows().length === 2 && modelRows()[0].checked
        && byId('apiKeyCustomUrl').value.endsWith('/v1/chat/completions'), 'saved model list and default restored');
      setInput('apiKeyCustomUrl', 'http://api.orcarouter.ai/v1');
      byId('apiKeySave').click(); await tick();
      check(saves === 4 && byId('apiKeyStatus').textContent === 'apiKey.errInsecureHttp', 'public HTTP rejected before key save');
      setInput('apiKeyCustomUrl', 'https://api.orcarouter.ai/v1');
      failWith = 'ai-provider:http_error:401';
      byId('apiKeyFetchModels').click();
      await tick();
      check(modelRows().length === 0 && byId('apiKeyStatus').textContent === 'apiKey.errModelAuth',
        'authentication failure leaves the list empty and displays the cause');
      failWith = 'pending';
      byId('apiKeyFetchModels').click();
      setInput('apiKeyInput', key + '-changed');
      resolvePending(['stale/model']);
      await tick();
      check(modelRows().length === 0 && !byId('apiKeyFetchModels').disabled, 'changed key invalidates an in-flight model list');
      byId('apiKeyManualToggle').click();
      check(!byId('apiKeyManualModelWrap').hidden && document.activeElement === byId('apiKeyCustomModel'), 'manual entry opens and receives focus');
      setInput('apiKeyCustomModel', 'provider/manual-model');
      byId('apiKeyAddModel').click();
      check(modelRows().length === 1 && modelRows()[0].checked, 'manual model added and selected');
      failWith = '';
      byId('apiKeyFetchModels').click();
      await tick();
      check(modelRows().length === 3 && modelRows()[0].checked, 'fetch adds models and preserves a manual selection');
      byId('apiKeyModelList').querySelector('button').click();
      check(modelRows().length === 2 && modelRows()[0].checked, 'removing the default selects the next remaining model');
      modelRows()[1].click();
      byId('apiKeySave').click(); await tick();
      check(runtime.getAiPlatformConfig().model === 'deepseek/deepseek-chat', 'selected radio model becomes the provider model');
      await runtime.openApiKeySettings();
      runtime.setApiKeyPlatform('openai');
      byId('apiKeyManualToggle').click();
      setInput('apiKeyCustomModel', 'gpt-custom');
      byId('apiKeySave').click(); await tick();
      check(runtime.getAiPlatformConfig().model === 'gpt-custom', 'manual entry can be saved directly for a preset platform');
      return checks;
    } finally { runtime.dispose(); localStorage.clear(); }
  });
  assert.deepEqual(errors, []);
  const directory = new URL('../tmp/orcarouter/', import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(new URL('settings-browser-report.json', directory), JSON.stringify({
    scope: 'actual-settings-template-and-runtime-with-memory-key-store', authenticatedProvider: 'unverified', checks
  }, null, 2) + '\n');
  console.log(`OrcaRouter settings: ${checks.length} Edge checks passed.`);
} finally { await browser?.close(); await server.close(); }
