import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { calculateInterest } from '../src/features/interest-calculator/core.js';
import { createInterestCsv } from '../src/features/interest-calculator/report.js';
import { createInterestExporter } from '../src/features/interest-calculator/exporter.js';

const parameters = { principal: 10000, annualRate: 0, termYears: 100, mode: 'compound', frequency: 'monthly' };
const result = calculateInterest(parameters);
let englishCsv;
for (const locale of ['zh', 'en']) {
  const messages = JSON.parse(await readFile(new URL(`../src/locales/${locale}.json`, import.meta.url), 'utf8'));
  const translate = key => {
    const value = key.split('.').reduce((value, part) => value?.[part], messages);
    assert.equal(typeof value, 'string', key);
    return value;
  };
  const csv = createInterestCsv({ parameters, result, translate });
  const lines = csv.split('\r\n');
  assert(csv.startsWith('\uFEFF'));
  assert(csv.includes('"CNY"'));
  assert(csv.includes('"10000.00"'));
  const data = lines.filter(line => /^"\d+","\d+\.\d{2}","\d+\.\d{2}","\d+\.\d{2}"$/.test(line));
  assert.equal(data.length, 1200, 'full export is independent of visible page size');
  assert.equal(data[0], '"1","10000.00","0.00","10000.00"');
  assert.equal(data.at(-1), '"1200","0.00","0.00","10000.00"');
  assert(csv.includes(translate('home.interestCalc.compoundAssumptions')));
  if (locale === 'en') englishCsv = csv;
}
const quoted = createInterestCsv({ parameters, result, translate: () => 'Text, with "quotes"\nand a newline' });
assert(quoted.includes('"Text, with ""quotes""\nand a newline"'));

const calls = [];
const save = createInterestExporter({ isTauri: true, getOutputDir: async folder => {
  assert.equal(folder, 'Interest_Calculator'); return 'C:/synthetic/Interest_Calculator';
}, getInvoke: async () => async (command, bytes, options) => {
  calls.push({ command, bytes, options }); return 'C:/synthetic/Interest_Calculator/interest-calculation_1.csv';
} });
assert.equal(await save(englishCsv), 'C:/synthetic/Interest_Calculator/interest-calculation_1.csv');
assert.equal(calls.length, 1);
assert.equal(calls[0].command, 'write_unique_file_binary', 'native export uses the existing collision-safe output writer');
assert(calls[0].bytes instanceof Uint8Array);
assert.deepEqual(Buffer.from(calls[0].bytes), Buffer.from(englishCsv, 'utf8'));
assert.deepEqual(JSON.parse(Buffer.from(calls[0].options.headers['x-toolknit-output'], 'base64').toString()), {
  directory: 'C:/synthetic/Interest_Calculator', fileName: 'interest-calculation.csv'
});

let downloaded;
await createInterestExporter({ download: (blob, name) => { downloaded = { blob, name }; } })(englishCsv);
assert.equal(downloaded.name, 'interest-calculation.csv');
assert.deepEqual(Buffer.from(await downloaded.blob.arrayBuffer()), Buffer.from(englishCsv, 'utf8'));
let inactive = false;
const stopped = createInterestExporter({ isTauri: true, getOutputDir: async () => { inactive = true; return 'C:/synthetic'; },
  assertActive: () => { if (inactive) throw new Error('inactive'); }, getInvoke: () => { throw new Error('must not invoke after close'); } });
await assert.rejects(stopped(englishCsv), /inactive/);
await assert.rejects(createInterestExporter({ isTauri: true, getOutputDir: async () => 'C:/synthetic',
  getInvoke: async () => async () => { throw new Error('disk full'); } })(englishCsv), /disk full/);
console.log('Interest CSV export passed: all 1200 rows, UTF-8 BOM, localized metadata, quoting, binary native output, browser bytes, cancellation and write failures.');
