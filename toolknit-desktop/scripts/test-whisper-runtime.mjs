import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const directory = 'src-tauri/resources/whisper/Release';
const manifest = JSON.parse(await readFile('src-tauri/resources/whisper/msvc-runtime.json', 'utf8'));
const tauri = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'));
const supplied = new Set(manifest.files.map(file => file.name.toLowerCase()));
function imports(bytes) {
  assert.equal(bytes.readUInt16LE(0), 0x5a4d);
  const pe = bytes.readUInt32LE(60), optional = pe + 24, size = bytes.readUInt16LE(pe + 20);
  assert.equal(bytes.readUInt32LE(pe), 0x4550);
  assert.equal(bytes.readUInt16LE(pe + 4), 0x8664, 'Whisper runtime must be x64');
  assert.equal(bytes.readUInt16LE(optional), 0x20b);
  const sections = Array.from({ length: bytes.readUInt16LE(pe + 6) }, (_, i) => {
    const at = optional + size + i * 40;
    return { length: Math.max(bytes.readUInt32LE(at + 8), bytes.readUInt32LE(at + 16)), virtual: bytes.readUInt32LE(at + 12), raw: bytes.readUInt32LE(at + 20) };
  });
  const offset = rva => {
    const section = sections.find(item => rva >= item.virtual && rva - item.virtual < item.length);
    assert.ok(section, 'Import address must belong to a PE section');
    return section.raw + rva - section.virtual;
  };
  const result = new Set();
  for (const [index, stride, nameOffset] of [[1, 20, 12], [13, 32, 4]]) {
    const rva = bytes.readUInt32LE(optional + 112 + index * 8); if (!rva) continue;
    let at = offset(rva), ended = false;
    for (let i = 0; i < 4096; i++, at += stride) {
      assert.ok(at + stride <= bytes.length);
      if (bytes.subarray(at, at + stride).every(value => value === 0)) { ended = true; break; }
      if (index === 13) assert.equal(bytes.readUInt32LE(at) & 1, 1);
      const start = offset(bytes.readUInt32LE(at + nameOffset)), end = bytes.indexOf(0, start);
      assert.ok(end > start && end - start <= 260);
      result.add(bytes.subarray(start, end).toString('ascii').toLowerCase());
    }
    assert.ok(ended, 'Import list must terminate');
  }
  return result;
}
const binaries = (await readdir(directory)).filter(file => /^(?:whisper-cli\.exe|whisper\.dll|ggml.*\.dll)$/.test(file));
const required = new Set();
for (const name of binaries) {
  for (const dependency of imports(await readFile(path.join(directory, name)))) {
    if (/^(?:msvcp|vcruntime|vcomp|concrt)\d/.test(dependency)) required.add(dependency);
  }
}
assert.ok(required.has('vcomp140.dll'), 'Read the actual ggml OpenMP import');
for (const dependency of required) assert.ok(supplied.has(dependency), `Missing app-local Whisper dependency ${dependency}`);
for (const file of manifest.files) {
  const bytes = await readFile(path.join(directory, file.name));
  assert.equal(bytes.length, file.bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256);
  assert.ok(tauri.bundle.resources.includes(`resources/whisper/Release/${file.name}`));
  if (process.argv.includes('--staged')) {
    assert.ok(bytes.equals(await readFile(path.join('cli/vendor/whisper', file.name))), 'CLI receives the same runtime bytes');
  }
}
for (const file of ['RUNTIME-NOTICE.txt', 'msvc-runtime.json']) {
  assert.ok(tauri.bundle.resources.includes(`resources/whisper/${file}`));
  if (process.argv.includes('--staged')) assert.ok((await readFile(`src-tauri/resources/whisper/${file}`)).equals(await readFile(`cli/vendor/whisper/${file}`)));
}
console.log(`Whisper runtime: ${binaries.length} actual x64 PE import tables, ${required.size} app-local Microsoft dependencies, pinned hashes and installer${process.argv.includes('--staged') ? '/CLI' : ''} resources passed.`);
