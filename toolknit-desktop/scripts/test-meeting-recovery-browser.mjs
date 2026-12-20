// Real Edge permission transitions and encoding with synthetic microphone input.
// Physical device unplugging and live human speech remain separate acceptance cases.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createServer } from 'vite';
const require = createRequire(process.env.TOOLKNIT_TEST_MODULES ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve('tmp/meeting-recovery');
await mkdir(root, { recursive: true });
const report = { measuredAt: new Date().toISOString(), scope: 'real Edge permissions; synthetic audio/device-ended event', checks: [], errors: [] };
const check = (value, label) => { assert.ok(value, label); report.checks.push(label); };
const server = await createServer({ configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: { ignored: ['**/tmp/**', '**/src-tauri/**', '**/cli/**'] } }, optimizeDeps: { entries: ['scripts/fixtures/meeting.html'], include: ['lucide'] } });
let browser;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0].replace(/\/$/, '');
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-device-for-media-stream'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  const cdp = await context.newCDPSession(page);
  const { targetInfo } = await cdp.send('Target.getTargetInfo');
  const permission = setting => cdp.send('Browser.setPermission', { origin, browserContextId: targetInfo.browserContextId, permission: { name: 'microphone' }, setting });
  await permission('denied');
  await page.goto(`${origin}/scripts/fixtures/meeting.html?lang=en`);
  await page.waitForFunction(() => !!window.meetingTest);
  await page.locator('#meetingRecord').click();
  await page.waitForFunction(() => document.querySelector('#meetingStatus').classList.contains('is-error'));
  check(await page.locator('#meetingRecord').isEnabled(), 'denied microphone permission returns to an actionable idle state');
  check(await page.evaluate(async () => (await navigator.permissions.query({ name: 'microphone' })).state === 'denied'), 'real browser permission is denied');
  await permission('granted');
  await page.locator('#meetingRecord').click();
  await page.waitForFunction(() => !document.querySelector('#meetingPause').disabled);
  check(await page.evaluate(async () => (await navigator.permissions.query({ name: 'microphone' })).state === 'granted'), 'same editor recovers after browser permission is granted');
  await page.waitForTimeout(1150);
  await page.locator('#meetingPause').click();
  const paused = await page.locator('#meetingTimer').textContent();
  await page.waitForTimeout(1300);
  check(await page.locator('#meetingTimer').textContent() === paused, 'recording timer excludes the paused interval');
  await page.locator('#meetingPause').click();
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const track = meetingTest.streams.at(-1).getAudioTracks()[0];
    track.stop(); track.dispatchEvent(new Event('ended'));
  });
  await page.waitForFunction(() => !document.querySelector('#meetingRecord').disabled);
  check(await page.locator('#meetingAudio').isVisible() && await page.locator('#meetingSaveAudio').isEnabled(), 'device-ended event preserves encoded audio for playback and saving');
  check(await page.evaluate(() => meetingTest.streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended'))), 'device loss releases every capture track');
  await page.locator('#meetingRecord').click();
  await page.waitForFunction(() => !document.querySelector('#meetingPause').disabled);
  await page.waitForTimeout(350);
  await page.locator('#meetingStop').click();
  await page.waitForFunction(() => !document.querySelector('#meetingRecord').disabled);
  check(await page.locator('#meetingAudio').isVisible(), 'a fresh capture succeeds after device loss in the same session');
  await page.screenshot({ path: path.join(root, 'recovered.png') });
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close(); await server.close();
  await writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2));
}
console.log(`Meeting recovery: ${report.checks.length} real-browser checks passed.`);
