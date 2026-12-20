import { wordHistoryPath } from './word-conversion-history.js';

export const BATCH_COMMANDS = Object.freeze({
  convert_image_batch: { tool: 'image-convert', formats: ['JPG','JPEG','PNG','WEBP','BMP','GIF','SVG'] },
  compress_image_batch: { tool: 'image-compress', qualities: ['high','medium','low'] },
  convert_audio_batch: { tool: 'audio-convert', formats: ['MP3','AAC','WAV','FLAC','ALAC','OGG'] },
  convert_video_batch: { tool: 'video-convert', formats: ['MP4','MKV','MOV','WEBM','AVI'] }
});
const STATES = new Set(['pending','success','failed']);
const validStamp = value => typeof value === 'string' && /^[0-9:]{1,100}$/.test(value);

/** Allowlisted metadata only; never retain binary data, tokens or invocation objects. */
export function sanitizeBatchHistory(value) {
  const spec = BATCH_COMMANDS[value?.command];
  if (!spec || value.version !== 1 || value.kind !== 'batch' || !wordHistoryPath(value.outputDir)
    || !Array.isArray(value.files) || !value.files.length || value.files.length > 100) return null;
  const targetFormat = spec.formats ? String(value.targetFormat || '').toUpperCase() : undefined;
  if (spec.formats && !spec.formats.includes(targetFormat)) return null;
  const quality = value.quality ?? null;
  if (spec.qualities && !spec.qualities.includes(quality)) return null;
  if (!spec.qualities && quality !== null && !['high','medium','low','128k','192k','320k'].includes(quality)) return null;
  const seen = new Set(), files = [];
  for (const file of value.files) {
    if (!wordHistoryPath(file?.inputPath) || seen.has(file.inputPath.toLowerCase())) return null;
    if (file.stamp != null && !validStamp(file.stamp)) return null;
    seen.add(file.inputPath.toLowerCase());
    files.push({ inputPath: file.inputPath, stamp: validStamp(file.stamp) ? file.stamp : null,
      status: STATES.has(file.status) ? file.status : 'pending' });
  }
  return { version: 1, kind: 'batch', command: value.command, outputDir: value.outputDir,
    ...(targetFormat ? { targetFormat } : {}), quality, files };
}
export function createBatchHistory(command, args) {
  return sanitizeBatchHistory({ ...args, version: 1, kind: 'batch', command,
    files: args?.inputPaths?.map(inputPath => ({ inputPath, status: 'pending' })) });
}
export function batchCanRecover(value) {
  const recipe = sanitizeBatchHistory(value);
  const pending = recipe?.files.filter(file => file.status !== 'success');
  return Boolean(pending?.length && pending.every(file => file.stamp));
}
export function recordBatchProgress(history, inputPaths, progress) {
  if (!history || !['done','error'].includes(progress?.status)) return history;
  const index = Number(progress.current) - 1;
  if (!Number.isInteger(index) || !inputPaths[index]) return history;
  const inputPath = inputPaths[index];
  if (progress.file_name && inputPath.split(/[\\/]/).pop() !== progress.file_name) return history;
  return sanitizeBatchHistory({ ...history, files: history.files.map(file => file.inputPath === inputPath
    ? { ...file, status: progress.status === 'done' ? 'success' : 'failed' } : file) });
}
export async function prepareBatchHistory(history, invoke, { restoring = false } = {}) {
  const pending = history.files.filter(file => file.status !== 'success');
  const probes = await invoke('inspect_conversion_sources', { inputPaths: pending.map(file => file.inputPath) });
  const known = new Map(Array.isArray(probes) ? probes.map(probe => [probe.inputPath, probe.stamp]) : []);
  for (const file of pending) if (restoring && (!file.stamp || known.get(file.inputPath) !== file.stamp)) {
    throw new Error(known.get(file.inputPath) ? '源文件已变更，请重新选择文件 / Source changed; reselect the file' : '源文件不可用，请重新选择文件 / Source unavailable; reselect the file');
  }
  return sanitizeBatchHistory({ ...history, files: history.files.map(file => file.status === 'success' ? file
    : { ...file, stamp: validStamp(known.get(file.inputPath)) ? known.get(file.inputPath) : null }) });
}
export function batchRecoveryArgs(value) {
  const history = sanitizeBatchHistory(value);
  if (!batchCanRecover(history)) throw new Error('无法恢复此任务，请重新选择文件 / Reselect files to run this task');
  return { inputPaths: history.files.filter(file => file.status !== 'success').map(file => file.inputPath),
    outputDir: history.outputDir, ...(history.targetFormat ? { targetFormat: history.targetFormat } : {}),
    ...(history.quality != null || history.command === 'convert_audio_batch' ? { quality: history.quality } : {}),
    toolknitRecovery: history };
}
