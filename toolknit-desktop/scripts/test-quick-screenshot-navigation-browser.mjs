import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { preview } from 'vite';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
  ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const endpoint = process.env.TOOLKNIT_TRANSITION_CDP;
const server = endpoint ? null : await preview({
  configFile: false, preview: { host: '127.0.0.1', port: 0, open: false }
});
let browser;
try {
  browser = endpoint ? await chromium.connectOverCDP(endpoint) : await chromium.launch({
    headless: true,
    ...(process.env.TOOLKNIT_TEST_BROWSER ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER }
      : process.platform === 'win32' ? { channel: 'msedge' } : {})
  });
  const page = endpoint ? browser.contexts()[0].pages().find(page => page.url().startsWith('http://localhost:1420/'))
    : await browser.newPage({ viewport: { width: 1100, height: 700 } });
  assert.ok(page, 'ToolKnit main WebView must be running');
  if (server) await page.goto(server.resolvedUrls.local[0]);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForFunction(() => !document.documentElement.dataset.tkStartup
    && document.getElementById('homeToolSearch') && !document.querySelector('.app').inert);

  const search = page.locator('#homeToolSearch');
  const launcher = page.locator('[data-home-tool="quick-screenshot"]');
  const overlay = page.locator('#quickScreenshotOverlay');
  await search.fill('截图');

  async function navigate(action, open) {
    await page.evaluate(() => {
      const veilSelector = '[data-tk-page-transition-veil]';
      const trace = { frames: [], running: true };
      window.__quickScreenshotNavigation = trace;
      function sample() {
        if (!trace.running) return;
        const veil = document.querySelector(veilSelector);
        trace.frames.push(veil ? getComputedStyle(veil).visibility : 'hidden');
        requestAnimationFrame(sample);
      }
      sample();
    });
    await action();
    await page.waitForFunction(open => {
      const overlay = document.getElementById('quickScreenshotOverlay');
      const style = overlay && getComputedStyle(overlay);
      return overlay?.classList.contains('visible') === open
        && style.opacity === (open ? '1' : '0')
        && style.visibility === (open ? 'visible' : 'hidden');
    }, open);
    const frames = await page.evaluate(() => {
      window.__quickScreenshotNavigation.running = false;
      return window.__quickScreenshotNavigation.frames;
    });
    assert.ok(frames.every(visibility => visibility === 'hidden'), 'navigation exposed the full-window veil');
    assert.equal(await overlay.evaluate(node => getComputedStyle(node).transitionDuration), '0s');
  }

  for (let cycle = 0; cycle < 3; cycle += 1) {
    await navigate(() => launcher.click(), true);
    await navigate(() => cycle === 1 ? page.keyboard.press('Escape')
      : overlay.locator('[data-screenshot-close]').click(), false);
    assert.equal(await overlay.evaluate(node => node.inert && !node.contains(document.activeElement)), true);
    await search.click({ trial: true, timeout: 500 });
  }
  console.log(`Quick Screenshot: first open, repeat open, Back, Escape and home interaction passed (${endpoint ? 'WebView2' : 'browser'})`);
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
}
