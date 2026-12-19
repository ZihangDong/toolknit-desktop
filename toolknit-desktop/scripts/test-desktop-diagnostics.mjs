import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { diagnoseInvoke } from '../src/platform/invoke-diagnostics.js';
import { diagnosticAdvice, diagnosticIdentity, diagnosticRecommendations, legacyFindings } from '../src/platform/diagnostic-guidance.js';

const output = path.resolve('tmp/test-runs', `desktop-diagnostics-${Date.now()}`);
await mkdir(output, { recursive: true });
let checks = 0;
const cases = [];
async function test(name, run) { await run(); cases.push({ name, passed: true }); checks++; }
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(handler) {
  const reports = [];
  let time = 1000;
  let index = 0;
  const invoke = diagnoseInvoke(async (command, args) => command === 'record_tool_failure'
    ? reports.push(args) : handler(command, args), () => true,
  { now: () => time, createId: () => `tk-test-${++index}` });
  return { invoke, reports, advance: ms => { time += ms; } };
}

await test('recording string failures preserve the action and a stable code without request data', async () => {
  const f = fixture(() => { throw 'captureFailed'; });
  const args = { request: { action: 'start', path: 'C:/private/secret.mp4', password: 'sensitive-value' } };
  await assert.rejects(f.invoke('screen_recording', args), error => error === 'captureFailed');
  await tick();
  assert.deepEqual(f.reports, [{ operation: 'screen_recording', action: 'start', outcome: 'rejected',
    codes: ['screen-recording:capture-failed'], incidentId: 'tk-test-1', durationMs: 0 }]);
  assert.ok(!JSON.stringify(f.reports).includes('sensitive'));
});
await test('recording recovery collisions retain the operation ID and output error category', async () => {
  const f = fixture(() => { throw 'fileExists'; });
  const operationId = 'op-0123456789abcdef0123456789abcdef';
  const request = { action: 'recover', id: 'pending-save-test', operationId };
  await assert.rejects(f.invoke('screen_recording', { request }), error => error === 'fileExists');
  await tick();
  assert.deepEqual(f.reports[0].codes, ['screen-recording:file-exists']);
  assert.equal(f.reports[0].operationId, operationId);
  assert.equal(diagnosticIdentity(f.reports[0]), 'TK-REC-004');
});
await test('error objects, mixed batch results and original return values remain intact', async () => {
  const result = { files: [{ status: 'failed', error: new Error('word-render:output-publish') },
    { status: 'failed', error: 'C:/private/secret.pdf' }, { status: 'cancelled', error: 'word-render:cancelled' }] };
  const f = fixture(() => result);
  assert.equal(await f.invoke('convert_word_to_pdf'), result);
  await tick();
  assert.deepEqual(f.reports[0].codes, ['word-render:output-publish', 'unclassified']);
});
await test('Word batches and older logs retain actionable categories without copying source data', async () => {
  const result = { files: [
    { status: 'failed', error: 'word-render:invalid-document' },
    { status: 'failed', error: 'word-render:output-dir-create' },
    { status: 'failed', error: 'word-render:private-token' },
    { status: 'cancelled', error: 'word-render:cancelled' }
  ] };
  const f = fixture(() => result);
  assert.equal(await f.invoke('convert_word_to_pdf'), result);
  await tick();
  assert.deepEqual(f.reports[0].codes, ['word-render:invalid-document', 'word-render:output-dir-create', 'unclassified']);
  assert.deepEqual(diagnosticRecommendations(f.reports[0]), ['wordDocument', 'wordOutput']);
  assert.equal(diagnosticIdentity({ ...f.reports[0], errorId: 'TK-OFFICE-000' }), 'TK-OFFICE-006');
  const [legacy] = legacyFindings('[2026-12-03][12:15:01][WARN][toolknit::word] error_id=TK-OFFICE-004 stage=word-render:temp-manifest-write reason=io C:/private/path.docx');
  assert.equal(legacy.errorId, 'TK-OFFICE-008');
  assert.deepEqual(diagnosticRecommendations(legacy), ['wordTemporary']);
  assert.doesNotMatch(JSON.stringify([f.reports, legacy]), /private|cancelled/);
});
await test('image diagnostics keep distinct fixes and omit file names and decoder messages', async () => {
  const result = { fail_count: 3, errors: ['Cannot decode C:/private/broken.png', 'Invalid PNG signature', 'Too large'],
    diagnostic_codes: ['TK-IMAGE-001', 'TK-IMAGE-003', 'TK-IMAGE-001', 'C:/private/broken.png'] };
  const outputError = { code: 'TK-IMAGE-002', message: 'Cannot create directory C:/private' };
  const f = fixture(command => {
    if (command === 'compress_image_batch') throw outputError;
    return result;
  });
  assert.equal(await f.invoke('convert_image_batch'), result);
  await assert.rejects(f.invoke('compress_image_batch'), error => error === outputError);
  await tick();
  assert.deepEqual(f.reports.map(row => row.codes), [['TK-IMAGE-001', 'TK-IMAGE-003'], ['TK-IMAGE-002']]);
  assert.deepEqual(f.reports.flatMap(diagnosticRecommendations), ['imageDecode', 'imageLimit', 'imageOutput']);
  assert.doesNotMatch(JSON.stringify(f.reports), /private|PNG signature/);
});
await test('media incidents use native categories and omit FFmpeg output, private paths and cancellations', async () => {
  const result = { fail_count: 2, errors: ['private.mov: ffmpeg stderr', 'private.mp4: output failed'],
    diagnostic_codes: ['TK-MEDIA-002', 'TK-MEDIA-004', 'TK-IMAGE-001'] };
  const cancelled = { code: 'CANCELLED', message: 'audio-convert:cancelled' };
  const dependency = { code: 'TK-MEDIA-007', message: 'FFmpeg runtime missing from C:/private' };
  const f = fixture((command, args) => {
    if (command === 'convert_audio_batch') throw args.cancel ? cancelled : dependency;
    return result;
  });
  assert.equal(await f.invoke('convert_video_batch'), result);
  await assert.rejects(f.invoke('convert_audio_batch', { cancel: true }), error => error === cancelled);
  await assert.rejects(f.invoke('convert_audio_batch', {}), error => error === dependency);
  await tick();
  assert.deepEqual(f.reports.map(row => row.codes), [['TK-MEDIA-002', 'TK-MEDIA-004'], ['TK-MEDIA-007']]);
  assert.deepEqual(f.reports.flatMap(diagnosticRecommendations), ['mediaExit', 'mediaOutput', 'ffmpeg']);
  assert.doesNotMatch(JSON.stringify(f.reports), /private|stderr/);
});
await test('each overlapping FFmpeg request keeps its own incident identifier', async () => {
  const pending = [];
  const f = fixture((command, args) => new Promise(resolve => pending.push({ command, args, resolve })));
  const request = { inputPaths: ['C:/private/fixture.mp4'] };
  const first = f.invoke('convert_video_batch', request);
  const second = f.invoke('convert_video_batch', request);
  assert.equal(request.diagnosticIncidentId, undefined);
  assert.notEqual(pending[0].args.diagnosticIncidentId, pending[1].args.diagnosticIncidentId);
  const failure = { fail_count: 1, diagnostic_codes: ['TK-MEDIA-002'] };
  pending[1].resolve(failure);
  await second;
  pending[0].resolve(failure);
  await first;
  await tick();
  assert.deepEqual(f.reports.map(row => row.incidentId), pending.map(item => item.args.diagnosticIncidentId).reverse());
});
await test('overlapping PDF requests preserve each original failure and native incident identifier', async () => {
  const requests = [];
  const f = fixture((command, args) => new Promise((resolve, reject) => requests.push({ command, args, reject })));
  const operations = ['decrypt_pdf', 'decrypt_pdf', 'encrypt_pdf', 'compress_pdf', 'begin_pdf_compress_write',
    'append_pdf_compress_chunk', 'finalize_pdf_compress_write', 'finalize_pdf_enhance_write'];
  const args = { inputPath: 'C:/qa-private/source.pdf', password: 'qa-private-password' };
  const pending = operations.map(command => f.invoke(command, args).catch(error => error));
  assert.equal(args.diagnosticIncidentId, undefined);
  assert.equal(new Set(requests.map(request => request.args.diagnosticIncidentId)).size, operations.length);
  for (const [index, request] of requests.slice().reverse().entries()) {
    const error = index === 0 ? 'pdf-enhance:output-invalid' : 'pdf-decrypt:invalid-password';
    request.reject(error);
    assert.equal(await pending[requests.length - 1 - index], error);
  }
  await tick();
  assert.deepEqual(f.reports.map(row => [row.operation, row.incidentId]), requests.slice().reverse()
    .map(({ command, args }) => [command, args.diagnosticIncidentId]));
  assert.doesNotMatch(JSON.stringify(f.reports), /qa-private/);
});
await test('failed recording states are recorded even when the IPC request resolves', async () => {
  const f = fixture(() => ({ phase: 'failed', error: 'saveFailed' }));
  await f.invoke('screen_recording', { request: { action: 'status' } });
  await tick();
  assert.equal(f.reports[0].outcome, 'state-failed');
  assert.deepEqual(f.reports[0].codes, ['screen-recording:save-failed']);
});
await test('resolved audio, cleanup and camelCase batch failures use their real failure contracts', async () => {
  for (const result of [{ success: false, error: 'audio-clip:encode-failed' },
    { items: [{ ok: false, path: 'C:/private/file', error: 'cleanup:access-denied' }], failed: 1 },
    { failCount: 2 }]) {
    const f = fixture(() => result);
    assert.equal(await f.invoke('convert_audio_batch'), result);
    await tick();
    assert.equal(f.reports.length, 1);
    assert.ok(!JSON.stringify(f.reports).includes('private'));
  }
});
await test('repeated polling failures are coalesced, while distinct actions and later failures remain visible', async () => {
  const f = fixture(() => { throw 'captureFailed'; });
  for (let i = 0; i < 20; i++) await f.invoke('screen_recording', { request: { action: 'status' } }).catch(() => {});
  await f.invoke('screen_recording', { request: { action: 'start' } }).catch(() => {});
  f.advance(5000);
  await f.invoke('screen_recording', { request: { action: 'status' } }).catch(() => {});
  await tick();
  assert.equal(f.reports.length, 3);
  assert.equal(new Set(f.reports.map(row => row.incidentId)).size, 3);
});
await test('duration measures the original operation and invalid action strings are omitted', async () => {
  const f = fixture(() => { f.advance(270); throw new Error('screenshot:window-failed'); });
  await f.invoke('quick_screenshot', { request: { action: 'https://secret/key' } }).catch(() => {});
  await tick();
  assert.equal(f.reports[0].durationMs, 270);
  assert.equal(f.reports[0].action, null);
});
await test('cancellation does not produce failure records', async () => {
  const f = fixture(() => { throw Object.assign(new Error('cancelled'), { code: 'CANCELLED' }); });
  await f.invoke('convert_audio_batch').catch(() => {});
  await tick();
  assert.deepEqual(f.reports, []);
});
await test('stable categories, nested HTTP codes and native stage details stay useful', async () => {
  const cases = JSON.parse(await readFile('scripts/fixtures/diagnostic-categories.json', 'utf8'));
  for (const { errorId, advice, native, ...row } of cases) {
    const input = native ? { ...row, errorId } : row;
    assert.equal(diagnosticIdentity(input), errorId);
    assert.equal(diagnosticAdvice(input), advice);
  }
  const f = fixture(() => { throw new Error('ai-provider:http_error:401'); });
  await f.invoke('request_private_ai_completion').catch(() => {});
  await tick();
  assert.deepEqual(f.reports[0].codes, ['ai-provider:http_error:401']);
  const rows = legacyFindings('[2026-12-03][12:15:01][native][INFO] error_id=TK-AI-002 stage=response http=Some(401) reason=http-status C:/private/file');
  assert.equal(rows[0].stage, 'response');
  assert.equal(diagnosticIdentity(rows[0]), 'TK-AI-002');
  assert.deepEqual(rows[0].codes, ['http:401', 'reason:http-status']);
  assert.ok(!JSON.stringify(rows).includes('private'));
});
await test('metadata faults cannot replace an original result', async () => {
  const result = { phase: 'failed', error: 'captureFailed' };
  const invoke = diagnoseInvoke(async () => result, () => true, { createId: () => { throw Error('unavailable'); } });
  assert.equal(await invoke('screen_recording'), result);
});
await test('diagnostic write failures do not replace the original failure or recurse', async () => {
  const failure = new Error('screenshot:window-failed');
  const calls = [];
  const invoke = diagnoseInvoke(async command => { calls.push(command); throw command === 'record_tool_failure' ? Error('disk unavailable') : failure; }, () => true);
  await assert.rejects(invoke('quick_screenshot'), error => error === failure);
  await tick();
  assert.deepEqual(calls, ['quick_screenshot', 'record_tool_failure']);
});
await test('regular logs retain positions and HRESULT categories without copying private text', () => {
  const rows = legacyFindings('[2026-12-03][12:14:06][capture][WARN] Start MP4 encoder 0xC00D6D60 C:/private/video.mp4\n'
    + '[2026-12-03][12:15:00][other][ERROR] private unknown failure\n'
    + '[2026-12-03][12:15:01][tools][WARN] incident=tk-test-1 operation=screen_recording action=start outcome=rejected duration_ms=Some(44) codes=screen-recording:capture-failed');
  assert.equal(rows.length, 3);
  assert.equal(rows[0].line, 1);
  assert.equal(rows[0].atMs, Date.parse('2026-12-03T12:14:06Z'));
  assert.equal(diagnosticAdvice(rows[0]), 'encoder');
  assert.equal(diagnosticAdvice(rows[1]), 'unknown');
  assert.equal(rows[2].incidentId, 'tk-test-1');
  assert.ok(!JSON.stringify(rows).includes('private'));
});
await test('the command-line analyzer locates one incident and rejects malformed records', async () => {
  await writeFile(path.join(output, 'incidents.jsonl'), [JSON.stringify({ incidentId: 'tk-example-1', atMs: 1796300046000,
    operation: 'screen_recording', action: 'start', codes: ['screen-recording:capture-failed'],
    privatePayload: 'NEVER-EXPORT-THIS' }), '{broken'].join('\n'));
  const json = execFileSync(process.execPath, ['scripts/diagnose-desktop-logs.mjs', '--log-dir', output,
    '--incident', 'tk-example-1', '--json'], { encoding: 'utf8' });
  const report = JSON.parse(json);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].line, 1);
  assert.equal(report.warnings.length, 1);
  assert.ok(!json.includes('NEVER-EXPORT-THIS'));
  await writeFile(path.join(output, 'toolknit-desktop.log'), '[2026-12-03][12:15:01][tools][WARN] error_id=TK-REC-001 incident=tk-example-1 operation=screen_recording action=start outcome=rejected duration_ms=Some(44) codes=screen-recording:capture-failed');
  const merged = JSON.parse(execFileSync(process.execPath, ['scripts/diagnose-desktop-logs.mjs', '--log-dir', output, '--incident', 'tk-example-1', '--json'], { encoding: 'utf8' }));
  assert.equal(merged.findings.length, 1);
  assert.equal(merged.findings[0].locations.length, 2);
  await writeFile(path.join(output, 'toolknit-desktop.log.1'), '[2026-12-03][12:15:01][diagnostics][WARN] error_id=TK-CORE-004 stage=incident-store reason=write-unavailable incident=tk-example-1');
  const storeFailure = JSON.parse(execFileSync(process.execPath, ['scripts/diagnose-desktop-logs.mjs', '--log-dir', output, '--incident', 'tk-example-1', '--json'], { encoding: 'utf8' }));
  assert.equal(storeFailure.findings.length, 2);
  assert.deepEqual(storeFailure.findings.map(row => row.errorId).sort(), ['TK-CORE-004', 'TK-REC-001']);
  assert.throws(() => execFileSync(process.execPath, ['scripts/diagnose-desktop-logs.mjs', '--log-dir', output,
    '--incident', 'tk-missing', '--json'], { encoding: 'utf8', stdio: 'pipe' }), error => error.status === 2);
});

await test('CLI incident lookup retains the exact FFmpeg stage and exit code from rotated logs', async () => {
  const logDirectory = path.join(output, 'media-incident');
  await mkdir(logDirectory);
  const incidentId = 'tk-00000000-1111-2222-3333-444444444444';
  const otherIncidentId = 'tk-00000000-1111-2222-3333-555555555555';
  await writeFile(path.join(logDirectory, 'incidents.jsonl'), JSON.stringify({
    incidentId, errorId: 'TK-MEDIA-002', atMs: 1796300046000, operation: 'convert_video_batch', codes: ['TK-MEDIA-002']
  }));
  const prefix = '[2026-12-03][12:15:01][WARN][toolknit::media] error_id=TK-MEDIA-002';
  await writeFile(path.join(logDirectory, 'toolknit-desktop.log.1'), [
    `${prefix} stage=video-convert reason=process-exit exit_code=Some(-1094995529) incident=${incidentId} C:/private/video.mp4`,
    `${prefix} stage=audio-convert reason=process-exit exit_code=Some(7) incident=${otherIncidentId}`
  ].join('\n'));
  const json = execFileSync(process.execPath, ['scripts/diagnose-desktop-logs.mjs', '--log-dir', logDirectory,
    '--incident', incidentId, '--json'], { encoding: 'utf8' });
  const { findings } = JSON.parse(json);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, 'incidents.jsonl');
  assert.deepEqual(findings[0].nativeEntries, [{
    stage: 'video-convert', codes: ['reason:process-exit', 'exit_code:-1094995529'],
    file: 'toolknit-desktop.log.1', line: 1
  }]);
  assert.doesNotMatch(json, /private|audio-convert/);
});

await test('CLI keeps qpdf exit and OS errors attached to the exact PDF incident', async () => {
  const logDirectory = path.join(output, 'pdf-incidents');
  await mkdir(logDirectory);
  const passwordId = 'tk-00000000-1111-2222-3333-333333333333';
  const spawnId = 'tk-00000000-1111-2222-3333-444444444444';
  const atMs = 1796300046000;
  await writeFile(path.join(logDirectory, 'incidents.jsonl'), [
    { incidentId: passwordId, errorId: 'TK-PDF-003', atMs, operation: 'decrypt_pdf', codes: ['pdf-decrypt:invalid-password'] },
    { incidentId: spawnId, errorId: 'TK-PDF-001', atMs, operation: 'compress_pdf', codes: ['pdf-compress:qpdf-unavailable'] },
  ].map(JSON.stringify).join('\n'));
  const file = 'toolknit-desktop.log';
  const prefix = '[2026-12-03][12:15:01][WARN][toolknit::pdf]';
  await writeFile(path.join(logDirectory, file), [
    `${prefix} error_id=TK-PDF-003 stage=qpdf-exit reason=password exit_code=Some(2) incident=${passwordId} C:/qa-private/source.pdf`,
    `${prefix} error_id=TK-PDF-001 stage=qpdf-convert-spawn reason=io io_kind=Uncategorized os_code=Some(193) incident=${spawnId}`,
    `${prefix} error_id=TK-PDF-003 stage=qpdf-exit reason=password exit_code=Some(99) incident=tk-22222222-1111-2222-3333-333333333333`,
  ].join('\n'));
  for (const [id, errorId, stage, codes, line] of [
    [passwordId, 'TK-PDF-003', 'qpdf-exit', ['reason:password', 'exit_code:2'], 1],
    [spawnId, 'TK-PDF-001', 'qpdf-convert-spawn', ['reason:io', 'io_kind:Uncategorized', 'os_code:193'], 2],
  ]) {
    const json = execFileSync(process.execPath, ['scripts/diagnose-desktop-logs.mjs', '--log-dir', logDirectory,
      '--incident', id, '--json'], { encoding: 'utf8' });
    const { findings } = JSON.parse(json);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].errorId, errorId);
    assert.deepEqual(findings[0].nativeEntries, [{ stage, codes, file, line }]);
    assert.doesNotMatch(json, /qa-private/);
  }
});

await writeFile(path.join(output, 'results.json'), JSON.stringify({ cases, checks }, null, 2));
console.log(`Desktop diagnostics: ${checks} scenarios passed. Evidence: ${output}`);
