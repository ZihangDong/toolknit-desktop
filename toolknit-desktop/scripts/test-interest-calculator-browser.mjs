import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { preview } from 'vite';
import { calculateInterest, formatInterestMoney } from '../src/features/interest-calculator/core.js';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
  ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const output = path.resolve('tmp/test-runs', `interest-browser-${Date.now()}`);
const server = await preview({
  configFile: false,
  logLevel: 'error',
  build: { outDir: process.env.TOOLKNIT_INTEREST_TEST_BUILD || 'dist' },
  preview: { host: '127.0.0.1', port: 0, open: false }
});
let browser;
try {
  browser = await chromium.launch({ headless: true,
    ...(process.env.TOOLKNIT_TEST_BROWSER ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER } : {}) });
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const settle = () => page.waitForFunction(() => {
    const veil = document.querySelector('[data-tk-page-transition-veil]');
    return (!veil || getComputedStyle(veil).visibility === 'hidden')
      && !document.body.classList.contains('fade-out') && !document.body.classList.contains('fade-in')
      && document.getAnimations().every(animation => animation.constructor.name !== 'CSSTransition' || animation.playState !== 'running');
  });
  await page.route('https://**/*', route => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
  const card = page.locator('.audio-list-item[data-tool="interest-calc"]');
  await card.waitFor({ state: 'attached' });
  await card.evaluate(node => node.click());
  await page.waitForSelector('#interestCalcOverlay.visible');
  const selection = async (group, key, value) => {
    const active = page.locator(`${group} .active`);
    assert.equal(await active.count(), 1);
    assert.equal(await active.getAttribute(`data-${key}`), value);
    assert.equal(await page.locator(`${group} [aria-pressed="true"]`).count(), 1);
    assert.equal(await active.getAttribute('aria-pressed'), 'true');
    const colors = await active.evaluate(node => {
      const selected = getComputedStyle(node);
      const unselected = getComputedStyle(node.parentElement.querySelector('button:not(.active)'));
      return { selectedBackground: selected.backgroundColor, selectedText: selected.color, unselectedBackground: unselected.backgroundColor };
    });
    assert.notEqual(colors.selectedBackground, colors.unselectedBackground);
    assert.notEqual(colors.selectedText, colors.selectedBackground);
  };
  const result = async (mode, frequency = 'yearly') => {
    await page.locator('#interestCalcBtn').click();
    const expected = calculateInterest({ principal: 10000, regularAmount: 1000, annualRate: 5, termYears: 10, mode, frequency });
    assert.equal(await page.locator('#interestCalcTotalValue').innerText(), formatInterestMoney(expected.totalAmount));
  };
  await selection('#interestCalcModeTabs', 'mode', 'simple');
  for (const mode of ['compound', 'recurring', 'simple', 'compound']) {
    await page.locator(`#interestCalcModeTabs [data-mode="${mode}"]`).click();
    await selection('#interestCalcModeTabs', 'mode', mode);
    assert.equal(await page.locator('#interestCalcPrincipalField').isVisible(), mode !== 'recurring');
    assert.equal(await page.locator('#interestCalcRegularField').isVisible(), mode === 'recurring');
    assert.equal(await page.locator('#interestCalcFreqField').isVisible(), mode === 'compound');
    await result(mode);
  }
  for (const frequency of ['monthly', 'daily', 'yearly']) {
    await page.locator(`#interestCalcFreqTabs [data-freq="${frequency}"]`).click();
    await selection('#interestCalcFreqTabs', 'freq', frequency);
    await result('compound', frequency);
  }
  await page.locator('#interestCalcFreqTabs [data-freq="monthly"]').focus();
  await page.keyboard.press('Space');
  await selection('#interestCalcFreqTabs', 'freq', 'monthly');
  await result('compound', 'monthly');
  for (const [width, height] of [[1366, 900], [1100, 700], [900, 700], [720, 480]]) {
    await page.setViewportSize({ width, height });
    const bounds = await page.locator('#interestCalcFreqTabs button').evaluateAll(nodes => nodes.map(node => {
      const r = node.getBoundingClientRect();
      return { top: r.top, width: r.width, client: node.clientWidth, scroll: node.scrollWidth };
    }));
    assert.equal(bounds.length, 3);
    assert.ok(Math.max(...bounds.map(r => r.top)) - Math.min(...bounds.map(r => r.top)) < 2, 'three frequency buttons share one row');
    assert.ok(bounds.every(r => r.width > 0 && r.scroll <= r.client + 1), 'frequency labels fit their buttons');
    assert.equal(await page.locator('#interestCalcModeTabs').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length), 2,
      'mode selection retains its two-column layout');
    const workspace = await page.locator('#interestCalcMain').evaluate(node => ({
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
      columns: getComputedStyle(node).gridTemplateColumns.split(' ').length,
      grid: getComputedStyle(node).gridTemplateColumns,
      children: [...node.children].map(child => ({
        className: child.className,
        clientWidth: child.clientWidth,
        scrollWidth: child.scrollWidth
      }))
    }));
    assert.ok(workspace.scrollWidth <= workspace.clientWidth + 1,
      `calculator workspace must not be clipped horizontally at ${width}px (${JSON.stringify(workspace)})`);
    if (width <= 1260) assert.equal(workspace.columns, 1, 'compact calculator workspace uses one column');
  }
  await page.setViewportSize({ width: 1366, height: 900 });
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: path.join(output, 'selected-monthly.png') });
  await page.locator('#interestCalcModeTabs [data-mode="simple"]').click();
  await page.locator('#interestCalcTerm').fill('1.5');
  await page.locator('#interestCalcBtn').click();
  assert.equal(await page.locator('#interestCalcTotalValue').innerText(), '10,750.00');
  const schedule = page.locator('#interestCalcScheduleBody .mortgage-calc-schedule-row');
  assert.equal(await schedule.count(), 2);
  assert.deepEqual(await schedule.last().locator('span').allTextContents(), ['2', '0.00', '250.00', '10,750.00']);
  await page.locator('#interestCalcBack').click();
  await card.evaluate(node => node.click());
  await page.waitForSelector('#interestCalcOverlay.visible');
  await selection('#interestCalcModeTabs', 'mode', 'simple');
  await page.locator('#interestCalcModeTabs [data-mode="compound"]').click();
  await selection('#interestCalcFreqTabs', 'freq', 'yearly');

  // A fractional term must not become a full compound period.
  await page.locator('#interestCalcTerm').fill('0.5');
  await page.locator('#interestCalcBtn').click();
  assert.equal(await page.locator('#interestCalcTotalValue').innerText(), '10,246.95');
  assert.equal(await page.locator('#interestCalcPeriodHeading').innerText(), '年');
  await page.locator('#interestCalcPrincipal').fill('20000');
  assert.equal(await page.locator('#interestCalcResultContent').isVisible(), false, 'edits invalidate old results');
  assert.match(await page.locator('#interestCalcEmptyMessage').innerText(), /重新计算/);
  await page.locator('#interestCalcRate').fill('0');
  await page.locator('#interestCalcRate').press('Enter');
  assert.equal(await page.locator('#interestCalcTotalValue').innerText(), '20,000.00');
  assert.equal(await page.locator('#interestCalcInterestValue').innerText(), '0.00');
  await page.locator('#interestCalcRate').fill('');
  await page.locator('#interestCalcBtn').click();
  assert.equal(await page.locator('#interestCalcError').isVisible(), true);
  assert.equal(await page.locator('#interestCalcRate').getAttribute('aria-invalid'), 'true');
  assert.equal(await page.locator('#interestCalcRate').evaluate(node => node === document.activeElement), true);
  await page.locator('#interestCalcRate').fill('101');
  await page.locator('#interestCalcBtn').click();
  assert.match(await page.locator('#interestCalcError').innerText(), /0 至 100/);
  await page.locator('#interestCalcRate').fill('0');
  assert.equal(await page.locator('#interestCalcError').isVisible(), false);
  assert.equal(await page.locator('#interestCalcRate').getAttribute('aria-invalid'), null);
  await page.locator('#interestCalcModeTabs [data-mode="recurring"]').click();
  await page.locator('#interestCalcTerm').fill('1.1');
  await page.locator('#interestCalcBtn').click();
  assert.match(await page.locator('#interestCalcError').innerText(), /整月/);
  assert.equal(await page.locator('#interestCalcTerm').getAttribute('aria-invalid'), 'true');
  await page.locator('#interestCalcTerm').fill('0.5');
  await page.locator('#interestCalcBtn').click();
  assert.equal(await page.locator('#interestCalcTotalValue').innerText(), '6,000.00');
  assert.equal(await page.locator('#interestCalcScheduleBody .mortgage-calc-schedule-row').count(), 6);
  assert.match(await page.locator('#interestCalcAssumptions').innerText(), /月初/);
  await page.screenshot({ path: path.join(output, 'recurring-zero-rate.png') });

  await page.locator('#interestCalcModeTabs [data-mode="compound"]').click();
  await page.locator('#interestCalcFreqTabs [data-freq="monthly"]').click();
  await page.locator('#interestCalcTerm').fill('100');
  await page.locator('#interestCalcBtn').click();
  const detailRows = page.locator('#interestCalcScheduleBody .mortgage-calc-schedule-row');
  const pager = page.locator('#interestCalcPager');
  assert.equal(await detailRows.count(), 50, '1200 monthly records render at most 50 rows');
  assert.equal(await pager.locator('[data-page="previous"]').isDisabled(), true);
  assert.equal(await pager.locator('[data-page="first"]').isDisabled(), true);
  await pager.locator('[data-page="next"]').focus();
  await page.keyboard.press('Enter');
  assert.equal(await detailRows.first().locator('span').first().innerText(), '51');
  assert.equal(await detailRows.last().locator('span').first().innerText(), '100');
  await pager.locator('[data-page="last"]').click();
  assert.equal(await detailRows.first().locator('span').first().innerText(), '1151');
  assert.equal(await detailRows.last().locator('span').first().innerText(), '1200');
  assert.equal(await pager.locator('[data-page="next"]').isDisabled(), true);
  assert.equal(await pager.locator('[data-page="last"]').isDisabled(), true);
  await pager.locator('[data-page="previous"]').click();
  assert.equal(await detailRows.first().locator('span').first().innerText(), '1101');
  await pager.locator('[data-page="first"]').click();
  assert.equal(await detailRows.first().locator('span').first().innerText(), '1');
  await pager.locator('[data-page="next"]').click();
  await page.evaluate(() => { window.retainedInterestRow = document.querySelector('#interestCalcScheduleBody').firstElementChild; });
  for (const language of ['en', 'zh']) {
    await page.evaluate(language => document.querySelector(`.lang-option[data-lang="${language}"]`).click(), language);
    await page.waitForFunction(language => document.documentElement.lang === (language === 'zh' ? 'zh-CN' : 'en')
      && !document.body.classList.contains('fade-out') && !document.body.classList.contains('fade-in'), language);
    assert(await page.evaluate(() => window.retainedInterestRow === document.querySelector('#interestCalcScheduleBody').firstElementChild), 'language changes preserve row nodes and current page');
    assert.equal(await detailRows.first().locator('span').first().innerText(), '51');
  }
  const csvDownload = page.waitForEvent('download');
  await page.locator('#interestCalcExport').click();
  const downloaded = await csvDownload;
  assert.equal(downloaded.suggestedFilename(), 'interest-calculation.csv');
  const csvPath = path.join(output, 'interest-calculation.csv');
  await downloaded.saveAs(csvPath);
  const csvBytes = await readFile(csvPath);
  assert.deepEqual([...csvBytes.subarray(0, 3)], [239, 187, 191], 'Chinese CSV is UTF-8 with BOM');
  const exportedRows = csvBytes.toString('utf8').split('\r\n').filter(line => /^"\d+","\d+\.\d{2}","\d+\.\d{2}","\d+\.\d{2}"$/.test(line));
  assert.equal(exportedRows.length, 1200, 'CSV exports every record while the second page is visible');
  assert.equal(exportedRows.at(-1), '"1200","0.00","0.00","20000.00"');
  await page.locator('#interestCalcModeTabs [data-mode="compound"]').click();
  assert.equal(await page.locator('#interestCalcResultContent').isVisible(), true, 'selecting the active mode keeps valid results');
  await page.locator('#interestCalcFreqTabs [data-freq="monthly"]').click();
  assert.equal(await page.locator('#interestCalcResultContent').isVisible(), true, 'selecting the active frequency keeps valid results');
  assert.equal(await detailRows.first().locator('span').first().innerText(), '51');
  await pager.scrollIntoViewIfNeeded(); await settle();
  await page.screenshot({ path: path.join(output, 'monthly-pagination.png') });
  await page.locator('#interestCalcPrincipal').fill('10001');
  assert.equal(await page.locator('#interestCalcExport').isDisabled(), true, 'stale data cannot be exported');
  assert.equal(await pager.isVisible(), false);

  for (const language of ['zh', 'en']) {
    const previousRate = await page.locator('#interestCalcRate').inputValue();
    await page.evaluate(language => document.querySelector(`.lang-option[data-lang="${language}"]`).click(), language);
    await page.waitForFunction(language => document.documentElement.lang === (language === 'zh' ? 'zh-CN' : 'en')
      && !document.body.classList.contains('fade-out') && !document.body.classList.contains('fade-in'), language);
    assert.equal(await page.locator('#interestCalcRate').inputValue(), previousRate, 'language switch preserves parameter values');
    if (language === 'en') assert.match(await page.locator('#interestCalcError').innerText(), /annual rate from 0 to 100/, 'active error changes language');
    await page.locator('#interestCalcModeTabs [data-mode="compound"]').click();
    await page.locator('#interestCalcFreqTabs [data-freq="daily"]').click();
    await page.locator('#interestCalcPrincipal').fill('10000');
    await page.locator('#interestCalcRate').fill('5');
    await page.locator('#interestCalcTerm').fill('100');
    await page.locator('#interestCalcBtn').click();
    assert.equal(await page.locator('#interestCalcScheduleBody .mortgage-calc-schedule-row').count(), 50);
    assert.match(await page.locator('#interestCalcPageStatus').innerText(), /100/);
    const sections = await page.locator('#interestCalcResultContent').evaluate(root => {
      const cards = root.querySelector('.mortgage-calc-cards').getBoundingClientRect();
      const details = root.querySelector('.mortgage-calc-schedule-section').getBoundingClientRect();
      return { cardsHeight: cards.height, cardsBottom: cards.bottom, detailsTop: details.top,
        childrenContained: [...root.querySelector('.mortgage-calc-cards').children].every(node => node.getBoundingClientRect().bottom <= cards.bottom + 1) };
    });
    assert(sections.cardsHeight >= 118 && sections.childrenContained && sections.detailsTop >= sections.cardsBottom, `summary cards retain their height and never overlap growth details: ${JSON.stringify(sections)}`);
    if (language === 'en') {
      const downloadPromise = page.waitForEvent('download');
      await page.locator('#interestCalcExport').click();
      const download = await downloadPromise;
      const file = path.join(output, 'interest-calculation-en.csv');
      await download.saveAs(file);
      const csv = await readFile(file, 'utf8');
      assert(csv.includes('"Currency","CNY"'));
      assert(csv.includes('"Year","Invested","Interest","Balance"'));
      assert(csv.includes('"100","0.00"'));
      assert(!/[\u4e00-\u9fff]/.test(csv), 'English export contains localized metadata and full schedule');
    }
    assert.match(await page.locator('#interestCalcAssumptions').innerText(), language === 'en' ? /365 days/ : /365 天/);
    for (const [width, height, theme] of [[1366, 900, 'light'], [900, 700, 'dark'], [720, 480, 'light']]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(theme => document.querySelector(`[data-theme-choice="${theme}"]`).click(), theme);
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      await settle();
      await page.locator('#interestCalcAssumptions').scrollIntoViewIfNeeded();
      const overflow = await page.locator('#interestCalcMain').evaluate(node => node.scrollWidth > node.clientWidth + 1);
      assert.equal(overflow, false, `no horizontal overflow: ${language}, ${width}, ${theme}`);
      const valuesFit = await page.locator('#interestCalcOverlay .mortgage-calc-card-value').evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth + 1));
      assert(valuesFit, 'complete result amounts fit without breaking digits');
      const labels = await page.locator('#interestCalcModeTabs button, #interestCalcFreqTabs button, #interestCalcOverlay h1').evaluateAll(nodes => nodes.map(node => ({ text: node.textContent, scroll: node.scrollWidth, client: node.clientWidth, display: getComputedStyle(node).display, whiteSpace: getComputedStyle(node).whiteSpace })));
      assert(labels.every(node => node.scroll <= node.client + 1), `titles and controls fit: ${language}, ${width}: ${JSON.stringify(labels)}`);
      if (language === 'en') assert(!/[\u4e00-\u9fff]/.test(await page.locator('#interestCalcOverlay').innerText()), 'English calculator has no untranslated visible copy');
      await page.screenshot({ path: path.join(output, `${language}-${width}-${theme}.png`) });
    }
    await page.locator('#interestCalcRate').fill('-1');
    await page.locator('#interestCalcBtn').click();
    assert.match(await page.locator('#interestCalcError').innerText(), language === 'en' ? /annual rate from 0 to 100/ : /0 至 100/);
    await page.locator('#interestCalcError').scrollIntoViewIfNeeded();
    await settle();
    await page.screenshot({ path: path.join(output, `${language}-validation.png`) });
  }
  assert.deepEqual(errors, []);
  console.log(`Interest browser regression passed: bounded 50-row pages, all pagination boundaries, language row reuse, complete CSV downloads, stale export protection, exact periods, zero rates, validation, themes, responsive layouts and reopen. Screenshots: ${output}`);
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
