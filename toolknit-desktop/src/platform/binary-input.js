const MAX_INPUT_BYTES = 500 * 1024 * 1024;

/** Hand a complete input buffer to decoders; isolate subviews from unrelated bytes. */
export function binaryInputBuffer(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('File read requires binary bytes');
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer : bytes.slice().buffer;
}

/** Read a bounded raw response without allocating a JSON number array. */
export async function readLimitedBinaryFile(invoke, { path, maxBytes }) {
  if (typeof path !== 'string' || path.includes('\0') || !Number.isSafeInteger(maxBytes)
    || maxBytes < 1 || maxBytes > MAX_INPUT_BYTES) throw new Error('Invalid file read request');
  const result = await invoke('read_file_binary_limited', { path, maxBytes });
  const bytes = result instanceof ArrayBuffer ? new Uint8Array(result)
    : result instanceof Uint8Array ? result : null;
  if (!bytes) throw new Error('File read requires a binary response');
  if (bytes.byteLength > maxBytes) throw new Error('File exceeds the requested size limit');
  return bytes;
}
