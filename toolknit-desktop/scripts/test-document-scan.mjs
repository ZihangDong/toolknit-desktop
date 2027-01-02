import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { applyBatchJob, outputPlan, reconcile, saveItems, startBatchJob } from '../src/features/document-scan/core.js';
import { LAZY_TOOL_SPECS } from '../src/features/lazy-tools.js';
import markup from '../src/features/document-scan/template.js';

const source = { feeder: true, duplex: true, color: [3, 2], dpi: [300, 200], paper: [0, 1] };
const previous = { feeder: true, duplex: true, color: 2, dpi: 200, paper: 1 };
assert.deepEqual(reconcile([source], previous), { settings: previous, source, changed: false });
const flatbed = { ...source, feeder: false, duplex: false, dpi: [300] };
const adjusted = reconcile([flatbed], previous);
assert.equal(adjusted.changed, true);
assert.deepEqual(adjusted.settings, { ...previous, duplex: false, feeder: false, dpi: 300 });
assert.equal(reconcile([source]).changed, false);

const pages = Array.from({ length: 5 }, (_, i) => ({ n: i + 1, rotation: i * 90 % 360, checked: i % 2 === 0 }));
const device = { id: 'usb', alias: '前台', settings: { ...previous } };
const first = startBatchJob(pages, pages[1], 'after', device);
device.alias = '财务室';
device.settings.dpi = 300;
assert.equal(first.label, '前台');
assert.equal(first.settings.dpi, 200);
first.incoming.push({ n: 6 }, { n: 7 });
const order = batch => batch.pages.map(p => p.n);
assert.deepEqual(order(applyBatchJob(first)), [1,2,6,7,3,4,5]);
assert.deepEqual(first.before, pages);
const before = startBatchJob(pages, pages[0], 'before', device);
before.incoming.push({ n: 8 });
assert.deepEqual(order(applyBatchJob(before)), [8,1,2,3,4,5]);
const replace = startBatchJob(pages, pages[2], 'replace', device);
assert.equal(replace.settings.limit, 1);
assert.equal(replace.settings.duplex, false);
replace.incoming.push({ n: 9 });
assert.deepEqual(applyBatchJob(replace).pages, pages);
const confirmed = applyBatchJob(replace, true);
assert.deepEqual(order(confirmed), [1,2,9,4,5]);
assert.equal(confirmed.selected.checked, true);
assert.deepEqual(replace.before, pages);
assert.throws(() => startBatchJob(Array(100), null, 'append', device), /limit/);

const selected = outputPlan(pages.toReversed(), true, '合同.pdf', 'png');
assert.deepEqual(selected.map(i => i.name), ['合同-001.png','合同-002.png','合同-003.png']);
assert.deepEqual(selected.map(i => i.pages[0].n), [5,3,1]);
assert.deepEqual(outputPlan(pages, false, '合同', 'pdf')[0].pages, pages);
for (const name of ['../bad','bad\\x','CON','AUX.txt','bad:stream','.pdf','a.']) {
  assert.throws(() => outputPlan(pages, false, name, 'pdf'), /name/);
}
const attempted = [];
const results = await saveItems(selected, [selected[0].name], async (item, overwrite) => {
  attempted.push(overwrite);
  if (item === selected[1]) throw new Error('full');
  return item.name;
}, () => {});
assert.deepEqual(attempted, [true,false,false]);
assert.equal(results[1].error, 'full');
assert.equal(results[2].path, selected[2].name);

assert.equal(LAZY_TOOL_SPECS['document-scan'].overlayId, 'documentScanOverlay');
const ids = Array.from(markup.matchAll(/ id="([^"]+)"/g), m => m[1]);
assert.equal(new Set(ids).size, ids.length);
const locales = await Promise.all(['zh','en'].map(async lang =>
  JSON.parse(await readFile(new URL('../src/locales/' + lang + '.json', import.meta.url), 'utf8')).home.documentScan));
for (const locale of locales) {
  for (const [, key] of markup.matchAll(/"home.documentScan\.([^"]+)"/g)) assert.ok(locale[key], key);
}
assert.deepEqual(Object.keys(locales[0]), Object.keys(locales[1]));
assert.deepEqual(Object.keys(locales[0].error), Object.keys(locales[1].error));
console.log('Document scan device, batch, retry and locale checks passed');
