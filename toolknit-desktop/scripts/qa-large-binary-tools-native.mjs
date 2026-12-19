import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, readFile, access, readdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import JSZip from 'jszip';
import { buildPptDraftPptx } from '../src/ppt-draft-core.js';
import { resolveFfmpeg } from '../cli/lib/ffmpeg-runtime.mjs';

const envTemp = path.resolve(process.env.TEMP || ''), allowed = path.resolve('tmp/test-runs');
assert(process.env.TEMP && process.env.TMP && envTemp === path.resolve(process.env.TMP));
assert(!path.relative(allowed, envTemp).startsWith('..') && !path.isAbsolute(path.relative(allowed, envTemp)));
const root = await mkdtemp(path.join(envTemp, 'large-tools-'));
let exe = path.resolve(process.env.TOOLKNIT_BINARY_QA_EXE || 'src-tauri/target/debug/toolknit-runtime-qa.exe');
if (process.argv.includes('--build') || process.argv.includes('--build-only')) {
  // Only the generated entry is instrumented. Production modules and native IPC
  // run unchanged; the real WebView's frozen internal invoke is never replaced.
  const entry = path.join(root, 'qa-input.html'), dist = path.join(root, 'dist');
  const html = (await readFile('index.html', 'utf8')).replaceAll('"./', '"/');
  await writeFile(entry, html.replace('</body>', `<script type="module">
import {tauriCorePromise,tauriEventPromise} from '/src/platform/tauri-runtime.js';
window.__binaryQaRuntime=tauriCorePromise;
window.__binaryQaDrop=async paths=>(await tauriEventPromise).emitTo({kind:'Webview',label:'main'},'tauri://drag-drop',{paths,position:{x:200,y:200}});
</script></body>`));
  const { build } = await import('vite');
  await build({ build: { outDir: dist, rollupOptions: { input: entry } } });
  await copyFile(path.join(dist, path.relative(process.cwd(), entry)), path.join(dist, 'index.html'));
  const config = JSON.parse(await readFile('src-tauri/tauri.test.conf.json', 'utf8'));
  config.mainBinaryName = 'toolknit-runtime-qa'; config.productName = 'ToolKnit Runtime QA'; config.identifier = 'com.toolknit.runtimeqa';
  config.app.windows[0].devtools = false;
  config.build = { frontendDist: path.relative(path.resolve('src-tauri'), dist).replaceAll('\\', '/'), beforeBuildCommand: '' };
  const configPath = path.join(root, 'tauri.json');
  await writeFile(configPath, JSON.stringify(config, null, 2));
  let output = '';
  const buildProcess = spawn(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'build', '--debug', '--no-bundle', '--features', 'qa-devtools', '--config', configPath],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  buildProcess.stdout.on('data', chunk => output += chunk); buildProcess.stderr.on('data', chunk => output += chunk);
  const code = await new Promise((resolve, reject) => { buildProcess.on('error', reject); buildProcess.on('exit', resolve); });
  await writeFile(path.join(root, 'native-build.log'), output); assert.equal(code, 0, output.slice(-6000));
  exe = path.join(root, 'toolknit-runtime-qa.exe');
  await copyFile('src-tauri/target/debug/toolknit-runtime-qa.exe', exe);
  if (process.argv.includes('--build-only')) { console.log(`Large binary QA executable: ${exe}`); process.exit(0); }
}
await access(exe);
const modules = process.env.TOOLKNIT_TEST_MODULES;
const require = createRequire(modules ? path.join(modules, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const ffmpeg = process.env.TOOLKNIT_FFMPEG || await resolveFfmpeg();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = value => path.resolve(value.replace(/^\\\\\?\\/, '')).toLowerCase();
const report = { executable: exe, root, kind: 'Actual production tools in fresh native WebView2 processes; native drop path is injected through the actual Tauri Webview event',
  fixtureDesign: 'Valid PPTX with stored inert ZIP member, PDF with inert catalog stream, WAV with JUNK chunk. Near-limit input transport is exercised; visible documents/audio are deliberately small, so these are not worst-case content complexity benchmarks.',
  measurement: 'IPC timing excludes SHA-256 and downstream processing. End-to-end time includes hash instrumentation and native export. Memory includes SHA-256 instrumentation and processing; periodic sampling may miss brief peaks.',
  fixtures: [], cases: [], errors: [] };
const fixtures = {};
await writeFile(path.join(root, 'corrupt.pdf'), 'not a PDF; transport must preserve these bytes');
async function fixture(name, bytes, limit) {
  const file = path.join(root, name); await writeFile(file, bytes);
  const item = { file, bytes: bytes.length, limit, sha256: sha(bytes) };
  assert(item.bytes <= limit); report.fixtures.push(item); fixtures[name] = item;
}
for (const mib of [64, 150]) {
  const doc = await PDFDocument.create(); doc.addPage([260, 240]).drawText('ToolKnit binary acceptance', { x: 20, y: 170, size: 13 });
  doc.catalog.set(PDFName.of('ToolKnitAcceptancePayload'), doc.context.register(doc.context.stream(new Uint8Array(mib * 1024 * 1024 - 8192).fill(32))));
  const bytes = await doc.save({ useObjectStreams: false });
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
  await fixture(`${mib}MiB.pdf`, bytes, mib * 1024 * 1024);
}
{
  // Use the application's real PPTX generator and installed dependencies.
  const deck = await buildPptDraftPptx({ ready: true, title: 'ToolKnit binary acceptance',
    subtitle: 'Large input transport', audience: 'QA', purpose: 'Verify binary IPC',
    narrative: { communication_job: 'Verify native input.', arc: 'Input, process, export', central_takeaway: 'Bytes remain intact.' },
    design: { style: 'minimal', visual_system: 'plain', color_hint: 'black and white', font_hint: 'Arial' },
    slides: Array.from({ length: 3 }, (_, index) => ({ page: index + 1,
      type: ['title', 'content', 'closing'][index], title: 'ToolKnit binary acceptance',
      claim: 'Preserve bytes', body: ['Read the complete file.'], visual_suggestion: 'Text only',
      speaker_note: 'Check the exported text.', transition: 'Continue', data_needed: [] })),
    quality_check: { missing_info: [], risks: [], next_steps: [] } });
  const zip = await JSZip.loadAsync(deck.bytes);
  const base = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
  zip.file('toolknit-acceptance-padding.bin', new Uint8Array(200 * 1024 * 1024 - base.length - 8192), { compression: 'STORE' });
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
  await fixture('200MiB.pptx', bytes, 200 * 1024 * 1024);
}
{
  const sampleRate = 22050, samples = sampleRate * 2, junk = 100 * 1024 * 1024 - 44 - 8 - samples * 2;
  const bytes = Buffer.alloc(44 + 8 + junk + samples * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('JUNK', 36); bytes.writeUInt32LE(junk, 40);
  bytes.write('data', 44 + junk); bytes.writeUInt32LE(samples * 2, 48 + junk);
  for (let i = 0; i < samples; i++) bytes.writeInt16LE(Math.round(Math.sin(i / sampleRate * Math.PI * 880) * 12000), 52 + junk + i * 2);
  await fixture('100MiB.wav', bytes, 100 * 1024 * 1024);
}
const scenarios = [
  { tool: 'ppt-text', input: '200MiB.pptx', pick: '#pptTextCta', ready: '#pptTextExportBtn:not([hidden]):not([disabled])', export: '#pptTextExportBtn', success: '#pptTextSuccessOverlay.visible' },
  { tool: 'pdf-compress', input: '150MiB.pdf', pick: '#pdfCompressCta', ready: '#pdfCompressProcessBtn', export: '#pdfCompressProcessBtn', success: '#pdfCompressSuccessOverlay.visible' },
  { tool: 'audio-clip', input: '100MiB.wav', pick: '#audioClipCta', ready: '#audioClipExportBtn', export: '#audioClipExportBtn', success: '#audioClipSuccessOverlay.visible' },
  { tool: 'pdf-to-word', input: '64MiB.pdf', pick: '#pdfWordEmptyPick', success: '#pdfWordSuccessOverlay.visible' },
  { tool: 'pdf-to-scan', input: '64MiB.pdf', pick: '#pdfScanPick', ready: '#pdfScanExport:not([disabled])', export: '#pdfScanExport', success: '#pdfScanSuccessOverlay.visible' },
  { tool: 'tool-workflows', input: '150MiB.pdf', pick: '[data-action="pick-flow"]', ready: '[data-action="run-flow"]:not([disabled])', export: '[data-action="run-flow"]' },
];
const only = process.env.TOOLKNIT_LARGE_QA_ONLY?.split(',');
let debugPort = Number(process.env.TOOLKNIT_LARGE_QA_PORT || 42729);
for (const scenario of scenarios.filter(item => !only || only.includes(item.tool))) {
  const input = fixtures[scenario.input], item = { ...scenario, input, debugPort: debugPort++ }, prefix = path.join(root, scenario.tool);
  let app, browser, page, samplerDone;
  const appData = `${prefix}-app-data`; await mkdir(appData, { recursive: true });
  try {
    app = spawn(exe, [], { cwd: path.dirname(exe), windowsHide: true, stdio: 'ignore', env: { ...process.env,
      TOOLKNIT_QA_APP_DATA_DIR: appData, TOOLKNIT_QA_DEBUG_PORT: String(item.debugPort) } });
    app.on('error', error => report.errors.push(String(error)));
    for (let tries = 0; tries < 100; tries++) {
      assert.equal(app.exitCode, null, 'QA app remains running');
      try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${item.debugPort}`, { timeout: 1000 }); break; } catch { await sleep(200); }
    }
    assert(browser, 'Native WebView CDP is reachable');
    for (let tries = 0; tries < 100; tries++) {
      page = browser.contexts().flatMap(context => context.pages()).find(candidate => /tauri\.localhost/.test(candidate.url()));
      if (page) break; await sleep(100);
    }
    assert(page); page.setDefaultTimeout(20000);
    const pageErrors = []; page.on('pageerror', error => pageErrors.push(error.message));
    await page.waitForFunction(() => !document.querySelector('#appStartupMask') && window.__TAURI_INTERNALS__, { timeout: 30000 });
    await page.evaluate(() => localStorage.setItem('toolknit_release_notice_acknowledged_version','3.4.0'));
    await page.reload();
    await page.waitForFunction(() => !document.querySelector('#appStartupMask') && !document.querySelector('#releaseAnnouncement.visible'), { timeout: 30000 });
    const nativePaths = await page.evaluate(async outputDir => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const paths = Object.fromEntries(await Promise.all(Object.entries({ config: 13, data: 14, localData: 15, cache: 16, log: 17 })
        .map(async ([name, directory]) => [name, await invoke('plugin:path|resolve_directory', { directory })])));
      await invoke('set_output_root', { outputDir }); return { paths, outputRoot: await invoke('get_output_root') };
    }, root);
    for (const [name, value] of Object.entries(nativePaths.paths)) assert.equal(canonical(value), canonical(path.join(appData, name === 'cache' ? 'caches' : name === 'log' ? 'logs' : '')));
    assert.equal(canonical(nativePaths.outputRoot), canonical(root));
    const configFile = path.join(appData, 'output-location.json');
    assert.equal(canonical(JSON.parse(await readFile(configFile, 'utf8')).output_root), canonical(root));
    const profile = path.join(appData, 'EBWebView'), logFiles = await readdir(nativePaths.paths.log);
    assert((await readdir(profile)).length && logFiles.some(name => name.endsWith('.log')));
    item.dataIsolation = { root: appData, temporary: envTemp, paths: nativePaths.paths, configFile, webviewProfile: profile, logFiles, passed: true };
    await page.evaluate(async ({ input, multiple }) => {
      const runtime = await window.__binaryQaRuntime;
      if (!runtime) throw Error('QA build must expose platform runtime through temporary entry');
      const actual = runtime.invoke;
      window.__largeQa = { reads: [], writes: [], calls: [], failures: [], dialogs: 0 };
      runtime.invoke = async (command, args, options) => {
        const state = window.__largeQa; state.calls.push(command);

        const start = performance.now(), startedAt = Date.now();
        try {
          const result = await actual(command, args, options);
          if (command === 'read_file_binary_limited') {
            const ipcMs = performance.now() - start, endedAt = Date.now();
            const bytes = new Uint8Array(result);
            const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
            state.reads.push({ path: args.path, maxBytes: args.maxBytes, bytes: bytes.length, responseKind: result instanceof ArrayBuffer ? 'ArrayBuffer' : typeof result, ipcMs, startedAt, endedAt, sha256: hash, readyAt: Date.now() });
          }
          if (['write_unique_file_binary', 'finalize_pdf_to_word_write', 'finalize_pdf_enhance_write', 'finalize_pdf_compress_write'].includes(command) && typeof result === 'string') state.writes.push(result);
          if (command === 'trim_audio' && result?.output_path) state.writes.push(result.output_path);
          return result;
        } catch (error) { state.failures.push({ command, error: String(error) }); throw error; }
      };
    }, { input, multiple: scenario.tool === 'pdf-compress' || scenario.tool === 'tool-workflows' });
    const sampler = spawn('powershell.exe', ['-NoProfile', '-File', path.resolve('scripts/lib/sample-native-memory.ps1'),
      '-RootProcessId', String(app.pid), '-OutputPath', `${prefix}-memory.json`, '-ReadyPath', `${prefix}-ready.json`, '-StopPath', `${prefix}-stop`],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let samplerError = ''; sampler.stderr.on('data', data => samplerError += data);
    samplerDone = new Promise(resolve => sampler.once('exit', code => resolve({ code, error: samplerError })));
    for (let tries = 0; tries < 100; tries++) { try { await access(`${prefix}-ready.json`); break; } catch { await sleep(100); } }
    await access(`${prefix}-ready.json`); item.samplerStartedAt = Date.now();
    await page.locator(`[data-tool="${scenario.tool}"]`).first().evaluate(node => node.click());
    await page.waitForSelector(scenario.pick, { state: 'visible' });
    if (scenario.tool === 'tool-workflows') await page.locator('[data-workflow-form] [name="input"]').selectOption('pdf');
    await page.waitForTimeout(500);
    item.startedAt = Date.now(); await page.evaluate(file => window.__binaryQaDrop([file]), input.file);
    if (scenario.ready) await page.waitForSelector(scenario.ready, { state: 'visible', timeout: 90000 });
    if (scenario.tool === 'pdf-compress') await page.locator('#pdfCompressModeOptions [data-mode="raster"]').evaluate(node => node.click());
    if (scenario.export) { await page.locator(scenario.export).waitFor({ state: 'visible' }); await page.locator(scenario.export).evaluate(node => node.click()); }
    if (scenario.success) await page.waitForSelector(scenario.success, { state: 'visible', timeout: 90000 });
    else await page.waitForFunction(() => window.__largeQa.writes.length > 0);
    item.completedAt = Date.now(); item.endToEndMs = item.completedAt - item.startedAt;
    item.observed = await page.evaluate(() => window.__largeQa);
    assert.equal(item.observed.failures.length, 0, JSON.stringify(item.observed.failures));
    const read = item.observed.reads.find(read => canonicalBrowserPath(read.path) === canonicalBrowserPath(input.file));
    function canonicalBrowserPath(value) { return value.replaceAll('\\', '/').toLowerCase(); }
    assert(read, 'Actual tool used binary input'); assert.equal(read.responseKind, 'ArrayBuffer'); assert.equal(read.bytes, input.bytes); assert.equal(read.sha256, input.sha256);
    item.ipcMs = read.ipcMs; item.processingAndExportAfterHashMs = item.completedAt - read.readyAt;
    item.outputs = [];
    for (const file of item.observed.writes) {
      const bytes = await readFile(file); assert(bytes.length); item.outputs.push({ file, bytes: bytes.length, sha256: sha(bytes) });
      if (/\.pdf$/i.test(file)) assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
      if (/\.docx$/i.test(file)) {
        const zip = await JSZip.loadAsync(bytes), xml = await zip.file('word/document.xml').async('string');
        assert(xml.includes('ToolKnit') && xml.includes('acceptance'));
      }
      if (/\.(md|txt)$/i.test(file)) assert(bytes.toString('utf8').includes('ToolKnit binary acceptance'));
      if (/\.wav$/i.test(file)) {
        const probe = spawnSync(ffmpeg, ['-i', file, '-f', 'null', '-'], { encoding: 'utf8', windowsHide: true });
        item.ffmpeg = ffmpeg;
        assert.equal(probe.status, 0, probe.stderr);
      }
    }
    assert(item.outputs.length, 'Actual tool exported a real file'); assert.deepEqual(pageErrors, []); item.pageErrors = pageErrors;
    await page.screenshot({ path: `${prefix}-success.png` });
    const beforeBoundary = (await readdir(root)).sort();
    item.nativeBoundaryChecks = await page.evaluate(async ({ input, directory, corrupt, tool, output }) => {
      // Call the real, frozen native transport directly, bypassing instrumentation.
      const invoke = window.__TAURI_INTERNALS__.invoke, checks = [];
      const rejects = async (name, callback) => {
        let error; try { await callback(); } catch (failure) { error = String(failure); }
        if (!error) throw Error(`${name}: native command unexpectedly succeeded`);
        checks.push({ name, error });
      };
      await rejects('input exceeds caller limit', () => invoke('read_file_binary_limited', { path: input.file, maxBytes: input.bytes - 1 }));
      await rejects('zero input limit', () => invoke('read_file_binary_limited', { path: input.file, maxBytes: 0 }));
      await rejects('absolute input cap', () => invoke('read_file_binary_limited', { path: input.file, maxBytes: 500 * 1024 * 1024 + 1 }));
      await rejects('directory input', () => invoke('read_file_binary_limited', { path: directory, maxBytes: 1024 }));
      const corruptBytes = await invoke('read_file_binary_limited', { path: corrupt, maxBytes: 1024 });
      if (!(corruptBytes instanceof ArrayBuffer) || new TextDecoder().decode(corruptBytes) !== 'not a PDF; transport must preserve these bytes') throw Error('corrupt input bytes changed');
      checks.push({ name: 'corrupt input bytes preserved for decoder', passed: true });
      if (!['pdf-to-word', 'pdf-compress'].includes(tool)) return checks;
      const word = tool === 'pdf-to-word', prefix = word ? 'pdf_to_word' : 'pdf_compress';
      const data = new Uint8Array(await invoke('read_file_binary_limited', { path: output, maxBytes: 2 * 1024 * 1024 }));
      const begin = () => invoke(`begin_${prefix}_write`, word
        ? { directory, fileName: 'boundary.docx', expectedBytes: data.length }
        : { inputPath: input.file, directory, expectedBytes: data.length, targetBytes: null });
      const sessionId = await begin(), command = `append_${prefix}_chunk_binary`;
      const options = patch => ({ headers: { 'x-toolknit-chunk': btoa(JSON.stringify({ sessionId, offset: 0, ...patch })) } });
      const discard = () => invoke(`discard_${prefix}_write`, { sessionId });
      try {
        await rejects('missing metadata header', () => invoke(command, data.subarray(0, 1)));
        await rejects('malformed metadata base64', () => invoke(command, data.subarray(0, 1), { headers: { 'x-toolknit-chunk': '%' } }));
        await rejects('oversized metadata header', () => invoke(command, data.subarray(0, 1), { headers: { 'x-toolknit-chunk': 'a'.repeat(513) } }));
        await rejects('unknown metadata field', () => invoke(command, data.subarray(0, 1), options({ extra: true })));
        await rejects('negative offset', () => invoke(command, data.subarray(0, 1), options({ offset: -1 })));
        await rejects('JSON body rejected', () => invoke(command, { bytes: [1] }, options()));
        await rejects('empty raw body rejected', () => invoke(command, new Uint8Array(), options()));
        await rejects('chunk exceeds 2 MiB', () => invoke(command, new Uint8Array(2 * 1024 * 1024 + 1), options()));
        await rejects('wrong initial offset', () => invoke(command, data.subarray(0, 1), options({ offset: 1 })));
        await invoke(command, data.subarray(0, 1), options());
        checks.push({ name: 'valid raw chunk accepted after malformed requests', passed: true });
        await rejects('repeated offset', () => invoke(command, data.subarray(0, 1), options()));
        await discard(); await discard();
        checks.push({ name: 'discard is idempotent', passed: true });
        await rejects('append after discard', () => invoke(command, data.subarray(0, 1), options({ offset: 1 })));
        await rejects('finalize after discard', () => invoke(`finalize_${prefix}_write`, { sessionId }));
      } finally { await discard(); }
      const incompleteSession = await begin();
      try {
        await rejects('incomplete session cannot publish', () => invoke(`finalize_${prefix}_write`, { sessionId: incompleteSession }));
      } finally { await invoke(`discard_${prefix}_write`, { sessionId: incompleteSession }); }
      return checks;
    }, { input, directory: root, corrupt: path.join(root, 'corrupt.pdf'), tool: scenario.tool, output: item.outputs[0].file });
    assert.deepEqual((await readdir(root)).sort(), beforeBoundary, 'Rejected/cancelled native sessions leave no temporary or published files');
    item.nativeBoundaryChecks.push({ name: 'no files left by rejected/cancelled sessions', passed: true });
    item.passed = true;
  } catch (error) {
    item.error = String(error); report.errors.push(`${scenario.tool}: ${error}`);
    if (page) { item.observed = await page.evaluate(() => window.__largeQa).catch(() => null); await page.screenshot({ path: `${prefix}-failure.png` }).catch(() => {}); }
  } finally {
    await writeFile(`${prefix}-stop`, 'stop');
    if (samplerDone) { const outcome = await samplerDone; assert.equal(outcome.code, 0, outcome.error); item.memory = JSON.parse((await readFile(`${prefix}-memory.json`, 'utf8')).replace(/^\uFEFF/, '')); }
    await browser?.close().catch(() => {});
    if (app?.exitCode === null && app?.signalCode === null) { const stopped = new Promise(resolve => app.once('exit', resolve)); app.kill(); await stopped; }
    report.cases.push(item); await writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ tool: scenario.tool, bytes: input.bytes, ipcMs: item.ipcMs, endToEndMs: item.endToEndMs, error: item.error, nativePeak: item.memory?.peakSampledNativeWorkingSetBytes, webviewPeak: item.memory?.peakSampledWebviewWorkingSetBytes }));
    await sleep(500);
  }
}
console.log(`Large binary tool report: ${path.join(root, 'report.json')}`);
assert.equal(report.errors.length, 0, JSON.stringify(report.errors));
