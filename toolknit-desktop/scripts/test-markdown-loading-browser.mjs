import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { preview } from 'vite';
import { captureBrowserFailure } from './lib/browser-failure-evidence.mjs';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
await mkdir('tmp/test-runs', { recursive: true });
const output = path.resolve(process.env.TOOLKNIT_TEST_OUTPUT || await mkdtemp(path.resolve('tmp/test-runs/markdown-loading-')));
await mkdir(output, { recursive: true });
const dist = process.env.TOOLKNIT_TEST_DIST || 'dist';
const manifest = JSON.parse(await readFile(path.join(dist, '.vite/manifest.json'), 'utf8'));
const katex = '/' + manifest['node_modules/katex/dist/katex.mjs'].file;
const mermaid = '/' + Object.entries(manifest).find(([key]) => key.endsWith('mermaid/dist/mermaid.core.mjs'))[1].file;
const server = await preview({ configFile: false, logLevel: 'error', build: { outDir: dist }, preview: { host: '127.0.0.1', port: 0 } });
const browser = await chromium.launch({ headless: true, ...(process.env.TOOLKNIT_TEST_BROWSER ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER } : { channel: process.platform === 'win32' ? 'msedge' : undefined }) });
const report = { browserVersion: browser.version(), scenarios: [], errors: [], failures: [] };
const plain = '# Plain document\n\nMixed 文件 report-v2.pdf ≥ 1800mm × 2.\n\n`$code$` and \\$5.\n\n```text\nmermaid $ignored$\n```';
const diagram = '# Diagram\n\n```mermaid\nflowchart LR\nA[Start] --> B[Done]\n```';
async function open(page) {
  await page.keyboard.press('Control+k');
  await page.locator('#quickLauncherOverlay.visible').waitFor();
  await page.locator('[data-launcher-query]').fill('markdown-editor');
  await page.locator('[data-launcher-tool="markdown-editor"]').click();
  await page.locator('#markdownEditorOverlay.visible .cm-content').waitFor();
}
async function edit(page, text) {
  await page.locator('#markdownEditorOverlay .cm-content').fill(text);
}
try {
  {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !document.querySelector('#appStartupMask'));
    await open(page);
    await page.locator('[data-md-preview] h1').filter({ hasText: 'ToolKnit Markdown' }).waitFor();
    const resources = await page.evaluate(() => performance.getEntriesByType('resource').map(row => new URL(row.name).pathname));
    assert.equal(resources.includes(katex) || resources.includes(mermaid), false, 'the default document also avoids heavyweight examples');
    report.defaultDocument = { lazyDependenciesAbsent: true };
    await page.close();
  }
  for (const failure of [null, 'math', 'diagram', 'close-during-diagram']) {
    const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce', acceptDownloads: true });
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.addInitScript(text => localStorage.setItem('toolknit.markdown.draft.v1', text), plain);
    let attempts = 0, held, release;
    const gate = new Promise(resolve => { release = resolve; });
    if (failure) await page.route(url => url.pathname === (failure === 'math' ? katex : mermaid), async route => {
      attempts++;
      if (attempts === 1 && failure === 'close-during-diagram') { held = true; await gate; await route.continue(); }
      else if (attempts === 1) await route.abort('failed');
      else await route.continue();
    });
    try {
      await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => !document.querySelector('#appStartupMask') && !document.querySelector('.app')?.inert);
      const start = await page.evaluate(() => performance.now());
      await open(page);
      await page.locator('[data-md-preview] h1').filter({ hasText: 'Plain document' }).waitFor();
      const resources = await page.evaluate(start => performance.getEntriesByType('resource').filter(row => row.startTime >= start).map(row => ({ name: new URL(row.name).pathname, bytes: row.decodedBodySize })), start);
      assert.equal(resources.some(row => row.name === katex || row.name === mermaid || /elk-|dagre-|katex-|mermaid-/.test(row.name)), false, 'plain draft must not request math/diagram dependencies');
      if (failure === 'math') {
        await edit(page, '# Math\n\n$E=mc^2$');
        await page.locator('[data-md-preview] .md-render-error').waitFor();
        await edit(page, '# Math retry\n\n$E=mc^2$');
        await page.locator('[data-md-preview] math').waitFor();
        assert.ok(attempts >= 2, 'failed math request retries in the same session');
        assert.equal(await page.evaluate(mermaid => performance.getEntriesByType('resource').some(row => new URL(row.name).pathname === mermaid), mermaid), false, 'math-only documents do not request Mermaid');
      } else {
        await edit(page, diagram);
        if (failure === 'diagram') {
          await page.locator('[data-md-preview] .md-render-error').waitFor();
          await edit(page, diagram + '\n\nRetry');
        }
        if (failure === 'close-during-diagram') {
          await page.waitForFunction(() => document.querySelector('[data-md-preview] .language-mermaid'));
          while (!held) await page.waitForTimeout(20);
          await page.keyboard.press('Escape');
          await page.locator('#markdownEditorOverlay.visible').waitFor({ state: 'hidden' });
          release();
          await page.waitForTimeout(250);
          assert.equal(await page.locator('[data-md-preview] svg').count(), 0, 'late diagram cannot remount a closed preview');
          await open(page);
        }
        await page.locator('[data-md-preview] .mermaid svg').waitFor();
        if (failure === 'diagram') assert.ok(attempts >= 2, 'failed diagram request retries in the same session');
        await edit(page, '# Both\n\n$E=mc^2$\n\n' + diagram);
        await page.locator('[data-md-preview] math').waitFor();
        await page.locator('[data-md-preview] .mermaid svg').waitFor();
      }
      const downloadPromise = page.waitForEvent('download');
      await page.locator('[data-md-export="html"]').click();
      const download = await downloadPromise;
      const saved = path.join(output, `${failure || 'normal'}.html`);
      await download.saveAs(saved);
      const html = await readFile(saved, 'utf8');
      assert.match(html, /<math/);
      if (failure !== 'math') assert.match(html, /<svg/);
      await page.screenshot({ path: path.join(output, `${failure || 'normal'}.png`) });
      report.scenarios.push({ failure, attempts, plainResources: resources, plainResourceBytes: resources.reduce((sum, row) => sum + row.bytes, 0), exportPassed: true });
    } finally { release(); await context.close(); }
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failures.push(error.stack || String(error));
  await captureBrowserFailure(browser, output, error, 'failure');
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser.close(); await new Promise(resolve => server.httpServer.close(resolve));
}
console.log(JSON.stringify({ output, scenarios: report.scenarios.length, failures: report.failures }));
if (report.failures.length) process.exitCode = 1;
