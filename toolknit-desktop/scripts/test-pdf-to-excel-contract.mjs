import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { LAZY_TOOL_SPECS } from '../src/features/lazy-tools.js';
import markup from '../src/features/pdf-to-excel/template.js';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const spec = LAZY_TOOL_SPECS['pdf-to-excel'];
const { PDF_TO_EXCEL_MAX_INPUT_BYTES } = await import('../src/features/pdf-to-excel/limits.js');
assert.equal(spec?.overlayId, 'pdfToExcelOverlay');
assert.equal(spec?.init, 'initPdfToExcelTool');
assert.equal(PDF_TO_EXCEL_MAX_INPUT_BYTES, 50 * 1024 * 1024);
assert.equal((await spec.markup()).default, markup);

const home = await read('index.html');
assert.equal((home.match(/data-tool="pdf-to-excel"/g) || []).length, 1);
assert.match(home, /data-tool="pdf-to-excel" role="button" tabindex="0"/);
assert.match(spec.load.toString(), /\.\/pdf-to-excel\/tool\.js/);

for (const language of ['zh', 'en']) {
  const dictionary = JSON.parse(await read(`src/locales/${language}.json`));
  for (const [, key] of markup.matchAll(/data-i18n(?:-aria-label|-title)?="([^"]+)"/g)) {
    const value = key.split('.').reduce((current, part) => current?.[part], dictionary);
    assert.equal(typeof value, 'string', `${language}:${key}`);
    assert(value.trim());
  }
  assert(dictionary.home.toolNames.pdfToExcel);
}

console.log('PASS PDF to Excel home entry, lazy registration, and bilingual workspace strings');
