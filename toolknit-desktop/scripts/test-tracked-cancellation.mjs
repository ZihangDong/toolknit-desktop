import assert from 'node:assert/strict';
import { createTaskCenter } from '../src/app/task-center.js';
import { createTrackedInvoke } from '../src/platform/tracked-invoke.js';

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const args = { inputPaths: ['C:/audit/first.png', 'C:/audit/second.png'], outputDir: 'C:/audit/output', targetFormat: 'PNG' };
const success = { success_count: 2, fail_count: 0, output_dir: args.outputDir };
function harness({ command = 'convert_image_batch', input = args, prepare, isEnabled } = {}) {
  const center = createTaskCenter(), runs = [], cancels = [], listeners = new Map();
  const tickets = new Set(), preparations = [], releases = [];
  const tracked = createTrackedInvoke({ center, isEnabled, listen: async (event, fn) => { listeners.set(event, fn); return () => listeners.delete(event); },
    invoke: async (name, payload) => {
      if (name === 'inspect_conversion_sources') return payload.inputPaths.map(inputPath => ({ inputPath, stamp: '1:2:3' }));
      if (name === 'prepare_conversion') {
        assert.match(payload.taskId, /^[\da-f-]{36}$/);
        assert(!tickets.has(payload.taskId), 'each conversion has its own ticket');
        preparations.push(payload.taskId);
        await prepare?.(payload.taskId);
        tickets.add(payload.taskId);
        return true;
      }
      if (name === 'release_conversion') {
        releases.push(payload.taskId);
        return tickets.delete(payload.taskId);
      }
      if (name === 'cancel_convert' && !tickets.has(payload?.taskId)) return false;
      if (!name.startsWith('cancel_') && name !== 'convert_word_to_pdf') {
        assert(tickets.has(payload.taskId), `${name} must register before native dispatch`);
      }
      const pending = deferred();
      (name.startsWith('cancel_') ? cancels : runs).push({ ...pending, name, payload });
      return pending.promise;
    } });
  const begin = (taskId = crypto.randomUUID()) => tracked(command,
    command === 'convert_word_to_pdf' ? input : { ...input, taskId });
  const row = () => center.list()[0];
  const progress = current => listeners.get('convert-task-progress')?.({ payload: { task_id: runs[0].payload.taskId,
    current, total: input.inputPaths.length, file_name: input.inputPaths[current - 1].split('/').pop(), status: 'done', progress: 1 } });
  return { center, tracked, runs, cancels, begin, row, progress, preparations, releases, tickets };
}

// A rejected cancellation does not poison a later successful native result.
{
  const h = harness(), run = h.begin(); await tick();
  const cancel = h.center.cancel(h.row().id); await tick();
  h.cancels[0].reject(new Error('Cancellation IPC unavailable'));
  assert.equal(await cancel, false); assert.equal(h.row().state, 'running'); assert(h.row().canCancel);
  h.runs[0].resolve(success); await run;
  assert.equal(h.row().state, 'succeeded'); assert.equal(h.row().canRecover, false);
  assert.deepEqual(h.row().recovery.files.map(file => file.status), ['success', 'success']); h.center.dispose();
}

// Retrying cancellation after failure works, and partial checkpoints survive.
{
  const h = harness(), run = h.begin(); await tick(); h.progress(1);
  let cancel = h.center.cancel(h.row().id); await tick(); h.cancels[0].reject(new Error('first request failed'));
  assert.equal(await cancel, false);
  cancel = h.center.cancel(h.row().id); await tick(); h.cancels[1].resolve(true); assert.equal(await cancel, true);
  h.runs[0].resolve({ success_count: 1, fail_count: 0, cancelled: true, output_dir: args.outputDir }); await run;
  assert.equal(h.row().state, 'cancelled'); assert(h.row().canRecover);
  assert.deepEqual(h.row().recovery.files.map(file => file.status), ['success', 'pending']); h.center.dispose();
}

// Source-page cancellation matches the queued run even when both tools match.
{
  const h = harness(), firstId = crypto.randomUUID(), queuedId = crypto.randomUUID();
  const first = h.begin(firstId); await tick();
  const queued = h.begin(queuedId).catch(error => error); await tick();
  assert.equal(await h.tracked('cancel_convert', { taskId: queuedId }), true);
  assert.equal(h.cancels.length, 0);
  h.runs[0].resolve(success); await first; assert.equal((await queued).code, 'CANCELLED');
  assert.equal(h.runs.length, 1);
  assert.deepEqual(h.preparations, [firstId]);
  assert.deepEqual(h.releases, [firstId]);
  assert.equal(h.tickets.size, 0);
  h.center.dispose();
}

// A cancelled preparation may finish registering, but its ticket is released
// without ever dispatching a conversion or reaching another job.
{
  const gate = deferred(), h = harness({ prepare: () => gate.promise });
  const taskId = crypto.randomUUID(), run = h.begin(taskId).catch(error => error);
  await tick();
  assert.deepEqual(h.preparations, [taskId]);
  assert.equal(await h.tracked('cancel_convert', { taskId }), true);
  assert.equal(h.cancels.length, 0);
  gate.resolve();
  assert.equal((await run).code, 'CANCELLED');
  assert.deepEqual(h.releases, [taskId]);
  assert.equal(h.runs.length, 0);
  assert.equal(h.tickets.size, 0);
  h.center.dispose();
}

// Finishing while cancellation is in flight keeps ownership until the IPC
// settles. A successful completion wins; the late cancel cannot kill job two.
for (const rejectCancellation of [false, true]) {
  const h = harness(), firstId = crypto.randomUUID(), secondId = crypto.randomUUID();
  const first = h.begin(firstId); await tick();
  const cancel = h.tracked('cancel_convert', { taskId: firstId }); await tick();
  assert.deepEqual(h.cancels[0].payload, { taskId: firstId });
  const second = h.begin(secondId); await tick(); h.runs[0].resolve(success); await tick();
  assert.equal(h.runs.length, 1, 'queue is held while old cancellation is pending');
  if (rejectCancellation) h.cancels[0].reject(new Error('late rejected cancellation')); else h.cancels[0].resolve(true);
  assert.equal(await cancel, !rejectCancellation); await first; await tick();
  const completed = h.center.list().find(row => row.id === firstId);
  assert.equal(completed.state, 'succeeded'); assert.equal(completed.canRecover, false);
  assert.equal(h.runs.length, 2);
  assert.equal(h.runs[1].payload.taskId, secondId);
  for (const request of [{ taskId: firstId }, { taskId: crypto.randomUUID() }, {}]) {
    assert.equal(await h.tracked('cancel_convert', request), false);
  }
  assert.equal(h.cancels.length, 1);
  h.runs[1].resolve(success); await second;
  assert.deepEqual(h.releases, [firstId, secondId]);
  h.center.dispose();
}

// A process rejection before cancellation acknowledgment still gets the final
// confirmed cancellation state, and native false does not count as acceptance.
{
  const h = harness(), run = h.begin().catch(error => error); await tick();
  const cancel = h.center.cancel(h.row().id); await tick(); h.runs[0].reject(new Error('process stopped')); await tick();
  h.cancels[0].resolve(true); await cancel; assert.equal((await run).code, 'CANCELLED');
  assert.equal(h.row().state, 'cancelled'); h.center.dispose();
}
{
  const h = harness(), run = h.begin(); await tick();
  const cancel = h.center.cancel(h.row().id); await tick(); h.cancels[0].resolve(false);
  assert.equal(await cancel, false); assert.equal(h.row().state, 'running');
  h.runs[0].resolve(success); await run; assert.equal(h.row().state, 'succeeded'); h.center.dispose();
}

// Word jobs use their own cancellation identity; successful encrypted jobs
// clear the password and preserve the real final per-file result in a race.
{
  const input = { inputPaths: ['C:/audit/source.docx'], jobId: 'audit-word', encryption: { password: 'test-secret' } };
  const h = harness({ command: 'convert_word_to_pdf', input }), run = h.begin(); await tick();
  const cancel = h.tracked('cancel_word_to_pdf', { jobId: input.jobId }); await tick();
  assert.deepEqual(h.cancels[0].payload, { jobId: input.jobId }); h.cancels[0].resolve(); await cancel;
  h.runs[0].resolve({ files: [{ inputPath: input.inputPaths[0], status: 'success', outputPath: 'C:/audit/output/source.pdf' }] }); await run;
  assert.equal(h.row().state, 'succeeded'); assert.equal(input.encryption.password, '');
  assert.equal(h.row().recovery.files[0].status, 'success'); h.center.dispose();
}

// A sensitive Word job also retains the shared queue until its cancellation
// IPC settles, without leaking its secret into history or the next request.
for (const rejectCancellation of [false, true]) {
  const input = { inputPaths: ['C:/audit/source.docx'], jobId: 'audit-sensitive-race', encryption: { password: 'test-secret' } };
  const h = harness({ command: 'convert_word_to_pdf', input }), first = h.begin(); await tick();
  const firstId = h.row().id;
  const cancel = h.tracked('cancel_word_to_pdf', { jobId: input.jobId }); await tick();
  const second = h.tracked('convert_image_batch', args); await tick();
  h.runs[0].resolve({ files: [{ inputPath: input.inputPaths[0], status: 'success', outputPath: 'C:/audit/output/source.pdf' }] });
  await tick();
  assert.equal(h.runs.length, 1, 'sensitive job retains ownership while cancellation is pending');
  assert(!JSON.stringify(h.center.list()).includes('test-secret'), 'history never includes the password');
  if (rejectCancellation) h.cancels[0].reject(new Error('late Word cancellation rejected')); else h.cancels[0].resolve();
  assert.equal(await cancel, !rejectCancellation); await first; await tick();
  assert.equal(input.encryption.password, '');
  assert.equal(h.center.list().find(row => row.id === firstId).state, 'succeeded');
  assert.equal(h.runs.length, 2); assert.equal(h.runs[1].name, 'convert_image_batch');
  assert.equal(h.cancels.length, 1); assert.deepEqual(h.cancels[0].payload, { jobId: input.jobId });
  assert(!JSON.stringify(h.runs[1].payload).includes('test-secret'));
  h.runs[1].resolve(success); await second;
  assert.equal(h.center.list().find(row => row.id !== firstId).state, 'succeeded'); h.center.dispose();
}
// Task Center retries generate a fresh ID so a late cancel cannot follow the row.
{
  const h = harness(), firstId = crypto.randomUUID(), run = h.begin(firstId).catch(error => error);
  await tick();
  h.runs[0].reject(new Error('fixture conversion failure'));
  await run;
  const retry = h.center.retry(firstId);
  await tick();
  assert.equal(h.runs.length, 2);
  assert.notEqual(h.runs[1].payload.taskId, firstId);
  assert.equal(await h.tracked('cancel_convert', { taskId: firstId }), false);
  h.runs[1].resolve(success);
  assert.deepEqual(await retry, success);
  assert.equal(h.row().state, 'succeeded');
  h.center.dispose();
}

// Auxiliary WebViews keep independent native tickets without Task Center.
{
  const h = harness({ isEnabled: () => false });
  const firstId = crypto.randomUUID(), secondId = crypto.randomUUID();
  const first = h.begin(firstId).catch(error => error);
  const second = h.begin(secondId);
  await tick();
  assert.deepEqual(h.runs.map(run => run.payload.taskId), [firstId, secondId]);
  assert.equal(h.center.list().length, 0);
  const cancel = h.tracked('cancel_convert', { taskId: firstId });
  await tick();
  assert.deepEqual(h.cancels[0].payload, { taskId: firstId });
  h.cancels[0].resolve(true);
  assert.equal(await cancel, true);
  h.runs[0].reject(new Error('native cancellation fixture'));
  assert.match((await first).message, /native cancellation/);
  assert.equal(await h.tracked('cancel_convert', { taskId: firstId }), false);
  assert(h.tickets.has(secondId));
  h.runs[1].resolve(success);
  assert.deepEqual(await second, success);
  assert.equal(h.tickets.size, 0);
  h.center.dispose();
}

console.log('Tracked cancellation: tickets, queued and preparing cancellation, stale IDs, retries, completion races and Word identity passed.');
