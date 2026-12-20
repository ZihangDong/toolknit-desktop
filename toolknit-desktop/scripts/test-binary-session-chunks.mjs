import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendBinarySessionChunk } from '../src/platform/binary-output.js';
import { diagnoseInvoke } from '../src/platform/invoke-diagnostics.js';
import { publishWord } from '../src/features/pdf-to-word/processor.js';
import { createPdfCompressProcessor, PdfCompressCancelledError } from '../src/features/pdf-compress/processor.js';
import { tauriCorePromise } from '../src/platform/tauri-runtime.js';

const sessionId = 'ab'.repeat(24), bytes = new Uint8Array(2 * 1024 * 1024 + 183);
for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
const hash = value => createHash('sha256').update(value).digest('hex');
for (const failure of [null, 'begin', 'append', 'finalize', 'cancel-begin', 'cancel-append']) {
  let cancelled = false, written = 0, discarded = 0, finalized = false;
  const chunks = [], calls = [];
  const operation = { check() { if (cancelled) throw Error('cancelled'); } };
  const invoke = async (command, args, options) => {
    calls.push(command);
    if (command === 'begin_pdf_to_word_write') {
      assert.equal(args.expectedBytes, bytes.length);
      if (failure === 'begin') throw Error('begin failed');
      if (failure === 'cancel-begin') cancelled = true;
      return sessionId;
    }
    if (command === 'append_pdf_to_word_chunk_binary') {
      assert(args instanceof Uint8Array); assert.equal(args.buffer, bytes.buffer);
      const metadata = JSON.parse(atob(options.headers['x-toolknit-chunk']));
      assert.deepEqual(metadata, { sessionId, offset: written });
      assert(args.length <= 2 * 1024 * 1024);
      if (failure === 'append') throw Error('disk full');
      chunks.push(args); written += args.length;
      if (failure === 'cancel-append') cancelled = true;
      return;
    }
    if (command === 'finalize_pdf_to_word_write') {
      if (failure === 'finalize') throw Error('validation failed');
      finalized = true; assert.equal(written, bytes.length);
      assert.equal(hash(Buffer.concat(chunks)), hash(bytes)); return 'C:/output/result.docx';
    }
    if (command === 'discard_pdf_to_word_write') { discarded++; return; }
    throw Error(command);
  };
  const task = publishWord({ bytes, name: 'result.docx', isTauri: true,
    getOutputDir: async () => 'C:/output', operation, native: Promise.resolve({ invoke }) });
  if (failure) await assert.rejects(task); else assert.equal(await task, 'C:/output/result.docx');
  assert.equal(discarded, failure && failure !== 'begin' ? 1 : 0);
  assert.equal(finalized, !failure); assert.equal(operation.nativeCancel, null);
  if (failure?.startsWith('cancel')) assert(!calls.includes('finalize_pdf_to_word_write'));
}
for (const patch of [{ bytes: new Uint8Array() }, { bytes: new Uint8Array(2 * 1024 * 1024 + 1) },
  { bytes: [1] }, { offset: -1 }, { offset: 1.5 }, { command: 'other' }, { sessionId: 'invalid' }]) {
  assert.throws(() => appendBinarySessionChunk(() => assert.fail('must not invoke'), {
    command: 'append_pdf_to_word_chunk_binary', sessionId, offset: 0, bytes: bytes.subarray(0, 1), ...patch
  }), /Invalid binary chunk/);
}
const raw = bytes.subarray(0, 42), reports = [];
const tracked = diagnoseInvoke(async (command, args, options) => {
  if (command === 'record_tool_failure') { reports.push(args); return; }
  assert.equal(args, raw, 'diagnostics preserve raw body identity');
  assert.equal(options.headers['x-toolknit-chunk'], 'metadata');
  assert.equal(options.headers['x-toolknit-incident'], 'tk-test');
  throw Error('pdf-compress:output-path');
}, () => true, { createId: () => 'tk-test' });
await assert.rejects(tracked('append_pdf_compress_chunk_binary', raw,
  { headers: { 'x-toolknit-chunk': 'metadata' } }), /output-path/);
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(reports[0].incidentId, 'tk-test');
// A changed file and a cancelled raw read must stop before loading the PDF
// decoder or opening a write session. These exercise the actual processor.
const runtime = await tauriCorePromise, originalInvoke = runtime.invoke;
try {
  for (const scenario of ['changed-file', 'cancel-after-read']) {
    const calls = [], operation = { cancelled: false, isCurrent: () => true };
    runtime.invoke = async command => {
      calls.push(command);
      if (command === 'get_file_size') return 1024;
      if (command === 'read_file_binary_limited') {
        if (scenario === 'cancel-after-read') operation.cancelled = true;
        return new ArrayBuffer(1025);
      }
      assert.fail(`Unexpected command before decoder: ${command}`);
    };
    const processor = createPdfCompressProcessor({ isTauri: true, getOutputDir: async () => 'C:/output' });
    const task = processor.run({ files: [{ name: 'changed.pdf', path: 'C:/input/changed.pdf' }], mode: 'raster', operation });
    if (scenario === 'cancel-after-read') await assert.rejects(task, PdfCompressCancelledError);
    else {
      const result = await task;
      assert.equal(result.errors.length, 1);
      assert.equal(result.errors[0].error.message, 'pdf-compress:input-changed');
      assert.equal(result.results[0].outputPath, '');
    }
    assert.deepEqual(calls, ['get_file_size', 'read_file_binary_limited']);
    processor.dispose();
  }
} finally { runtime.invoke = originalInvoke; }
console.log('Binary sessions: multi-chunk content/offsets, zero-copy views, begin/append/finalize failures, cancellation cleanup, changed-file/late-cancel rejection before PDF decoding, metadata limits and raw-safe diagnostics passed.');
