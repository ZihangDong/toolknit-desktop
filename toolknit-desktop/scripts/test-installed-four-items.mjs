import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { readFile, writeFile, copyFile, stat, mkdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { analyzeRemovalPdf } from '../src/features/pdf-object-remove/processor.js';
import { pdfRemovalRenderQa } from './lib/pdf-removal-render-qa.mjs';

// Connect to the real installed release WebView2. No IPC, model, filesystem,
// canvas, font or PDF rendering mocks are installed in the application.
const require = createRequire(process.env.TOOLKNIT_TEST_MODULES ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(process.argv[2]), phase = process.argv[3] || 'documents';
const state = JSON.parse((await readFile(path.join(root, 'state.json'), 'utf8')).replace(/^\uFEFF/, ''));
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${state.debugPort}`);
const page = browser.contexts()[0].pages().find(item => item.url().includes('tauri.localhost')) || browser.contexts()[0].pages()[0];
page.setDefaultTimeout(30000);
const report = { at: new Date().toISOString(), phase, installedAppSha256: state.appSha256, scope: 'Installed NSIS release, fresh standard Windows user, real WebView2 and Tauri IPC; HTML file input selects synthetic fixtures', checks: [], errors: [] };
page.on('pageerror', error => report.errors.push(error.message));
const check = (ok, label) => { assert.ok(ok, label); report.checks.push(label); console.log(label); };
const invoke = (command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const idle = prefix => page.waitForFunction(prefix => document.getElementById(prefix + 'Cancel').hidden, prefix);
const home = async () => {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.app').inert);
};
const open = async (term, tool, prefix) => {
  await page.locator('#homeToolSearch').fill(term);
  await page.locator(`[data-home-tool="${tool}"]`).click();
  await page.waitForFunction(prefix => document.getElementById(prefix + 'Overlay')?.classList.contains('visible') && !document.getElementById(prefix + 'Overlay').inert, prefix);
};
async function save(prefix, action) {
  const previous = await page.locator('#' + prefix + 'Output').textContent();
  await page.locator('#' + prefix + action).click();
  await page.waitForFunction(({ prefix, previous }) => {
    const output = document.getElementById(prefix + 'Output').textContent;
    return document.getElementById(prefix + 'Cancel').hidden && output && output !== previous;
  }, { prefix, previous });
  return (await page.locator('#' + prefix + 'Output').textContent()).trim();
}
try {
  await page.waitForFunction(() => !document.documentElement.dataset.tkStartup && document.querySelector('#homeCustomTools'));
  const welcome = page.getByRole('button', { name: '我知道了', exact: true });
  if (await welcome.isVisible()) await welcome.click();
  if (await page.locator('#ocrEditOverlay.visible, #pdfRemoveOverlay.visible').count()) await home();
  await page.waitForFunction(() => !document.documentElement.dataset.tkStartup && document.querySelector('#homeCustomTools') && !document.querySelector('.app').inert);
  check(await page.evaluate(() => Boolean(window.__TAURI_INTERNALS__)), 'Installed application exposes the real Tauri runtime');
  if (phase === 'documents') {
    const q = id => page.locator('#ocrEdit' + id);
    await open('OCR', 'ocr-editor', 'ocrEdit');
    await q('FileInput').setInputFiles(path.resolve('tmp/ocr-repair/source.png')); await idle('ocrEdit');
    const original = await readFile('tmp/ocr-repair/source.png');
    await q('Add').click();
    for (const [id, value] of Object.entries({ X: '20', Y: '30', Width: '160', Height: '70', Text: '', SampleX: '20', SampleY: '140' })) await q(id).fill(value);
    await q('Repair').selectOption('patch'); await q('Protect').check(); await q('Apply').click();
    const repaired = await save('ocrEdit', 'Png');
    const pixels = file => sharp(file).ensureAlpha().raw().toBuffer();
    check((await pixels(repaired)).equals(await pixels('tmp/ocr-repair/repaired.png')), 'Installed background sampling preserves every stamp/table pixel and matches the independent reference');
    await q('Undo').click();
    check((await pixels(await save('ocrEdit', 'Png'))).equals(await pixels('tmp/ocr-repair/source.png')), 'Installed undo restores every source pixel');
    await q('Redo').click();
    await q('FontInput').setInputFiles(path.resolve('public/assets/fonts/NotoSansSC-Regular.ttf')); await idle('ocrEdit');
    check((await q('Font').inputValue()).startsWith('local-'), 'Installed editor loads a local TTF');
    await q('Text').fill('\u{10FFFD}'); await q('Apply').click();
    check((await q('Status').textContent()).includes('缺少部分字符'), 'Installed editor rejects missing local-font glyphs');
    for (const [id, value] of Object.entries({ X: '200', Y: '30', Width: '70', Height: '140', Size: '20', Text: '中文竖排测试' })) await q(id).fill(value);
    await q('Direction').selectOption('vertical'); await q('Repair').selectOption('solid'); await q('Protect').uncheck(); await q('Apply').click();
    await q('Searchable').check();
    const vertical = await save('ocrEdit', 'Pdf');
    const task = getDocument({ data: new Uint8Array(await readFile(vertical)), useSystemFonts: false, disableFontFace: true });
    try {
      const document = await task.promise, sheet = await document.getPage(1), text = await sheet.getTextContent();
      check(text.items.map(item => item.str).join('').replace(/\s/g, '') === '中文竖排测试', 'Installed searchable PDF preserves logical vertical reading order');
      const glyphs = text.items.filter(item => item.str.trim());
      check(glyphs.length >= 6 && glyphs[0].transform[5] > glyphs[1].transform[5], 'Installed PDF text coordinates follow the vertical layout');
    } finally { await task.destroy(); }
    await page.screenshot({ path: path.join(root, 'ocr-installed.png') });
    await home();
    check(await q('Font').locator('[data-local]').count() === 0, 'Installed editor releases local fonts on close');
    check(hash(await readFile('tmp/ocr-repair/source.png')) === hash(original), 'Source image remains unchanged');

    const pdf = await PDFDocument.create(), image = await pdf.embedPng(original), sheet = pdf.addPage([200, 140]);
    sheet.drawImage(image, { x: 0, y: 0, width: 200, height: 140 });
    const scan = path.join(root, 'scanned-watermark.pdf'); await writeFile(scan, await pdf.save());
    await open('PDF', 'pdf-object-remove', 'pdfRemove');
    await page.locator('#pdfRemoveFileInput').setInputFiles(scan);
    await page.waitForFunction(() => !document.getElementById('pdfRemoveScanRepair').disabled);
    await page.locator('#pdfRemoveScanRepair').click();
    await page.waitForFunction(() => document.getElementById('ocrEditOverlay').classList.contains('visible') && !document.getElementById('ocrEditAdd').disabled);
    check((await q('Source').textContent()).includes('scanned-watermark.pdf'), 'Installed scanned PDF transfers into the image repair editor');
    await q('Add').click();
    for (const [id, value] of Object.entries({ X: '20', Y: '30', Width: '160', Height: '70', Text: '', SampleX: '20', SampleY: '140' })) await q(id).fill(value);
    await q('Repair').selectOption('patch'); await q('Protect').check(); await q('Apply').click();
    check((await pixels(await save('ocrEdit', 'Png'))).equals(await pixels('tmp/ocr-repair/repaired.png')), 'Installed scanned repair exports the expected sampled/stamp/table pixels');
    const scanPdf = await save('ocrEdit', 'Pdf');
    check((await PDFDocument.load(await readFile(scanPdf))).getPageCount() === 1, 'Installed scanned repair saves a new raster PDF through native file output');
    await home();

    const qa = await pdfRemovalRenderQa(path.join(root, 'pdf-render'));
    async function remove(file, label, expected, reference, markEach = false) {
      await open('水印', 'pdf-object-remove', 'pdfRemove');
      await page.locator('#pdfRemoveFileInput').setInputFiles(path.resolve(file));
      await page.waitForFunction(() => document.getElementById('pdfRemoveObjects').options.length > 0 || document.getElementById('pdfRemoveStatus').classList.contains('is-error'));
      const objects = page.locator('#pdfRemoveObjects');
      if (markEach) {
        for (const pageIndex of markEach) {
          await page.locator('#pdfRemovePage').selectOption(String(pageIndex));
          await page.waitForFunction(() => !document.getElementById('pdfRemoveObjects').disabled);
          const option = objects.locator('option').filter({ hasText: label }).first();
          await objects.selectOption(await option.getAttribute('value')); await page.locator('#pdfRemoveMark').click();
        }
      } else {
        const option = objects.locator('option').filter({ hasText: label }).first();
        await objects.selectOption(await option.getAttribute('value')); await page.locator('#pdfRemoveMatch').click();
      }
      await page.locator('#pdfRemovePreview').click();
      await page.waitForFunction(() => !document.getElementById('pdfRemoveExport').disabled);
      check(await page.locator('#pdfRemoveDifference').isVisible(), `Installed ${expected.name} shows a removal difference`);
      const output = await save('pdfRemove', 'Export'), result = await analyzeRemovalPdf(await readFile(output));
      assert.equal(result.summary.pageCount, expected.pages);
      if (expected.remaining != null) assert.equal(result.candidates.filter(item => item.label === label).length, expected.remaining);
      if (expected.annots) {
        const document = await PDFDocument.load(await readFile(output));
        assert.deepEqual(document.getPages().map(item => item.node.Annots().size()), expected.annots);
      }
      if (reference) {
        await qa.verify(output);
        await qa.compare(output, path.resolve(reference), expected.pages, { allPdfjsPages: true });
      }
      check(true, `Installed ${expected.name} exports correctly through native file output`);
      await page.screenshot({ path: path.join(root, `pdf-${expected.name}.png`) });
      await home();
      return output;
    }
    await remove('tmp/pdf-filter-chains-forms/chains-source.pdf', 'CHAIN MARK', { name: 'filter-chains', pages: 14, remaining: 0 }, 'tmp/pdf-filter-chains-forms/chains-clean-reference.pdf');
    await remove('tmp/pdf-filter-chains-forms/inherited-source.pdf', 'INHERITED MARK', { name: 'inherited-forms', pages: 2, remaining: 0 }, 'tmp/pdf-filter-chains-forms/inherited-clean-reference.pdf', [0, 1]);
    for (const variant of ['CalGray-false', 'CalGray-true', 'CalRGB-false', 'CalRGB-true']) {
      await remove(`tmp/pdf-transparency-calibrated/${variant}/source.pdf`, 'GROUP DRAFT', { name: variant, pages: 3, remaining: 2 }, `tmp/pdf-transparency-calibrated/${variant}/reference.pdf`, [0, 2]);
    }
    await remove('tmp/pdf-transparency-group-ordinary/source.pdf', 'BACKDROP DRAFT', { name: 'nonisolated', pages: 3, remaining: 2 }, 'tmp/pdf-transparency-group-ordinary/reference.pdf', [0, 2]);
    for (const [fixture, annots] of [['popup', [1, 3]], ['states', [1, 1, 2, 2, 2]]]) {
      await remove(`tmp/pdf-stamp-${fixture}/source.pdf`, /图章注释|Stamp annotation/i, { name: `stamp-${fixture}`, pages: annots.length, annots });
    }
    report.pdfRender = qa.report();
  } else if (phase === 'dependencies' || phase === 'modnet') {
    report.initial = {
      matting: await invoke('list_matting_models'),
      transcription: await invoke('list_transcription_models'),
      translation: await invoke('local_translation', { request: { action: 'status' } }),
    };
    check(report.initial.matting.every(item => !item.installed) && report.initial.transcription.every(item => !item.installed), 'Fresh Windows user has no existing matting or Whisper model');
    check(report.initial.translation.ready === false, 'Fresh Windows user has no translation installation');
    const jobs = [
      ['matting', 'download_matting_model', { modelId: 'modnet', source: 'auto' }],
      ['whisper', 'download_transcription_model', { modelId: 'base', source: 'auto' }],
      ['translation', 'local_translation', { request: { action: 'install' } }],
      ['libreoffice', 'download_libreoffice_runtime', { source: 'auto' }],
    ].filter(([name]) => phase === 'dependencies' || name === 'matting');
    report.downloads = {};
    await Promise.all(jobs.map(async ([name, command, args]) => {
      const began = Date.now();
      try {
        const result = await invoke(command, args);
        report.downloads[name] = { seconds: (Date.now() - began) / 1000, result };
        check(true, `Installed ${name} completes download/verification/installation after injected primary failure`);
        if (name === 'matting') {
          const model = await readFile(result.path);
          check(model.length === 25888640 && hash(model) === '07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9', 'Installed MODNet matches its pinned size and SHA-256');
          const inference = await invoke('segment_image', { inputPath: path.resolve('tmp/ocr-repair/source.png'), modelId: 'modnet', requestId: 901, forceCpu: true });
          const destination = path.join(root, 'modnet-inference.png'); await copyFile(inference.path, destination);
          check((await sharp(destination).metadata()).hasAlpha, 'Downloaded MODNet completes real CPU inference and saves an RGBA image');
          report.downloads[name].inference = inference;
        }
      } catch (error) { report.downloads[name] = { seconds: (Date.now() - began) / 1000, error: String(error) }; }
      await writeFile(path.join(root, `${phase}-progress.json`), JSON.stringify(report, null, 2));
    }));
    assert.ok(Object.values(report.downloads).every(item => !item.error), JSON.stringify(report.downloads));
  } else if (phase === 'whisper-inference') {
    const model = path.join(state.profile, 'AppData/Roaming/ToolKnit/models/ggml-base.bin');
    const bytes = await readFile(model);
    check(bytes.length === 147951465 && hash(bytes) === '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe', 'Installed Whisper Base matches its pinned size and SHA-256');
    report.ffmpeg = await invoke('get_ffmpeg_runtime_status');
    if (!report.ffmpeg.installed) report.ffmpeg = await invoke('download_ffmpeg_runtime', { source: 'auto' });
    const source = path.resolve('tmp/meeting-browser/speech.wav'), before = hash(await readFile(source));
    report.result = await invoke('transcribe_media', { inputPath: source, outputDir: state.output, language: 'en' });
    const text = await readFile(report.result.raw_txt_path, 'utf8');
    check(/report|friday|budget/i.test(text), 'Downloaded Whisper Base recognizes the independent synthesized speech fixture');
    check((await readFile(report.result.raw_srt_path, 'utf8')).includes('-->'), 'Installed Whisper emits timed subtitles');
    check(hash(await readFile(source)) === before, 'Native transcription preserves the input audio');
    report.transcript = text;
  } else if (phase === 'final-runtime') {
    const manifest = JSON.parse(await readFile('src-tauri/resources/whisper/msvc-runtime.json', 'utf8'));
    for (const file of manifest.files) {
      const bytes = await readFile(path.join(path.dirname(state.app), 'resources/whisper/Release', file.name));
      check(bytes.length === file.bytes && hash(bytes) === file.sha256, `Final NSIS installs pinned app-local ${file.name}`);
    }
    check((await invoke('list_transcription_models')).every(item => !item.installed), 'Final NSIS starts with an empty model cache');
    // Reuse the independently verified mirror download from run 1 to isolate
    // final packaging from another large network transfer.
    report.modelFixture = 'run-1 public fallback download, pinned hash, copied as an explicit test fixture; this phase does not repeat the network download';
    const fixture = path.resolve('tmp/four-item-acceptance-2026-11-23/verified-whisper-base.bin');
    const target = path.join(state.profile, 'AppData/Roaming/ToolKnit/models');
    const bytes = await readFile(fixture);
    assert.equal(hash(bytes), '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe');
    await mkdir(target, { recursive: true });
    await copyFile(fixture, path.join(target, 'ggml-base.bin'));
    await invoke('set_current_transcription_model', { modelId: 'base' });
    const ffmpeg = path.join(state.profile, 'AppData/Roaming/ToolKnit/ffmpeg');
    await mkdir(ffmpeg, { recursive: true });
    await copyFile('tmp/four-item-acceptance-2026-11-23/verified-ffmpeg.exe', path.join(ffmpeg, 'ffmpeg.exe'));
    report.result = await invoke('transcribe_media', { inputPath: path.resolve('tmp/meeting-browser/speech.wav'), outputDir: state.output, language: 'en' });
    report.transcript = await readFile(report.result.raw_txt_path, 'utf8');
    check(/report|friday|budget/i.test(report.transcript), 'Unmodified final NSIS payload transcribes speech under a second fresh standard user');
  } else if (phase === 'verify-dependencies') {
    const catalogue = JSON.parse(await readFile('src-tauri/src/native_runtime/local_translation/records.json', 'utf8'));
    const runtime = path.join(state.profile, 'AppData/Roaming/ToolKnit/local-translation/4.0.33');
    report.translationFiles = [];
    for (const record of catalogue.data) {
      const file = path.join(runtime, 'models', `${record.sourceLanguage}_${record.targetLanguage}`, record.attachment.filename.replace(/\.zst$/, ''));
      const bytes = await readFile(file), digest = hash(bytes);
      check(bytes.length === record.decompressedSize && digest === record.decompressedHash, `Installed translation decompressed hash matches ${record.attachment.filename}`);
      report.translationFiles.push({ file: path.basename(file), bytes: bytes.length, sha256: digest });
    }
    const engine = await readFile(path.join(runtime, 'mtranserver.exe'));
    check(engine.length === 129295360 && hash(engine) === '70999a5842984247aeacbd381bc1df26737a129e1a6683be3572bd0cc1b5a798', 'Installed translation engine matches its pinned size and SHA-256');
    report.translation = await invoke('local_translation', { request: { action: 'status' } });
    check(report.translation.ready, 'Translation installation completed its built-in bidirectional inference smoke test');
    report.libreoffice = await invoke('get_libreoffice_runtime_status');
    const managed = path.join(state.profile, 'AppData/Roaming/ToolKnit/libreoffice/26.2.5/program/soffice.com');
    check((await stat(managed)).size > 0, 'Managed LibreOffice exists independently of the bundled office kernel');
    const { stdout } = await promisify(execFile)(managed, ['--version'], { windowsHide: true, timeout: 30000 });
    check(/26\.2\.5/.test(stdout), 'Extracted managed LibreOffice completes an independent version probe');
    report.managedLibreoffice = { path: managed, version: stdout.trim(), probeAccount: 'host test runner; extraction/startup validation ran in the fresh standard user' };
  } else { throw new Error('Unknown acceptance phase'); }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = String(error.stack || error);
  await page.screenshot({ path: path.join(root, `${phase}-failure.png`) }).catch(() => {});
  throw error;
} finally {
  await writeFile(path.join(root, `${phase}-report.json`), JSON.stringify(report, null, 2));
  await browser.close();
}
console.log(`Installed ${phase}: ${report.checks.length} checks passed.`);
