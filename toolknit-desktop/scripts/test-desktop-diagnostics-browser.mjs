import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createServer } from 'vite';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES
  ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const runs = path.resolve('tmp/test-runs');
await mkdir(runs, { recursive: true });
const output = await mkdtemp(path.join(runs, 'desktop-diagnostics-browser-'));
process.env.TEMP = output;
process.env.TMP = output;
const locales = Object.fromEntries(await Promise.all(['zh', 'en'].map(async lang => [lang,
  JSON.parse(await readFile(path.resolve(`src/locales/${lang}.json`), 'utf8'))])));
const translations = Object.fromEntries(Object.entries(locales).map(([lang, locale]) => [lang, locale.settings.developer]));
const entryHtml = await readFile(path.resolve('index.html'), 'utf8');
const appStyles = [...entryHtml.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\.\/([^\"]+)"/g)].map(match => match[1]);
assert.ok(appStyles.includes('src/tool-nav-unified.css'), 'fixture includes the full application CSS cascade');
const fixturePath = path.join(output, 'fixture.html');
await writeFile(fixturePath, `<!doctype html><html lang="zh-CN" data-tk-auxiliary><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script type="module">
${appStyles.map(file => `import '/${file}';`).join('\n')}
import template from '/src/app/templates/settings.html?raw';
import {mockIPC,mockWindows} from '/node_modules/@tauri-apps/api/mocks.js';
import {invoke} from '/node_modules/@tauri-apps/api/core.js';
import {createDeveloperSettingsRuntime} from '/src/app/developer-settings-runtime.js';
import {createThemeEngine} from '/src/app/theme-palette.js';
import {prepareToolPageChrome} from '/src/shared/tool-page-chrome.js';
import {createIcons,icons} from '/node_modules/lucide/dist/esm/lucide.js';
import {t,applyTranslations,onLangChange,setLangWithoutFade} from '/src/i18n.js';
mockWindows('main');
window.__calls=[];window.__copied=[];window.__notices=[];window.__activeReport=null;window.__reportGate=null;window.__throwReport=false;window.__throwCopy=false;
mockIPC(async(command,args)=>{
 window.__calls.push({command,args});
 if(command==='get_f12_devtools')return {supported:true,enabled:false};
 if(command==='set_f12_devtools')return {supported:true,enabled:args.enabled};
 if(command==='run_desktop_diagnostics'){
  if(window.__reportGate)await window.__reportGate;
  if(window.__throwReport)throw new Error('fixture-diagnostic-run-failed');
  return structuredClone(window.__activeReport);
 }
 if(command==='open_diagnostics_logs')return null;
 if(command==='capture_operation_report'){
  if(window.__throwOperation)throw new Error('fixture-operation-unavailable');
  return structuredClone(window.__operations[args.operationId] ?? {entries:[]});
 }
 if(command==='desktop_incident_report'){
  return structuredClone(window.__incidents[args.incidentId] ?? {record:null,nativeEntries:[],partial:true});
 }
 return null;
});
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{
 if(window.__throwCopy)throw new Error('fixture-clipboard-unavailable');
 window.__copied.push(text);
}}});
document.body.insertAdjacentHTML('afterbegin',template);
const overlay=document.getElementById('settingsOverlay');overlay.classList.add('visible');overlay.setAttribute('aria-hidden','false');overlay.inert=false;
const engine=createThemeEngine();engine.applyTheme(document.documentElement,{mode:'light',preset:'neutral'});
prepareToolPageChrome(overlay);createIcons({icons});applyTranslations();
createDeveloperSettingsRuntime({root:document,isTauri:true,tauriCorePromise:Promise.resolve({invoke}),translate:t,onLanguageChange:onLangChange,notify:text=>window.__notices.push(text)});
window.__setMode=async(lang,theme)=>{await setLangWithoutFade(lang);engine.applyTheme(document.documentElement,{mode:theme,preset:'neutral'});applyTranslations();};
window.__ready=true;
</script></body></html>`);

const atMs = Date.parse('2026-12-05T05:06:07Z');
const longId = 'tk-' + 'a'.repeat(96);
const longOperation = 'operation_' + 'b'.repeat(90);
const longCode = 'frontend:' + 'c'.repeat(90);
const recentFailures = [
  { incidentId: 'tk-known-encoder', errorId: 'TK-REC-002', atMs, window: 'recording-toolbar', operation: 'screen_recording', action: 'start',
    codes: ['screen-recording:video-encoder'], durationMs: 276 },
  { incidentId: longId, errorId: 'TK-FRONTEND-005', atMs: atMs + 1000, operation: longOperation, action: 'initialize',
    codes: [longCode], durationMs: 11 },
  { incidentId: 'tk-unknown-example', errorId: 'TK-UNKNOWN-999', atMs: null, operation: 'unknown_task', action: null,
    codes: ['unclassified'], durationMs: null }
];
const nativeFailures = [
  { incidentId: 'tk-native-ai-example', errorId: 'TK-AI-002', stage: 'response', codes: ['http:401'], timestamp: '2026-12-05T05:07:08Z', file: 'toolknit-desktop.log', line: 421 },
  { errorId: 'TK-REC-002', operationId: 'op-' + 'a'.repeat(32), stage: 'encoder-start', codes: ['hresult:0xC00D6D60'], timestamp: new Date(Date.now() - 10_000).toISOString(), file: 'toolknit-desktop.log.1', line: 725 },
  { errorId: 'TK-CORE-000', stage: null, codes: ['unclassified'], timestamp: null, file: 'toolknit-desktop.log', line: 999 }
];
const populated = { version: '3.4.0', platform: 'windows', architecture: 'x86_64', officeVersion: null,
  checks: [
    { id: 'output', code: 'ok', freeBytes: 50 * 1024 * 1024 * 1024 },
    { id: 'temporary', code: 'write:permission-denied', osCode: 5, freeBytes: 20 * 1024 * 1024 * 1024 },
    { id: 'office', code: 'runtime-missing' }, { id: 'uno', code: 'not-run' }
  ], recentFailures, nativeFailures, failureLogState: 'available',
  privatePayload: 'FIXTURE-PRIVATE-MUST-NOT-COPY' };
const blank = { ...populated, checks: [], recentFailures: [], nativeFailures: [] };
const checks = [];
const errors = [];
const screenshots = [];
const server = await createServer({ configFile: false, logLevel: 'error', cacheDir: path.join(output, 'vite-cache'),
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch({ headless: true,
  ...(process.env.TOOLKNIT_TEST_BROWSER ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER } : {}) });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(15000);
const card = page.locator('article[aria-labelledby="settings-section-developer"]');
const results = page.locator('#desktopDiagnosticResults');
const visibleLines = () => results.locator('li').allTextContents();
async function runReport(value) {
  await page.evaluate(value => { window.__activeReport = value; }, value);
  await page.locator('#runDesktopDiagnostics').click();
  await page.waitForFunction(() => !document.getElementById('runDesktopDiagnostics').disabled);
  assert.equal(await results.isVisible(), true);
}
function contains(haystack, needle, label = needle) {
  assert.ok(haystack.includes(needle), `Missing ${label} in diagnostic report`);
}
async function capture(name) {
  const filename = name + '.png';
  await page.screenshot({ path: path.join(output, filename) });
  screenshots.push(filename);
}
async function assertNoOverflow() {
  const overflow = await page.locator('#desktopDiagnosticResults, #desktopDiagnosticResults li, .settings-developer-actions, article[aria-labelledby="settings-section-developer"]').evaluateAll(nodes => nodes
    .filter(node => node.scrollWidth > node.clientWidth + 2).map(node => ({ tag: node.tagName, id: node.id, class: node.className, scrollWidth: node.scrollWidth, width: node.clientWidth })));
  assert.deepEqual(overflow, [], 'long incident IDs, operation names and codes wrap within the diagnostic panel');
}

try {
  await page.goto(server.resolvedUrls.local[0] + path.relative(process.cwd(), fixturePath).replaceAll('\\', '/'));
  await page.waitForFunction(() => window.__ready && !document.getElementById('developerF12').disabled);
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await results.isHidden(), true);
  assert.equal(await page.locator('#copyDesktopDiagnostics').isHidden(), true);
  const idFilter = page.locator('#desktopDiagnosticId');
  const lookup = page.locator('#desktopDiagnosticLookup button');
  for (const [lang, theme, width] of [['zh', 'light', 1100], ['en', 'dark', 1440], ['en', 'light', 720], ['zh', 'dark', 720]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(({ lang, theme }) => window.__setMode(lang, theme), { lang, theme });
    await page.evaluate(() => document.fonts.ready);
    const update = await page.locator('.settings-v2-update-card').boundingBox();
    const developer = await card.boundingBox();
    if (width === 720) {
      assert.ok(developer.y >= update.y + update.height, 'narrow window stacks the panels');
    } else {
      assert.equal(update.y, developer.y);
      assert.equal(update.height, developer.height);
      assert.ok(developer.x >= update.x + update.width, 'wide window pairs the panels');
    }
    assert.equal(await idFilter.getAttribute('aria-label'), translations[lang].filterId);
    const field = await idFilter.boundingBox();
    const action = await lookup.boundingBox();
    assert.ok(Math.abs(field.y + field.height / 2 - action.y - action.height / 2) < 1);
    await assertNoOverflow();
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => window.__setMode('zh', 'light'));
  checks.push({ scenario: 'responsive-updates-and-diagnostics' });
  const dialog = page.locator('dialog.capture-report');
  const operationId = 'op-' + 'de'.repeat(16);
  await page.evaluate(id => { window.__operations = { [id]: {
    operationId: id, appVersion: '3.4.0', platform: 'windows', architecture: 'x86_64', truncated: true,
    entries: [
      { stage: 'microphone-live', outcome: 'warning', errorId: 'TK-REC-003', codes: ['0x88890004'], file: 'toolknit-desktop.log.1', line: 42 },
      { stage: 'save', outcome: 'ok', codes: [], file: 'toolknit-desktop.log', line: 7 },
    ],
  } }; }, operationId);
  await idFilter.fill('op-123');
  await idFilter.press('Enter');
  assert.equal(await idFilter.getAttribute('aria-invalid'), 'true');
  assert.equal(await page.locator('#desktopDiagnosticLookupStatus').textContent(), translations.zh.lookupInvalid);
  assert.equal(await page.evaluate(() => window.__calls.some(call => call.command === 'capture_operation_report')), false);
  await idFilter.fill(`  ${operationId.toUpperCase()}  `);
  await idFilter.press('Enter');
  await dialog.locator('ol li').nth(1).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__calls.find(call => call.command === 'capture_operation_report').args), { operationId });
  assert.equal(await page.evaluate(() => window.__calls.some(call => call.command === 'run_desktop_diagnostics')), false);
  const timeline = await dialog.textContent();
  for (const detail of ['TK-REC-003', '0x88890004', 'toolknit-desktop.log.1:42', 'toolknit-desktop.log:7', locales.zh.captureDiagnostics.truncated, locales.zh.captureDiagnostics.advice]) contains(timeline, detail);
  await dialog.getByRole('button', { name: locales.zh.captureDiagnostics.copy }).click();
  await page.waitForFunction(() => window.__copied.length === 1);
  assert.equal(await page.evaluate(() => JSON.parse(window.__copied[0]).entries[0].line), 42);
  await page.keyboard.press('Escape');
  assert.equal(await dialog.isHidden(), true);
  assert.ok(await idFilter.evaluate(input => document.activeElement === input), 'closing the timeline returns keyboard focus to the search field');
  await idFilter.fill('op-' + 'f'.repeat(32));
  await lookup.click();
  await dialog.getByText(locales.zh.captureDiagnostics.empty, { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.evaluate(() => { window.__throwOperation = true; });
  await lookup.click();
  await dialog.getByText(locales.zh.captureDiagnostics.unavailable, { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await idFilter.fill('');
  checks.push({ scenario: 'operation-lookup-without-running-recent-diagnostics' });
  const incidentId = 'tk-00000000-1111-2222-3333-444444444444';
  await page.evaluate(({ incidentId, operationId }) => {
    window.__throwOperation = false;
    window.__incidents = { [incidentId]: {
      incidentId, appVersion: '3.4.0', platform: 'windows', architecture: 'x86_64', partial: true,
      record: { atMs: 1000, errorId: 'TK-AI-002', window: 'main', operation: 'ai_document', action: 'submit',
        outcome: 'rejected', codes: ['ai-provider:http_error:401'], durationMs: 274, file: 'incidents.previous.jsonl', line: 42 },
      nativeEntries: [{ errorId: 'TK-AI-002', stage: 'response', codes: ['http_status:401'],
        file: 'toolknit-desktop.log.1', line: 26, operationId }],
    } };
  }, { incidentId, operationId });
  await idFilter.fill(incidentId.toUpperCase());
  await idFilter.press('Enter');
  await dialog.getByRole('heading', { name: locales.zh.captureDiagnostics.incidentTitle }).waitFor();
  await dialog.locator('ol li').nth(1).waitFor();
  const incidentText = await dialog.textContent();
  for (const detail of [incidentId, 'TK-AI-002', 'main/ai_document/submit', '274 ms', 'incidents.previous.jsonl:42',
    'toolknit-desktop.log.1:26', translations.zh.advice.aiAuth, locales.zh.captureDiagnostics.incidentPartial]) contains(incidentText, detail);
  assert.doesNotMatch(incidentText, /captureDiagnostics\./);
  await dialog.getByRole('button', { name: locales.zh.captureDiagnostics.copy }).click();
  await page.waitForFunction(() => window.__copied.length === 2);
  assert.equal(await page.evaluate(() => JSON.parse(window.__copied.at(-1)).incidentId), incidentId);
  await dialog.getByRole('button', { name: locales.zh.captureDiagnostics.openTimeline }).click();
  await dialog.getByRole('heading', { name: locales.zh.captureDiagnostics.title, exact: true }).waitFor();
  await dialog.locator('ol li').nth(1).waitFor();
  assert.equal(await dialog.locator('code').textContent(), operationId);
  await page.keyboard.press('Escape');
  assert.ok(await idFilter.evaluate(input => document.activeElement === input), 'related timeline restores focus to the lookup field');
  await idFilter.fill('tk-legacy-123-456');
  await lookup.click();
  await dialog.getByText(locales.zh.captureDiagnostics.incidentPartialEmpty, { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.__calls.some(call => call.command === 'run_desktop_diagnostics')), false);
  await idFilter.fill('');
  checks.push({ scenario: 'incident-id-lookup-with-archived-locations-partial-results-and-related-timeline' });
  await runReport(populated);
  for (const lang of ['zh', 'en']) for (const theme of ['light', 'dark']) {
    await page.evaluate(({ lang, theme }) => window.__setMode(lang, theme), { lang, theme });
    const lines = await visibleLines();
    assert.equal(lines.length, populated.checks.length + recentFailures.length + nativeFailures.length);
    const text = lines.join('\n');
    for (const failure of recentFailures) {
      for (const needle of [failure.errorId, failure.incidentId, failure.operation, ...failure.codes]) contains(text, needle);
    }
    contains(text, translations[lang].advice.encoder, `${lang} encoder advice`);
    contains(text, translations[lang].advice.frontend, `${lang} frontend advice`);
    contains(text, translations[lang].advice.unknown, `${lang} unknown advice`);
    contains(text, translations[lang].advice.aiAuth, `${lang} AI authentication advice`);
    for (const failure of nativeFailures) {
      for (const needle of [failure.errorId, failure.file, String(failure.line), ...failure.codes, ...(failure.incidentId ? [failure.incidentId] : [])]) contains(text, needle);
      if (failure.stage) contains(text, failure.stage);
    }
    contains(text, '276');
    contains(text, 'recording-toolbar/screen_recording/start', 'window, operation and action');
    assert.doesNotMatch(text, /settings\.developer\.|\{(?:type|id|advice|stage|time|file|line|codes)\}|Invalid Date|1970|FIXTURE-PRIVATE/);
    assert.ok(!lines.some(line => line === translations[lang].noIncidents), 'native findings count as error records');
    const copiedCount = await page.evaluate(() => window.__copied.length);
    await page.locator('#copyDesktopDiagnostics').click();
    await page.waitForFunction(count => window.__copied.length > count, copiedCount);
    const copied = await page.evaluate(() => window.__copied.at(-1));
    assert.deepEqual(copied.split('\n'), ['ToolKnit 3.4.0 · windows x86_64', ...lines], 'copy includes the same detailed, localized rows');
    assert.equal(await page.evaluate(() => window.__notices.at(-1)), translations[lang].copied);
    assert.doesNotMatch(copied, /FIXTURE-PRIVATE/);
    await assertNoOverflow();
    await card.evaluate(node => node.scrollIntoView({ block: 'start' }));
    await capture(`populated-${lang}-${theme}-top`);
    await results.locator('li').last().scrollIntoViewIfNeeded();
    await capture(`populated-${lang}-${theme}-bottom`);
    checks.push({ scenario: 'populated-and-copy', lang, theme, rows: lines.length });
  }
  for (const width of [1100, 880, 640]) {
    await page.setViewportSize({ width, height: 1000 });
    await assertNoOverflow();
    checks.push({ scenario: 'long-identifiers-wrap', width });
  }
  await idFilter.fill('tk-rec-002');
  assert.match(await page.locator('#desktopDiagnosticCount').textContent(), /TK-REC-002 × 2/);
  assert.equal((await visibleLines()).length, populated.checks.length + 2);
  await idFilter.fill('tk-known-encoder');
  assert.equal((await visibleLines()).length, populated.checks.length + 1);
  await idFilter.fill(nativeFailures[1].operationId);
  await page.locator('#desktopDiagnosticTime').selectOption('1');
  assert.equal((await visibleLines()).length, populated.checks.length + 1);
  contains((await visibleLines()).at(-1), nativeFailures[1].operationId);
  await idFilter.fill('TK-UNKNOWN-999');
  assert.equal((await visibleLines()).at(-1), translations.en.filterEmpty);
  await page.locator('#resetDesktopDiagnosticFilters').click();
  assert.equal((await visibleLines()).length, populated.checks.length + recentFailures.length + nativeFailures.length);
  checks.push({ scenario: 'history-filter-combines-operation-code-and-time' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (const lang of ['zh', 'en']) {
    await page.evaluate(lang => window.__setMode(lang, 'light'), lang);
    await runReport(blank);
    assert.deepEqual(await visibleLines(), [translations[lang].noIncidents]);
    checks.push({ scenario: 'empty', lang });
    await runReport({ ...blank, failureLogState: 'unavailable' });
    assert.deepEqual(await visibleLines(), [translations[lang].incidentLogUnavailable]);
    await card.evaluate(node => node.scrollIntoView({ block: 'start' }));
    await capture(`unavailable-${lang}-light`);
    checks.push({ scenario: 'unavailable', lang });
    await runReport({ ...blank, nativeFailures: nativeFailures.slice(0, 1) });
    assert.equal((await visibleLines()).length, 1, 'native-only reports do not show a false no-incidents row');
    contains((await visibleLines()).join('\n'), 'TK-AI-002');
    checks.push({ scenario: 'native-only', lang });
  }
  await page.evaluate(() => { window.__throwCopy = true; });
  await page.locator('#copyDesktopDiagnostics').click();
  await page.waitForFunction(() => window.__notices.at(-1)?.includes('Copy failed'));
  assert.equal(await page.evaluate(() => window.__notices.at(-1)), translations.en.copyFailed);
  await page.locator('#openDesktopLogs').click();
  await page.waitForFunction(() => window.__calls.some(call => call.command === 'open_diagnostics_logs'));
  checks.push({ scenario: 'copy-failure-and-open-logs' });
  await page.evaluate(() => { window.__throwReport = true; });
  await page.locator('#runDesktopDiagnostics').click();
  await page.waitForFunction(() => !document.getElementById('runDesktopDiagnostics').disabled);
  assert.equal(await page.locator('#desktopDiagnosticStatus').textContent(), translations.en.failed);
  assert.equal(await results.isHidden(), true);
  assert.equal(await page.locator('#copyDesktopDiagnostics').isHidden(), true);
  checks.push({ scenario: 'diagnostic-run-failure' });
  assert.deepEqual(errors, [], 'fixture has no uncaught runtime errors');
  console.log(`Desktop diagnostics browser passed: ${checks.length} scenarios. Evidence: ${output}`);
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify({ checks, errors, screenshots }, null, 2));
  await page.close();
  await browser.close();
  await server.close();
}
