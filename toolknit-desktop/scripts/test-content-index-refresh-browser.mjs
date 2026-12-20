import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

await mkdir('tmp/test-runs', { recursive: true });
const output = process.env.TOOLKNIT_TEST_OUTPUT || await mkdtemp(path.resolve('tmp/test-runs/content-index-refresh-'));
await mkdir(output, { recursive: true });
const server = await createServer({ configFile: false, cacheDir: path.join(output, 'vite-cache'), optimizeDeps: { noDiscovery: true }, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch({ headless: true, ...(process.env.TOOLKNIT_TEST_BROWSER ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER } : { channel: 'msedge' }) });
const report = { kind: 'real browser and production search controller; simulated document reader/native index for deterministic failures and byte boundaries', scenarios: [] };
try {
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/src/shared/text-document-reader.js', route => route.fulfill({ contentType: 'text/javascript', body: `
    export async function readTextDocument(file) {
      window.indexReads.push(file.path);
      if(file.failRead)throw Error('simulated read failure');
      return {name:file.name,bytes:file.actualBytes ?? file.bytes,text:file.text || 'fresh contract content',truncated:false};
    }
  ` }));
  await page.route('**/index-refresh-test.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Index refresh acceptance</title><body></body>' }));
  await page.goto(`${server.resolvedUrls.local[0]}index-refresh-test.html`);
  report.scenarios = await page.evaluate(async () => {
    const { createContentSearch } = await import('/src/features/workbench/search-controller.js');
    const { default: markup } = await import('/src/features/workbench/template.js');
    const root = 'C:/isolated-index-test', MiB = 1024 * 1024, results = [];
    async function scenario(name, files, initial = [], options = {}) {
      document.body.innerHTML = markup;
      const panel = document.querySelector('[data-wb-panel="content-search"]'), calls = [], messages = [], records = new Map(initial.map(row => [row.path, { ...row }]));
      window.indexReads = [];
      const owner = new AbortController();
      const controller = createContentSearch({ panel, isTauri: true, signal: owner.signal, tr: key => key, local: (_, en) => en, choose: () => root,
        message: (text, error) => messages.push({ text, error: !!error }),
        async invoke(command, { request }) {
          if (command !== 'document_content_index') throw Error(command);
          calls.push({ ...request });
          switch (request.action) {
            case 'scan': return { root, files, ...options.scan };
            case 'known': return [...records.values()];
            case 'put':
              if (options.failPut) throw Error('simulated SQLite write failure');
              records.set(request.path, { ...request, name: request.path.split('/').pop(), snippet: request.text }); return true;
            case 'remove': records.delete(request.path); return true;
            case 'finalize': for (const key of records.keys()) if (!request.paths.includes(key)) records.delete(key); return true;
            case 'status': return { count: records.size };
            case 'search': return { results: [...records.values()] };
            default: throw Error(request.action);
          }
        }
      });
      panel.querySelector('[data-content-query]').value = 'contract';
      await controller.actions['index-folder']();
      owner.abort();
      const result = { name, reads: [...window.indexReads], calls, messages, records: [...records.values()], rendered: panel.querySelector('[data-content-results]').textContent };
      results.push(result); return result;
    }
    const previous = { path: `${root}/contract.txt`, name: 'contract.txt', bytes: 12, modified: 10, snippet: 'last successful contract content' };
    const changed = { ...previous, bytes: 18, modified: 20 };
    await scenario('failed write keeps committed record and signals stale content', [changed], [previous], { failPut: true });
    await scenario('failed read keeps committed record', [{ ...changed, failRead: true }], [previous]);
    await scenario('failed new file creates no phantom record', [changed], [], { failPut: true });
    await scenario('successful update replaces old content', [changed], [previous]);
    await scenario('complete scan removes only absent paths, preserving failed existing path', [changed], [previous, { ...previous, path: `${root}/absent.txt` }], { failPut: true });
    await scenario('partial scan does not reconcile absent paths', [changed], [previous, { ...previous, path: `${root}/absent.txt` }], { failPut: true, scan: { partial: true } });
    const fresh = Array.from({ length: 8 }, (_, i) => ({ path: `${root}/new-${i}.txt`, name: `new-${i}.txt`, bytes: 64 * MiB, modified: 20 }));
    const cached = { ...previous, path: `${root}/cached.txt`, name: 'cached.txt', bytes: 64 * MiB };
    await scenario('exact 512MiB reads plus unchanged 64MiB cache entry succeed', [...fresh, cached], [cached]);
    await scenario('one byte beyond read budget is rejected before read', [...fresh, { ...changed, bytes: 1 }]);
    await scenario('underreported input cannot write past actual byte limit', [...fresh.slice(0, 7), { ...changed, bytes: 1, actualBytes: 64 * MiB + 1 }]);
    return results;
  });
  const [writeFailure, readFailure, failedNew, success, complete, partial, boundary, over, changedSize] = report.scenarios;
  for (const result of report.scenarios) assert.ok(!result.calls.some(call => call.action === 'remove'), result.name);
  for (const result of [writeFailure, readFailure, complete, partial]) {
    assert.equal(result.records.find(row => row.name === 'contract.txt')?.snippet, 'last successful contract content', result.name);
    assert.ok(result.rendered.includes('last successful contract content'), result.name);
    assert.ok(result.messages.some(message => message.error && message.text.includes('Existing entries are kept')), result.name);
  }
  assert.equal(failedNew.records.length, 0);
  assert.equal(success.records[0].snippet, 'fresh contract content');
  assert.equal(complete.records.length, 1); assert.equal(partial.records.length, 2);
  assert.equal(partial.calls.filter(call => call.action === 'finalize').length, 0);
  assert.equal(boundary.reads.length, 8); assert.equal(boundary.records.length, 9);
  assert.ok(boundary.messages.some(message => !message.error && message.text.includes('8 indexed, 1 reused')));
  assert.equal(over.reads.length, 8); assert.ok(over.messages.some(message => message.error && message.text.includes('512 MB')));
  assert.equal(changedSize.calls.filter(call => call.action === 'put').length, 7);
  assert.equal(changedSize.records.length, 7); assert.ok(changedSize.messages.some(message => message.error));
  assert.deepEqual(errors, []); report.errors = errors;
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`Content index refresh browser passed: ${output}`);
} finally { await browser.close(); await server.close(); }
