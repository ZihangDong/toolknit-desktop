import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build, resolveConfig } from 'vite';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
  ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const runs = path.resolve('tmp/test-runs');
await mkdir(runs, { recursive: true });
const output = await mkdtemp(path.join(runs, 'frontend-diagnostics-browser-'));
process.env.TEMP = output;
process.env.TMP = output;
const fixture = path.join(output, 'fixture');
const dist = path.join(output, 'dist');
await mkdir(fixture);
const entries = ['index.html', 'screenshot.html', 'file-search.html', 'recording-toolbar.html'];
// Load through Vite's real config bundler too: function serialization must not
// acquire references to helper variables outside the inline script.
const config = await resolveConfig({}, 'build');
const plugin = config.plugins.find(item => item.name === 'toolknit-frontend-diagnostics-bootstrap');
await Promise.all(entries.map(name => writeFile(path.join(fixture, name),
  '<!doctype html><html><head><meta charset="UTF-8"><!-- toolknit-frontend-diagnostics-bootstrap -->'
  + '</head><body><main>Diagnostics production fixture</main><script type="module" src="/entry.js"></script></body></html>')));
await writeFile(path.join(fixture, 'entry.js'), 'window.__businessLoaded = true;');
await build({ configFile: false, root: fixture, publicDir: false, plugins: [plugin], logLevel: 'error',
  cacheDir: path.join(output, 'vite-cache'), build: { outDir: dist, emptyOutDir: true,
    rollupOptions: { input: Object.fromEntries(entries.map(name => [name, path.join(fixture, name)])) } } });
const policies = {};
for (const name of entries) {
  const html = await readFile(path.join(dist, name), 'utf8');
  assert.ok(html.indexOf('data-tk-frontend-diagnostics-bootstrap') < html.indexOf('</head>'));
  const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]).filter(Boolean);
  const hashes = inlineScripts.map(script => `'sha256-${createHash('sha256').update(script.replace(/\r\n/g, '\n')).digest('base64')}'`);
  policies[name] = `default-src 'self'; script-src 'self' ${hashes.join(' ')}; connect-src 'self'; object-src 'none'`;
  assert.doesNotMatch(policies[name], /unsafe-inline/);
}
const server = createServer(async (request, response) => {
  const requested = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html';
  const filename = path.resolve(dist, requested);
  if (!filename.startsWith(dist + path.sep)) { response.writeHead(403).end(); return; }
  try {
    const content = await readFile(filename);
    response.setHeader('Content-Type', requested.endsWith('.html') ? 'text/html' : 'text/javascript');
    if (policies[requested]) response.setHeader('Content-Security-Policy', policies[requested]);
    response.end(content);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true,
  ...(process.env.TOOLKNIT_TEST_BROWSER ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER } : {}) });
const report = { scenarios: [], csp: "script-src 'self' plus generated SHA-256 hashes; no unsafe-inline" };
try {
  for (const name of entries) {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      window.__records = [];
      window.__TAURI_INTERNALS__ = { invoke: (command, args) => { window.__records.push({ command, args }); return Promise.resolve(); } };
    });
    await page.route('**/assets/*.js', route => route.abort('failed'));
    await page.goto(`http://127.0.0.1:${server.address().port}/${name}`);
    await page.waitForFunction(() => window.__records.some(row => row.args.codes.includes('TK-FRONTEND-003')));
    assert.equal(await page.evaluate(() => window.__businessLoaded), undefined);
    assert.equal(await page.evaluate(() => typeof window.__toolknitFrontendDiagnostics?.report), 'function');
    const records = await page.evaluate(() => window.__records);
    assert.ok(records.every(row => row.command === 'record_tool_failure' && row.args.action === 'script-resource'));
    report.scenarios.push({ entry: name, mainModuleBlocked: true, recordedCode: records[0].args.codes[0], cspAllowed: true });
    await page.close();
  }
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.__records = [];
    window.__TAURI_INTERNALS__ = { invoke: (command, args) => { window.__records.push(args); return Promise.resolve(); } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(await page.evaluate(() => window.__businessLoaded), true);
  await page.evaluate(() => {
    setTimeout(() => { throw new TypeError('fixture-private-stack-secret'); });
    Promise.reject(new RangeError('fixture-private-promise-secret'));
  });
  await page.waitForFunction(() => window.__records.length === 2);
  const globalRecords = await page.evaluate(() => window.__records);
  assert.deepEqual(globalRecords.map(row => row.codes.at(-1)).sort(), ['TK-FRONTEND-001', 'TK-FRONTEND-002']);
  assert.match(globalRecords.find(row => row.codes.includes('TK-FRONTEND-001')).codes[0], /^js-runtime:type-error:line_\d+:column_\d+$/);
  assert.equal(globalRecords.find(row => row.codes.includes('TK-FRONTEND-002')).codes[0], 'js-promise:range-error');
  assert.doesNotMatch(JSON.stringify(globalRecords), /private|secret|stack/);
  await page.evaluate(() => {
    window.__TAURI_INTERNALS__.invoke = () => Promise.reject(new Error('fixture-diagnostic-write-failed'));
    window.__toolknitFrontendDiagnostics.report('open', { stage: 'open', tool: 'sample' });
  });
  await page.waitForTimeout(150);
  assert.equal(pageErrors.length, 2, 'failed diagnostic writes must not recursively create page errors');
  report.scenarios.push({ globalRuntimeAndPromise: true, safeFields: true, failedDiagnosticWriteIsolated: true });
  await page.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`Frontend diagnostics production browser passed: ${report.scenarios.length} scenarios. Report: ${output}`);
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
