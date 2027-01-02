import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import { chromium } from 'playwright';
import { preview } from 'vite';

const testRoot = path.resolve('tmp/test-runs');
await mkdir(testRoot, { recursive: true });
const output = process.env.TOOLKNIT_TEST_OUTPUT || await mkdtemp(path.join(testRoot, 'pdf-capacity-browser-'));
await mkdir(output, { recursive: true });
const sample = await PDFDocument.create();
for (let index = 0; index < 201; index++) sample.addPage([72, 72]);
const file = path.join(output, '201-pages.pdf');
await writeFile(file, await sample.save());
const server = await preview({ configFile: false, build: { outDir: process.env.TOOLKNIT_TEST_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 0, open: false } });
const browser = await chromium.launch({ headless: true, ...(process.env.TOOLKNIT_TEST_BROWSER
  ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER } : { channel: 'msedge' }) });
try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('toolknit-lang', 'en');
    localStorage.setItem('toolknit_release_notice_acknowledged_version', '3.6.0');
  });
  const start = async () => {
    await page.goto(server.resolvedUrls.local[0]);
    await page.waitForFunction(() => !document.documentElement.dataset.tkStartup);
  };
  const openSettings = async () => {
    await page.locator('#homeV2Settings').click();
    await page.waitForSelector('#settingsOverlay.visible');
  };
  const openPpt = async () => {
    await page.locator('[data-tool="pdf-to-ppt"]').evaluate(node => node.click());
    await page.waitForSelector('#pdfPptOverlay.visible');
    await page.locator('#pdfPptFileInput').setInputFiles(file);
  };
  await start();
  await openSettings();
  const slider = page.locator('#pdfPageProfile');
  assert.equal(await slider.getAttribute('type'), 'range');
  await slider.press('Home');
  await slider.press('ArrowRight');
  await slider.press('ArrowRight');
  assert.equal(await slider.inputValue(), '2');
  assert.equal(await slider.getAttribute('aria-valuetext'), 'Standard');
  assert.equal(await page.locator('#pdfPageProfileValue').textContent(), 'Standard');
  await start();
  await openPpt();
  await page.waitForFunction(() => document.querySelector('#pdfPptUploadStatus.is-error')?.textContent.includes('200'));
  assert(await page.locator('#pdfPptExport').isDisabled());
  assert.match(await page.locator('.app-toast--warning').last().textContent(), /201/);
  await start();
  await openSettings();
  assert.equal(await slider.inputValue(), '2');
  await slider.hover();
  const sliderBox = await slider.boundingBox();
  assert(sliderBox, 'PDF profile slider is visible');
  const y = sliderBox.y + sliderBox.height / 2;
  await page.mouse.move(sliderBox.x + sliderBox.width * 0.4, y);
  await page.mouse.down();
  await page.mouse.move(sliderBox.x + sliderBox.width - 1, y, { steps: 12 });
  assert.equal(await slider.inputValue(), '5');
  assert.equal(await slider.getAttribute('aria-valuetext'), 'Unlimited pages');
  assert.equal(await page.evaluate(() => localStorage.getItem('toolknit.pdfPageProfile')), 'standard');
  await page.mouse.up();
  await page.waitForFunction(() => [...document.querySelectorAll('.app-toast--warning')]
    .some(toast => toast.textContent.includes('Unlimited pages enabled')));
  assert.equal(await page.evaluate(() => localStorage.getItem('toolknit.pdfPageProfile')), 'unlimited');
  await start();
  await openPpt();
  await page.waitForFunction(() => !document.querySelector('#pdfPptExport')?.disabled);
  assert.equal(await page.locator('#pdfPptOverlay .pdf-editor-tile').count(), 201);
  await page.locator('[data-ppt-dpi="144"]').click();
  const download = page.waitForEvent('download', { timeout: 120000 });
  await page.locator('#pdfPptExport').click();
  const mascot = page.locator('#pdfPptProcess.visible .tk-mascot-lg');
  await mascot.waitFor();
  assert.match(await mascot.evaluate(node => getComputedStyle(node).backgroundImage), /spider\.png/);
  assert.equal(await mascot.evaluate(node => getComputedStyle(node).animationPlayState), 'running');
  const result = await download;
  await result.saveAs(path.join(output, 'unlimited-201.pptx'));
  const zip = await JSZip.loadAsync(await readFile(path.join(output, 'unlimited-201.pptx')));
  assert.equal(Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length, 201);
  console.log(`PDF capacity settings, warning, and actual 201-slide export passed: ${output}`);
} finally {
  await browser.close();
  await server.close();
}
