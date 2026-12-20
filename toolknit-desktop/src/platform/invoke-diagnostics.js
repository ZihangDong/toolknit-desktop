import { wordDiagnosticId } from './diagnostic-guidance.js';

const CODE = /^[a-z][a-z0-9-]{1,32}:[a-z][a-z0-9_-]{1,55}(?::[a-z0-9_-]{1,32}){0,3}$/;
const STRUCTURED_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;
const NATIVE_INCIDENT_COMMANDS = new Set([
  'convert_audio_batch', 'convert_video_batch', 'extract_audio',
  'encrypt_pdf', 'decrypt_pdf', 'compress_pdf', 'begin_pdf_compress_write',
  'append_pdf_compress_chunk', 'append_pdf_compress_chunk_binary', 'finalize_pdf_compress_write', 'finalize_pdf_enhance_write',
]);
const BATCH_CODES = new Map([
  ['convert_image_batch', /^TK-IMAGE-00[0-6]$/],
  ['compress_image_batch', /^TK-IMAGE-00[0-6]$/],
  ['convert_audio_batch', /^TK-MEDIA-00[1-7]$/],
  ['convert_video_batch', /^TK-MEDIA-00[1-7]$/],
]);
const RECORDING_CODES = new Set([
  'captureFailed', 'previewFailed', 'sourcesFailed', 'noSources', 'unsupported', 'unavailable',
  'needsFfmpeg', 'saveFailed', 'fileExists', 'savedTemporary', 'diskSpaceFailed', 'lowSpace', 'historyUnavailable', 'historyFileUnavailable',
  'historyDeleteFailed', 'historyIdentityMismatch', 'historyRevealFailed', 'playFailed', 'audioMeterUnavailable', 'profilesFailed',
  'recoveryFailed', 'recoverySourceUnavailable', 'invalidVideoOutput', 'maskGeometryChanged', 'toolbarExclusionFailed',
  'audioFailed', 'audioInterrupted', 'applicationAudioFailed', 'systemSoundFailed', 'microphoneFailed',
  'invalidPath', 'lowSpaceStopped', 'savedInterrupted', 'recoveryUnavailable', 'videoEncoderUnavailable', 'nativeEncoderUnavailable',
  'nativeEncoderStartFailed', 'nativeEncoderInterrupted',
  'exportFailed', 'sizeExportFailed', 'editFailed', 'subtitleFailed', 'burnSubtitlesFailed', 'trimFailed', 'chapterExportFailed', 'cameraFailed'
]);

function failureCode(failure, operation) {
  const value = typeof failure === 'string' ? failure : failure?.message;
  if (failure?.name === 'AbortError' || value === 'cancelled' || value === 'Cancelled') return 'CANCELLED';
  if (operation === 'convert_word_to_pdf') {
    for (const candidate of [failure?.code, value]) {
      if (candidate === 'CANCELLED' || candidate === 'word-render:cancelled') return 'CANCELLED';
      if (wordDiagnosticId(candidate)) return candidate;
    }
    return 'unclassified';
  }
  for (const candidate of [failure?.code, value]) {
    if (typeof candidate === 'string' && candidate.length <= 100 && (CODE.test(candidate) || /^TK-[A-Z]+-\d{3}$/.test(candidate))) return candidate;
  }
  if (typeof failure?.code === 'string' && STRUCTURED_CODE.test(failure.code)) return failure.code;
  if (operation === 'screen_recording' && RECORDING_CODES.has(value)) {
    return `screen-recording:${value.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())}`;
  }
  return 'unclassified';
}

export function diagnoseInvoke(invoke, isDesktop, { now = Date.now, createId = () => `tk-${globalThis.crypto.randomUUID()}` } = {}) {
  const recent = new Map();
  function report(operation, action, outcome, failures, started, operationId, onIncident, nativeIncidentId) {
    try {
      const codes = [...new Set(failures.map(failure => failureCode(failure, operation)))]
        .filter(code => code !== 'CANCELLED' && !code.endsWith(':cancelled'))
        .slice(0, 20);
      if (!codes.length) return;
      const time = now();
      const signature = JSON.stringify([operation, action, outcome, codes, operationId]);
      // Each tracked run needs its own incident, even for two identical failures.
      if (!onIncident && !nativeIncidentId) {
        if (recent.has(signature) && time - recent.get(signature) < 5000) return;
        recent.set(signature, time);
        if (recent.size > 100) recent.delete(recent.keys().next().value);
      }
      const detail = { operation, action, outcome, codes, incidentId: nativeIncidentId ?? createId(), durationMs: Math.max(0, Math.round(time - started)) };
      if (operationId) detail.operationId = operationId;
      void Promise.resolve()
        .then(() => invoke('record_tool_failure', detail))
        .then(() => onIncident?.(detail.incidentId))
        .catch(() => {});
    } catch {
      // Reporting must preserve the original result even if metadata is unavailable.
    }
  }

  return async function invokeWithDiagnostics(command, args, options, onIncident) {
    if (!isDesktop() || command.startsWith('plugin:') || command === 'record_tool_failure') {
      return invoke(command, args, options);
    }
    const started = now();
    const candidate = args?.request?.action;
    const action = typeof candidate === 'string' && /^[a-z][a-zA-Z0-9]{0,48}$/.test(candidate) ? candidate : null;
    const captureId = value => /^(?:screen_recording|quick_screenshot)$/.test(command)
      && typeof value === 'string' && /^op-[a-f0-9]{32}$/.test(value) ? value : null;
    const requestedId = captureId(args?.request?.operationId);
    let nativeIncidentId;
    if (NATIVE_INCIDENT_COMMANDS.has(command)) {
      try { nativeIncidentId = createId(); } catch { /* diagnostics are optional */ }
    }
    try {
      const binaryIncident = nativeIncidentId && command === 'append_pdf_compress_chunk_binary';
      const invokeArgs = nativeIncidentId && !binaryIncident ? { ...args, diagnosticIncidentId: nativeIncidentId } : args;
      const invokeOptions = binaryIncident
        ? { ...options, headers: { ...options?.headers, 'x-toolknit-incident': nativeIncidentId } } : options;
      const result = await invoke(command, invokeArgs, invokeOptions);
      const failures = ['files', 'items', 'results'].flatMap(key => Array.isArray(result?.[key])
        ? result[key].filter(item => item?.status === 'failed' || item?.ok === false || item?.success === false).map(item => item.error)
        : []);
      const allowedCodes = BATCH_CODES.get(command);
      const batchCodes = allowedCodes && Array.isArray(result?.diagnostic_codes)
        ? result.diagnostic_codes.filter(code => typeof code === 'string' && allowedCodes.test(code))
        : [];
      if (batchCodes.length) failures.push(...batchCodes);
      else if (Array.isArray(result?.errors)) failures.push(...result.errors);
      if (!result?.cancelled && (result?.phase === 'failed' || result?.status === 'failed' || result?.success === false || result?.ok === false)) {
        report(command, action, 'state-failed', [result.error ?? null, ...failures], started, captureId(result.operationId) ?? requestedId, onIncident, nativeIncidentId);
      } else if (!result?.cancelled && (failures.length || result?.fail_count > 0 || result?.failCount > 0 || Number.isFinite(result?.failed) && result.failed > 0)) {
        report(command, action, 'batch-failed', failures.length ? failures : [null], started, requestedId, onIncident, nativeIncidentId);
      }
      return result;
    } catch (error) {
      report(command, action, 'rejected', [error], started, requestedId, onIncident, nativeIncidentId);
      throw error;
    }
  };
}
