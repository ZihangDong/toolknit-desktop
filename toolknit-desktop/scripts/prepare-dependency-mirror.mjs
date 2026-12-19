// Generates an allowlist from the same pinned identities used by the desktop.
// Preparation downloads and verifies files; publishing is a separate operation.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const root = new URL('../src-tauri/src/', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');
const pinned = await read('platform/dependency_download.rs');
const dependencies = await read('native_runtime/dependencies.rs');
const transcription = await read('native_runtime/transcription.rs');
const translation = await read('native_runtime/local_translation/mod.rs');
const records = JSON.parse(await read('native_runtime/local_translation/records.json')).data;
const origin = pinned.match(/RESOURCE_ORIGIN: &str = "([^"]+)"/)[1];
const files = [];
function add(relativePath, bytes, sha256) {
  if (!/^[\w./-]+$/.test(relativePath) || relativePath.includes('..') || !Number.isSafeInteger(bytes) || bytes < 1 || !/^[a-f0-9]{64}$/.test(sha256)) throw Error('Invalid pinned identity');
  files.push({ path: relativePath, bytes, sha256, source: `${origin}/${relativePath}` });
}
function constant(text, name) { return text.match(new RegExp(`${name}: [^=]+=[\\s]*"?([a-f0-9_]+)`))[1]; }
const officeUrl = pinned.match(/LIBREOFFICE_URL: &str = "([^"]+)"/)[1];
add(new URL(officeUrl).pathname.slice(1), Number(constant(dependencies, 'LIBREOFFICE_ARCHIVE_BYTES').replaceAll('_', '')), constant(dependencies, 'LIBREOFFICE_ARCHIVE_SHA256'));
add('models/modnet.onnx', 25888640, '07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9');
for (const match of transcription.matchAll(/file_name: "([^"]+)",[\s\S]*?bytes: ([\d_]+),\s*sha256: "([a-f\d]+)"/g)) add(`models/whisper/${match[1]}`, Number(match[2].replaceAll('_', '')), match[3]);
add('translation/4.0.33/mtranserver.exe', Number(constant(translation, 'ENGINE_BYTES').replaceAll('_', '')), constant(translation, 'ENGINE_HASH'));
for (const record of records) add(`translation/4.0.33/models/${record.attachment.filename}`, record.attachment.size, record.attachment.hash);
if (files.length !== 6 + records.length) throw Error('Incomplete pinned manifest');
const target = path.resolve('tmp/dependency-mirrors-2026-11-23');
await mkdir(target, { recursive: true });
await writeFile(path.join(target, 'manifest.json'), JSON.stringify({ generatedAt: new Date().toISOString(), files }, null, 2));
console.log(JSON.stringify({ files: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0), manifest: path.join(target, 'manifest.json') }));
