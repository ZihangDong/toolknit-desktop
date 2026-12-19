import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { preview } from 'vite';
import { APPEARANCE_STORAGE_KEY, normalizeThemeConfig } from '../src/app/theme-palette.js';
import { captureBrowserFailure } from './lib/browser-failure-evidence.mjs';
import { trackBrowserFonts } from './lib/browser-font-measurement.mjs';
const require = createRequire(process.env.TOOLKNIT_TEST_MODULES ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
await mkdir('tmp/test-runs', { recursive: true });
const output = path.resolve(process.env.TOOLKNIT_TEST_OUTPUT || await mkdtemp(path.resolve('tmp/test-runs/interface-fonts-')));
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.TOOLKNIT_TEST_BROWSER ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER } : { channel: process.platform === 'win32' ? 'msedge' : undefined }) });
const report = { platform: process.platform, browserVersion: browser.version(), production: [], customSlots: [], errors: [], failures: [] };
const candidates = [['candidate', process.env.TOOLKNIT_TEST_DIST || 'dist']];
if (process.env.TOOLKNIT_FONT_BASELINE_DIST) candidates.unshift(['baseline', process.env.TOOLKNIT_FONT_BASELINE_DIST]);
try {
  for (const [kind, dist] of candidates) {
    const server = await preview({ configFile: false, logLevel: 'error', build: { outDir: dist }, preview: { host: '127.0.0.1', port: 0 } });
    try {
      for (const theme of ['light', 'dark']) for (const language of ['zh', 'en']) {
        const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce' });
        const page = await context.newPage(); page.setDefaultTimeout(15000);
        page.on('pageerror', error => report.errors.push(error.message));
        const measureFonts = trackBrowserFonts(page);
        await page.addInitScript(({ key, config, language }) => { localStorage.setItem(key, JSON.stringify(config)); localStorage.setItem('toolknit-lang', language); }, { key: APPEARANCE_STORAGE_KEY, config: normalizeThemeConfig({ mode: theme }), language });
        await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => !document.querySelector('#appStartupMask') && !document.querySelector('.app')?.inert && document.querySelector('#homeToolGrid .tool-result-name'));
        await page.evaluate(() => document.fonts.ready);
        assert.equal(await page.locator('html').getAttribute('lang'), language === 'zh' ? 'zh-CN' : 'en');
        const measurement = await page.evaluate(() => {
          const resources = performance.getEntriesByType('resource').filter(row => new URL(row.name).pathname.startsWith('/assets/fonts/')).map(row => ({ name: new URL(row.name).pathname, bytes: row.decodedBodySize }));
          const titles = [...document.querySelectorAll('#homeToolGrid .tool-result-name, #homeV2Settings, #homeCustomTools, [data-open-tools], [data-open-support], h1')].filter(node => node.getBoundingClientRect().width > 0).map(node => {
            const range = document.createRange(); range.selectNodeContents(node);
            const text = range.getBoundingClientRect(), bounds = node.closest('button')?.getBoundingClientRect() || node.getBoundingClientRect();
            return { text: node.textContent.trim(), width: text.width, availableWidth: bounds.width, clipped: text.left < bounds.left - 1 || text.right > bounds.right + 1 || text.bottom > bounds.bottom + 1 };
          });
          return { readyMs: performance.now(), resources, fontBytes: resources.reduce((sum, row) => sum + row.bytes, 0), titles };
        });
        const measuredFonts = await measureFonts(measurement.readyMs);
        measurement.fontBytes = measuredFonts.bytes;
        measurement.resources = measuredFonts.resources.map(row => ({...row, name:new URL(row.url).pathname}));
        assert.ok(measurement.titles.length >= 3);
        assert.deepEqual(measurement.titles.filter(row => row.clipped), [], `${kind} ${theme} ${language} title/button clipping`);
        if (kind === 'candidate') {
          assert.ok(measurement.fontBytes <= 250000, 'actual startup font bytes');
          assert.equal(measurement.resources.some(row => /Alibaba|NotoSansSC/.test(row.name)), false, 'Chinese UI must not fetch bundled or PDF fonts');
        }
        const cdp = await context.newCDPSession(page); await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
        const { root } = await cdp.send('DOM.getDocument');
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#homeToolGrid .tool-result-name' });
        const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId }); await cdp.detach();
        await page.screenshot({ path: path.join(output, `${kind}-${theme}-${language}.png`) });
        await page.locator('[data-open-tools]').first().click();
        await page.waitForFunction(() => document.querySelector('#homeToolGrid .tool-result-name')?.getBoundingClientRect().top < innerHeight);
        await page.screenshot({ path: path.join(output, `${kind}-${theme}-${language}-library.png`) });
        report.production.push({ kind, theme, language, ...measurement, platformFonts: fonts });
        // Component integration uses the unchanged source runtime in the production page,
        // with actual FontFace loading. It does not claim native file picker coverage.
        if (kind === 'candidate' && theme === 'light' && language === 'zh') {
          await page.route('**/__font-test/src/**', async route => {
            const relative = new URL(route.request().url()).pathname.slice('/__font-test/'.length);
            const absolute = path.resolve(relative);
            if (!absolute.startsWith(path.resolve('src') + path.sep)) return route.abort();
            await route.fulfill({ contentType: 'text/javascript', body: await readFile(absolute, 'utf8') });
          });
          const slots = await page.evaluate(async () => {
            const { createFontSettingsRuntime } = await import('/__font-test/src/app/font-settings-runtime.js');
            const errors = [], runtime = createFontSettingsRuntime({ root: document, windowRef: window, tauriCorePromise: Promise.resolve({ convertFileSrc: value => value }), onError: error => errors.push(String(error)) });
            await runtime.ready;
            const results = [];
            for (const slot of ['cn-medium', 'cn-bold', 'en-regular', 'en-bold']) {
              await runtime.applyCustomInterfaceFonts(new Map([[slot, { path: '/assets/fonts/Montserrat-Regular.otf' }]]));
              await document.fonts.ready;
              const selected = [...document.fonts].filter(face => face.family.startsWith('ToolKnitRuntime')).map(face => ({ family: face.family, weight: face.weight, status: face.status }));
              if (!selected.length || selected.some(face => face.status !== 'loaded')) throw new Error('Custom font slot failed: ' + slot);
              results.push({ slot, selected });
              await runtime.applyCustomInterfaceFonts(new Map());
              if ([...document.fonts].some(face => face.family.startsWith('ToolKnitRuntime'))) throw new Error('Reset leaked runtime font faces');
            }
            runtime.dispose();
            if (errors.length) throw new Error(errors.join('; '));
            return results;
          });
          report.customSlots.push(...slots);
          const pdfFont = await page.evaluate(async () => {
            const face = new FontFace('ToolKnitPdfBoundaryTest', 'url("/assets/fonts/NotoSansSC-Regular.ttf")');
            await face.load(); return { status: face.status, uiFamily: getComputedStyle(document.body).fontFamily };
          });
          assert.equal(pdfFont.status, 'loaded'); assert.doesNotMatch(pdfFont.uiFamily, /NotoSansSC|PdfBoundary/);
          report.pdfBoundary = pdfFont;
        }
        await context.close();
      }
    } finally { await new Promise(resolve => server.httpServer.close(resolve)); }
  }
  assert.deepEqual(report.errors, []);
} catch (error) { report.failures.push(error.stack || String(error)); await captureBrowserFailure(browser, output, error, 'failure'); }
finally { await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); await browser.close(); }
console.log(JSON.stringify({ output, scenes: report.production.length, slots: report.customSlots.length, failures: report.failures }));
if (report.failures.length) process.exitCode = 1;
