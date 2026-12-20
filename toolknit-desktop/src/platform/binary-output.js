const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

/** Reuse native write sessions while keeping each bounded chunk binary. */
export function appendBinarySessionChunk(invoke, { command, sessionId, offset, bytes }) {
  if (!['append_pdf_to_word_chunk_binary', 'append_pdf_compress_chunk_binary'].includes(command)
    || !(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > 2 * 1024 * 1024
    || !Number.isSafeInteger(offset) || offset < 0
    || !(typeof sessionId === 'string' && /^[a-f0-9]{48}$/.test(sessionId)
      || Number.isSafeInteger(sessionId) && sessionId > 0)) throw new Error('Invalid binary chunk');
  const encoded = btoa(JSON.stringify({ sessionId, offset }));
  return invoke(command, bytes, { headers: { 'x-toolknit-chunk': encoded } });
}

/** Send bytes without expanding them into a JSON number array. */
export function writeUniqueBinaryFile(invoke, { directory, fileName, bytes }) {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > MAX_OUTPUT_BYTES) {
    throw new Error('Output file is empty or exceeds the 512MB limit');
  }
  const metadata = new TextEncoder().encode(JSON.stringify({ directory, fileName }));
  if (metadata.length > 6000) throw new Error('Output path is too long');
  const encoded = btoa(String.fromCharCode(...metadata));
  return invoke('write_unique_file_binary', bytes, { headers: { 'x-toolknit-output': encoded } });
}
