import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { readLimitedBinaryFile, binaryInputBuffer } from '../src/platform/binary-input.js';

const request = { path: 'C:/audit/source.pdf', maxBytes: 24 * 1024 * 1024 };
const raw = Uint8Array.from([0, 1, 127, 128, 255]);
const view = raw.subarray(1, 4);
assert.equal(await readLimitedBinaryFile(async (command, args) => {
  assert.equal(command, 'read_file_binary_limited'); assert.deepEqual(args, request); return raw.buffer;
}, request).then(bytes => bytes.buffer), raw.buffer, 'raw responses retain their buffer without a copy');
assert.equal(await readLimitedBinaryFile(async () => view, request), view);
assert.equal(binaryInputBuffer(raw), raw.buffer);
assert.deepEqual(new Uint8Array(binaryInputBuffer(view)), view);
assert.notEqual(binaryInputBuffer(view), raw.buffer);
assert.throws(() => binaryInputBuffer([1]), /binary bytes/);
await assert.rejects(readLimitedBinaryFile(async () => Array.from(raw), request), /binary response/);
await assert.rejects(readLimitedBinaryFile(async () => raw, { ...request, maxBytes: 4 }), /size limit/);
for (const patch of [{ path: 'x\0.pdf' }, { maxBytes: 0 }, { maxBytes: 1.5 }, { maxBytes: 500 * 1024 * 1024 + 1 }]) {
  await assert.rejects(readLimitedBinaryFile(() => { throw new Error('must reject before invoking'); }, { ...request, ...patch }), /Invalid file read/);
}
const pdf = await PDFDocument.create(); pdf.addPage(); const valid = await pdf.save();
const bytes = await readLimitedBinaryFile(async () => valid.buffer.slice(valid.byteOffset,valid.byteOffset+valid.byteLength), request);
assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
const corrupt = await readLimitedBinaryFile(async () => raw.buffer, request);
assert.deepEqual(corrupt, raw); await assert.rejects(PDFDocument.load(corrupt), /No PDF header/);
for (const file of ['pdf-to-ppt/controller.js', 'ocr-editor/input.js', 'pdf-object-remove/controller.js']) {
  const source = await readFile(new URL(`../src/features/${file}`, import.meta.url), 'utf8');
  assert(source.includes('readLimitedBinaryFile('), `${file} reads binary input`);
  assert(!source.includes("invoke('read_file_bytes_limited'"), `${file} avoids JSON input arrays`);
}
async function sources(directory) {
  const entries = await readdir(directory, {withFileTypes:true});
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? sources(new URL(entry.name+'/',directory)) : entry.name.endsWith('.js') ? [new URL(entry.name,directory)] : []))).flat();
}
for (const url of await sources(new URL('../src/',import.meta.url))) {
 const source = await readFile(url,'utf8');
 if(url.pathname.endsWith('/platform/binary-input.js')) continue;
 assert(!/invoke\('read_file_bytes(?:_limited)?'/.test(source), `${url.pathname} must use bounded binary input`);
}
console.log('Binary input: buffer identity/subviews, bounds, invalid responses, valid/corrupt PDF and all source IPC migrations passed.');
