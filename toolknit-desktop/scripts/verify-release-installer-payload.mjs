import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const sourceMarker = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK');
const nsisMarker = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_NSS');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// Tauri CLI 2.11.2 bundle.rs patches this marker before NSIS bundling, then
// restores the original build binary. No other byte difference is accepted.
export function verifyNsisPayload(buildBinary, payload) {
  const offset = buildBinary.indexOf(sourceMarker);
  assert.ok(offset >= 0 && buildBinary.indexOf(sourceMarker, offset + 1) === -1,
    'Build executable must contain exactly one Tauri UNK bundle marker');
  const expected = Buffer.from(buildBinary);
  nsisMarker.copy(expected, offset);
  assert.ok(expected.equals(payload), 'NSIS payload differs from this build beyond the exact Tauri UNK-to-NSS marker patch');
  return { buildBinarySha256: sha256(buildBinary), candidateBinarySha256: sha256(payload), markerOffset: offset, markerBefore: sourceMarker.toString(), markerAfter: nsisMarker.toString(), size: payload.length };
}

export async function inspectReleasePayload({ installer, buildBinary, output, sevenZip }) {
  await mkdir(output, { recursive: true });
  const extraction = await mkdtemp(path.join(output, 'payload-extraction-'));
  const originalInstaller = await readFile(installer);
  const originalBinary = await readFile(buildBinary);
  const extractor = sevenZip || (process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:/Program Files', '7-Zip/7z.exe') : '7z');
  // e extracts only the explicitly named root payload without executing NSIS.
  const result = spawnSync(extractor, ['e', path.resolve(installer), '-y', `-o${extraction}`, 'toolknit-desktop.exe'], { encoding: 'utf8', windowsHide: true });
  await writeFile(path.join(extraction, '7zip.log'), `${result.stdout || ''}${result.stderr || ''}${result.error || ''}`);
  assert.equal(result.status, 0, '7-Zip could not safely extract the named NSIS application payload; see 7zip.log');
  const payloadPath = path.join(extraction, 'toolknit-desktop.exe');
  const payload = await readFile(payloadPath);
  const verified = verifyNsisPayload(originalBinary, payload);
  assert.ok(originalInstaller.equals(await readFile(installer)), 'Installer changed during payload validation');
  assert.ok(originalBinary.equals(await readFile(buildBinary)), 'Build executable changed during payload validation');
  const report = { passed: true, installerPath: path.resolve(installer), installerSha256: sha256(originalInstaller), buildBinaryPath: path.resolve(buildBinary), payloadPath, ...verified };
  await writeFile(path.join(output, 'payload.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { installer: { type: 'string' }, 'build-binary': { type: 'string' }, output: { type: 'string' }, 'seven-zip': { type: 'string' } } });
  assert.ok(values.installer && values['build-binary'] && values.output, 'Require --installer, --build-binary and --output');
  await inspectReleasePayload({ installer: values.installer, buildBinary: values['build-binary'], output: values.output, sevenZip: values['seven-zip'] });
}
