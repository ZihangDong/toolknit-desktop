import assert from 'node:assert/strict';
import { pdfCapacityStatus, readPdfPageMode, resolvePdfCapacity, writePdfPageMode } from '../src/core/limits/pdf-capacity.js';
import { validatePptPages } from '../src/features/pdf-to-ppt/core.js';

const gib = value => value * 1024 ** 3;
const resources = (total, available, cores) => ({
  totalMemoryBytes: gib(total), availableMemoryBytes: gib(available), logicalCores: cores, tempAvailableBytes: gib(20)
});

for (const [machine, expected, ordinary, heavy] of [
  [undefined, 'conservative', 200, 100],
  [resources(8, 4, 4), 'standard', 500, 200],
  [resources(16, 8, 8), 'high', 1000, 400],
  [resources(32, 16, 12), 'batch', 2000, 800],
  [resources(32, 7.99, 16), 'standard', 500, 200],
  [resources(32, 16, 3), 'conservative', 200, 100]
]) {
  const capacity = resolvePdfCapacity('auto', machine);
  assert.equal(capacity.tier, expected);
  assert.equal(capacity.ordinary, ordinary);
  assert.equal(capacity.heavy, heavy);
  assert.equal(pdfCapacityStatus(capacity, 'heavy', heavy).result, 'accepted');
  assert.equal(pdfCapacityStatus(capacity, 'heavy', heavy + 1).result, 'page_limit');
}

const values = new Map();
const storage = {
  getItem: key => values.get(key),
  setItem: (key, value) => values.set(key, value)
};
assert.equal(readPdfPageMode(storage), 'auto');
assert.equal(writePdfPageMode('unlimited', storage), 'unlimited');
assert.equal(readPdfPageMode(storage), 'unlimited');
const unrestricted = resolvePdfCapacity('unlimited', resources(8, 4, 4));
assert.equal(unrestricted.heavy, Infinity);
assert.doesNotThrow(() => validatePptPages(201, unrestricted.heavy));
assert.equal(pdfCapacityStatus(unrestricted, 'heavy', 201).result, 'above_recommended');
assert.equal(pdfCapacityStatus(resolvePdfCapacity('unlimited', resources(8, 0.2, 4)), 'heavy', 25).result, 'low_memory');
assert.equal(pdfCapacityStatus(resolvePdfCapacity('unlimited', { ...resources(8, 4, 4), tempAvailableBytes: gib(0.1) }), 'heavy', 25).result, 'low_disk');
assert.equal(pdfCapacityStatus(resolvePdfCapacity('auto', resources(8, 4, 4)), 'heavy', 100, 300).result, 'high_resolution');
assert.equal(writePdfPageMode('invalid', storage), 'auto');
console.log('PDF capacity checks passed for profile boundaries, persistence, unlimited mode, and resource pressure.');
