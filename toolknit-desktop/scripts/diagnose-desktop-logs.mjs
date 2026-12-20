import { readFile, readdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { diagnosticRecommendations, diagnosticIdentity, legacyFindings } from '../src/platform/diagnostic-guidance.js';

const args = process.argv.slice(2);
const value = option => {
  const index = args.indexOf(option);
  if (index < 0) return null;
  if (!args[index + 1] || args[index + 1].startsWith('--')) throw Error(`Missing value for ${option}`);
  return args[index + 1];
};
const appDataRoot = process.platform === 'win32'
  ? process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming')
  : process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library/Application Support')
    : process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share');
const folder = path.resolve(value('--log-dir') || path.join(appDataRoot, 'ToolKnit/logs'));
const incidentId = value('--incident');
const language = value('--lang') || 'zh';
if (!['zh', 'en'].includes(language)) throw Error('--lang must be zh or en');
const locale = JSON.parse(await readFile(new URL(`../src/locales/${language}.json`, import.meta.url), 'utf8'));
const files = [];
const warnings = [];
const failures = [];
const names = await readdir(folder).catch(() => { warnings.push({ reason: 'log-directory-unavailable' }); return []; });
const ordinary = file => /^toolknit-desktop(?:\.log(?:\.\d{1,6})?|[_-][0-9_.-]{1,60}\.log)$/.test(file);
const inventory = [];
for (const file of names.filter(file => /^(?:incidents(?:\.previous)?\.jsonl)$/.test(file) || ordinary(file))) {
  const filename = path.join(folder, file);
  const metadata = await lstat(filename).catch(() => null);
  if (!metadata?.isFile()) { warnings.push({ file, reason: 'file-unavailable-or-not-regular' }); continue; }
  inventory.push({ file, metadata });
}
const selected = [...inventory.filter(({ file }) => file.endsWith('.jsonl')),
  ...inventory.filter(({ file }) => ordinary(file)).sort((a, b) => b.metadata.mtimeMs - a.metadata.mtimeMs).slice(0, 5)];
for (const { file, metadata } of selected) {
  const filename = path.join(folder, file);
  if (metadata.size > 2 * 1024 * 1024) { warnings.push({ file, reason: 'file-too-large' }); continue; }
  const content = await readFile(filename, 'utf8').catch(() => null);
  if (content === null) { warnings.push({ file, reason: 'file-unavailable' }); continue; }
  files.push({ file, bytes: metadata.size, modifiedAt: metadata.mtime.toISOString() });
  if (file.endsWith('.jsonl')) {
    for (const [index, line] of content.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        const token = text => typeof text === 'string' && /^[a-zA-Z0-9_:-]{1,100}$/.test(text);
        if (!token(row.incidentId) || !token(row.operation) || row.action != null && !token(row.action)
          || !Array.isArray(row.codes) || !row.codes.length || row.codes.length > 20 || !row.codes.every(token)
          || !Number.isSafeInteger(row.atMs) || row.atMs < 0) throw Error('invalid-record');
        // Only copy diagnostic metadata, never arbitrary fields or raw error text.
        failures.push({ incidentId: row.incidentId, errorId: /^TK-[A-Z]+-\d{3}$/.test(row.errorId) ? row.errorId : undefined,
          atMs: row.atMs, operation: row.operation, action: row.action ?? null,
          ...(token(row.window) ? { window: row.window } : {}),
          codes: row.codes, durationMs: Number.isSafeInteger(row.durationMs) && row.durationMs >= 0 ? row.durationMs : null,
          file, line: index + 1 });
      } catch { warnings.push({ file, line: index + 1, reason: 'invalid-record' }); }
    }
  } else failures.push(...legacyFindings(content, file));
}
const unique = new Map();
for (const row of failures) {
  const key = `${row.incidentId}:${diagnosticIdentity(row)}`;
  const previous = unique.get(key);
  // The same IPC event is written to JSONL and ordinary logs; retain both locations.
  const nativeDetail = ordinary(row.file) && row.stage && row.stage !== 'ipc-failure';
  const preferRow = !previous || row.file.endsWith('.jsonl') ||
    (row.stage === 'ipc-failure' && !previous.file.endsWith('.jsonl'));
  const { nativeEntries = [], locations = [] } = previous || {};
  if (nativeDetail) nativeEntries.push({ stage: row.stage, codes: row.codes, file: row.file, line: row.line });
  unique.set(key, { ...(preferRow ? row : previous), nativeEntries,
    locations: [...locations, { file: row.file, line: row.line }] });
}
const findings = [...unique.values()].filter(row => !incidentId || row.incidentId === incidentId)
  .sort((left, right) => (right.atMs || 0) - (left.atMs || 0)).slice(0, 100)
  .map(row => ({ ...row, errorId: diagnosticIdentity(row),
    advice: diagnosticRecommendations(row).map(key => locale.settings.developer.advice[key]).join('\n') }));
const report = { logDirectory: folder, analyzedAt: new Date().toISOString(), files, findings, warnings,
  limits: { ordinaryFiles: 5, structuredFiles: 2, bytesPerFile: 2 * 1024 * 1024, findings: 100 } };
if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`ToolKnit · ${folder}`);
  console.log(`Files: ${files.length}; matched records: ${findings.length}; unreadable records: ${warnings.length}`);
  for (const row of findings) {
    console.log(`\n${row.incidentId} · ${row.atMs ? new Date(row.atMs).toISOString() : 'unknown time'} · ${row.file}:${row.line}`);
    console.log(`${row.errorId} · ${[row.window, row.operation, row.action, row.stage].filter(Boolean).join('/')} · ${row.codes.join(', ')}`);
    for (const entry of row.nativeEntries) {
      if (entry.file === row.file && entry.line === row.line) continue;
      console.log(`  ${entry.stage} · ${entry.codes.join(', ')} · ${entry.file}:${entry.line}`);
    }
    console.log(row.advice);
  }
}
if (incidentId && !findings.length) process.exitCode = 2;
else if (warnings.some(row => row.reason === 'log-directory-unavailable')) process.exitCode = 1;
