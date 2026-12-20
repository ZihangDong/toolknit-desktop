import { createWordHistory, updateWordHistory } from '../app/word-conversion-history.js';
import { wordErrorCode } from '../features/word-to-pdf/core.js';
import { createBatchHistory, sanitizeBatchHistory, prepareBatchHistory, recordBatchProgress, batchRecoveryArgs } from '../app/batch-conversion-history.js';
// Explicit allowlist keeps reads, credentials, and binary output payloads out of history.
const COMMANDS = {
  convert_word_to_pdf: ['Word → PDF', 'word-to-pdf'],
  convert_image_batch: ['图片格式转换 / Image conversion', 'image-convert'],
  compress_image_batch: ['图片压缩 / Image compression', 'image-compress'],
  convert_audio_batch: ['音频转换 / Audio conversion', 'audio-convert'],
  convert_video_batch: ['视频转换 / Video conversion', 'video-convert'],
};
const SCOPED_CONVERSIONS = new Set([
  'convert_image_batch', 'compress_image_batch', 'convert_audio_batch', 'convert_video_batch',
  'extract_audio', 'trim_audio', 'extract_video_frame', 'extract_video_gif',
  'convert_excel_to_pdf', 'stitch_images', 'compress_pdf'
]);
const cancelledError = () => Object.assign(new Error('已取消 / Cancelled'), { code: 'CANCELLED' });

function createConversionRun(invoke, cancelCommand, cancelArgs) {
  let cancelled = false;
  let dispatched = false;
  let settled = false;
  let cancellation;

  async function cancel() {
    if (settled) return false;
    if (!dispatched) {
      cancelled = true;
      return true;
    }
    if (!cancellation) {
      cancellation = Promise.resolve().then(() => invoke(cancelCommand, cancelArgs)).then(accepted => {
        if (accepted !== false) cancelled = true;
        return accepted !== false;
      });
    }
    const pending = cancellation;
    try { return await pending; }
    finally { if (cancellation === pending) cancellation = null; }
  }

  async function run(command, args, options, onIncident) {
    const taskId = cancelCommand === 'cancel_convert' ? cancelArgs.taskId : null;
    let prepared = false;
    try {
      if (cancelled) throw cancelledError();
      if (taskId) {
        const accepted = await invoke('prepare_conversion', { taskId });
        if (accepted === false) throw new Error('Unable to prepare conversion');
        prepared = true;
        if (cancelled) throw cancelledError();
      }
      dispatched = true;
      return await invoke(command, args, options, onIncident);
    } finally {
      settled = true;
      if (cancellation) await cancellation.catch(() => {});
      if (prepared) {
        try { await invoke('release_conversion', { taskId }); } catch { /* An unused ticket also expires natively. */ }
      }
    }
  }

  return { cancel, run, get cancelled() { return cancelled; }, get dispatched() { return dispatched; } };
}

function protectedWordError(error) {
  const code = wordErrorCode(error);
  return code === 'render-failed' ? 'word-render:encryption-failed' : `word-render:${code}`;
}

export function resultOutputs(value) {
  const paths = new Set();
  function visit(item, key = '') {
    if (typeof item === 'string' && /^(output_path|output_dir|outputPath|outputDir|output_paths|path)$/.test(key) && item) paths.add(item);
    else if (Array.isArray(item)) item.forEach(child => visit(child, key));
    else if (item && typeof item === 'object') Object.entries(item).forEach(([name, child]) => visit(child, name));
  }
  visit(value); return [...paths];
}

export function createTrackedInvoke({ invoke, listen, center, isEnabled = () => true }) {
  let tail = Promise.resolve();
  const conversions = new Map();
  const wordConversions = new Map();
  async function trackedInvoke(command, args, options) {
    if (command === 'cancel_word_to_pdf') {
      const taskId = wordConversions.get(args?.jobId);
      return taskId ? center.cancel(taskId) : invoke(command, args, options);
    }
    if (command === 'cancel_convert') {
      if (!args?.taskId) return false;
      const operation = conversions.get(args.taskId);
      if (operation) return operation.cancel();
      return invoke(command, { taskId: args.taskId }, options);
    }
    const spec = isEnabled() ? COMMANDS[command] : null;
    const word = command === 'convert_word_to_pdf';
    const taskId = !word && (args?.taskId || (spec ? crypto.randomUUID() : null));
    if (taskId && SCOPED_CONVERSIONS.has(command) && conversions.has(taskId)) {
      throw new Error('Conversion task ID is already in use');
    }
    if (!spec) {
      if (!taskId || !SCOPED_CONVERSIONS.has(command)) return invoke(command, args, options);
      const run = createConversionRun(invoke, 'cancel_convert', { taskId });
      conversions.set(taskId, run);
      try { return await run.run(command, args, options); }
      finally { conversions.delete(taskId); }
    }
    const sensitive = word && Boolean(args?.encryption);
    const restoring = !word && Boolean(args?.toolknitRecovery);
    let recovery = word ? createWordHistory(args)
      : restoring ? sanitizeBatchHistory(args.toolknitRecovery) : createBatchHistory(command, args);
    if (restoring) {
      if (!recovery || recovery.command !== command) throw new Error('batch-history:invalid-recovery');
      const { toolknitRecovery, ...nativeArgs } = batchRecoveryArgs(recovery);
      args = nativeArgs;
    }
    if (!word) args = { ...args, taskId };
    const run = word ? createConversionRun(invoke, 'cancel_word_to_pdf', { jobId: args.jobId })
      : createConversionRun(invoke, 'cancel_convert', { taskId });
    let task;
    let unlisten;
    const previous = tail;
    let release;
    tail = new Promise(resolve => { release = resolve; });
    if (!word) conversions.set(taskId, { cancel: () => task ? center.cancel(task.id) : run.cancel() });
    try {
      task = center.begin({ id: taskId || undefined, label: spec[0], tool: spec[1], recovery,
        cancel: async () => {
          const dispatched = run.dispatched;
          if (!await run.cancel()) throw new Error('取消请求未被接受 / Cancellation was not accepted');
          if (!dispatched) {
            if (sensitive) args.encryption.password = '';
            task.fail(cancelledError());
          }
        },
        retry: sensitive || word && recovery ? undefined
          : () => recovery?.kind === 'batch' ? trackedInvoke(command, batchRecoveryArgs(recovery), options)
            : trackedInvoke(command, { ...args, ...(word ? { jobId: crypto.randomUUID() } : { taskId: crypto.randomUUID() }) }, options)
      });
      if (word) wordConversions.set(args.jobId, task.id);
      if (run.cancelled) task.fail(cancelledError());
      else task.queued();
      await previous;
      if (run.cancelled) throw cancelledError();
      task.start();
      if (recovery?.kind === 'batch') {
        try { recovery = await prepareBatchHistory(recovery,invoke,{restoring}); }
        catch (error) { if (restoring) throw error; recovery = null; }
        if (run.cancelled) throw cancelledError();
        task.recovery?.(recovery);
      }
      try {
        unlisten = await listen(command === 'convert_word_to_pdf' ? 'word-to-pdf-progress' : 'convert-task-progress', event => {
          const value = event?.payload || {};
          if (command === 'convert_word_to_pdf' && (value.job_id ?? value.jobId) !== args.jobId) return;
          if (!word && value.task_id !== taskId) return;
          if (recovery?.kind === 'batch') {
            const next = recordBatchProgress(recovery,args.inputPaths,value);
            if (next !== recovery) { recovery = next; task.recovery?.(recovery); }
          } else if (recovery && value.file) { recovery = updateWordHistory(recovery, value.file); task.recovery?.(recovery); }
          const percent = value.percent ?? (command !== 'convert_word_to_pdf' && value.total > 0
            ? (Math.max(0,Number(value.current)-1)+Math.max(0,Math.min(1,Number(value.progress)||0)))/value.total*100
            : value.progress ?? (value.total > 0 ? value.current / value.total * 100 : null));
          task.progress(percent, value.message || value.current_file || value.file_name || '');
        });
      } catch { /* progress is optional */ }
      const result = await run.run(command, args, options, id => {
        if (!run.cancelled) task.incident?.(id);
      });
      const inputs = Array.isArray(args?.inputPaths) ? args.inputPaths : [];
      const allSucceeded = inputs.length > 0 && (command === 'convert_word_to_pdf'
        ? result?.files?.length === inputs.length && result.files.every(file => file.status === 'success')
        : Number(result?.fail_count) === 0 && Number(result?.success_count) === inputs.length);
      if (recovery?.kind === 'batch') {
        if (allSucceeded) {
          recovery = sanitizeBatchHistory({ ...recovery, files: recovery.files.map(file => args.inputPaths.includes(file.inputPath) ? { ...file,status:'success' } : file) });
        }
        task.recovery?.(recovery);
      } else if (recovery) { for (const file of result?.files || []) recovery = updateWordHistory(recovery, file); task.recovery?.(recovery); }
      const outputs = resultOutputs(result);
      if (result?.cancelled || run.cancelled && !allSucceeded) task.fail(cancelledError(), { outputs });
      else if (Number(result?.fail_count) > 0 || result?.files?.some(row => row.status === 'failed')) {
        const errors = result.errors || result.files?.filter(row => row.error).map(row => row.error) || [];
        const message = sensitive
          ? errors.map(protectedWordError).join('\n') || protectedWordError()
          : errors.join('\n') || '部分文件处理失败 / Some files failed';
        task.fail(new Error(message), { outputs });
      } else if (recovery?.kind === 'batch' && recovery.files.some(file => file.status !== 'success')) {
        task.fail(Object.assign(new Error('任务未全部完成 / Task did not finish all files'), { code: 'CANCELLED' }), { outputs });
      } else task.finish({ outputs });
      return result;
    } catch (error) {
      const safeError = run.cancelled ? cancelledError() : sensitive ? new Error(protectedWordError(error)) : error;
      task?.fail(safeError,
        { outputs: recovery?.kind === 'batch' && recovery.files.some(file=>file.status==='success') ? [recovery.outputDir] : [] }); throw safeError;
    } finally {
      if (sensitive) args.encryption.password = '';
      try { unlisten?.(); } catch {}
      if (word) wordConversions.delete(args.jobId);
      else conversions.delete(taskId);
      release();
    }
  }
  center.setRecoveryRunner?.(history => trackedInvoke(history.command,batchRecoveryArgs(history)));
  return trackedInvoke;
}
