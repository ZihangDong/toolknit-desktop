import wordCategories from './word-diagnostic-categories.json' with { type: 'json' };
import pdfCategories from './pdf-diagnostic-categories.json' with { type: 'json' };

export const validIncidentId = id => typeof id === 'string'
  && /^tk-(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|legacy-\d{1,10}-\d{1,20})$/.test(id);

const batchAdvice = {
  'TK-IMAGE-001': 'imageDecode',
  'TK-IMAGE-002': 'imageOutput',
  'TK-IMAGE-003': 'imageLimit',
  'TK-IMAGE-004': 'imageInput',
  'TK-IMAGE-005': 'imageFormat',
  'TK-IMAGE-006': 'imageRequest',
  'TK-MEDIA-001': 'mediaStart',
  'TK-MEDIA-002': 'mediaExit',
  'TK-MEDIA-003': 'mediaProcess',
  'TK-MEDIA-004': 'mediaOutput',
  'TK-MEDIA-005': 'mediaInput',
  'TK-MEDIA-006': 'mediaSettings',
  'TK-MEDIA-007': 'ffmpeg',
  ...Object.fromEntries(Object.entries(wordCategories).map(([id, category]) => [id, category.advice])),
  ...Object.fromEntries(Object.entries(pdfCategories).map(([id, category]) => [id, category.advice])),
};

const wordIds = new Map(Object.entries(wordCategories).flatMap(([id, category]) =>
  category.codes.map(code => [`word-render:${code}`, id])));

export const wordDiagnosticId = code => wordIds.get(code);
export const wordDiagnosticIds = (codes = []) => [...new Set(codes.map(wordDiagnosticId).filter(Boolean))];
const pdfIds = new Map(Object.entries(pdfCategories).flatMap(([id, category]) =>
  category.codes.map(code => [code, id])));
const pdfDiagnosticIds = (codes = []) => [...new Set(codes.map(code =>
  typeof code === 'string' && pdfIds.get(code.replace(/^code:/, ''))).filter(Boolean))];

export function diagnosticRecommendations(incident) {
  const specific = [diagnosticIdentity(incident), ...(incident.codes || []), ...wordDiagnosticIds(incident.codes), ...pdfDiagnosticIds(incident.codes)]
    .filter(code => Object.hasOwn(batchAdvice, code))
    .map(code => batchAdvice[code]);
  return specific.length ? [...new Set(specific)] : [diagnosticAdvice(incident)];
}

/** Suggestions are troubleshooting steps; an error code alone is not a proven root cause. */
export function diagnosticIdentity({ errorId, operation = '', codes = [] } = {}) {
  const identities = [errorId, ...codes];
  const explicit = identities.find(code => typeof code === 'string'
    && !['TK-OFFICE-000', 'TK-PDF-000'].includes(code) && /^TK-[A-Z]+-\d{3}$/.test(code));
  if (explicit) return explicit;
  for (const code of codes) {
    const wordId = wordDiagnosticId(code);
    if (wordId) return wordId;
  }
  const [pdfId] = pdfDiagnosticIds(codes);
  if (pdfId) return pdfId;
  if (identities.includes('TK-OFFICE-000')) return 'TK-OFFICE-000';
  if (identities.includes('TK-PDF-000')) return 'TK-PDF-000';
  const code = codes.join(' ');
  if (/MF_E_TRANSFORM_TYPE_NOT_SET/.test(code)) return 'TK-REC-002';
  if (/WEBVIEW_INVALID_STATE/.test(code)) return 'TK-CORE-002';
  if (/TASKBAR_START_TIMEOUT/.test(code)) return 'TK-SYS-001';
  if (/RECORDING_TOOLBAR_HANDLE_UNAVAILABLE/.test(code)) return 'TK-REC-005';
  if (/BACKGROUND_RESOLVE_FAILED/.test(code)) return 'TK-SYS-002';
  if (/ffmpeg|dependency|download/.test(operation + ' ' + code)) return 'TK-DEP-000';
  if (/screen-recording:(?:audio-|application-audio|system-sound|microphone)/.test(code)) return 'TK-REC-003';
  if (/screen-recording:(?:history|profiles)/.test(code)) return 'TK-REC-007';
  if (/screen-recording:(?:save|file-exists|disk-space-failed|invalid-path|low-space|invalid-video-output)/.test(code)) return 'TK-REC-004';
  if (/screen-recording:recovery/.test(code)) return 'TK-REC-006';
  if (/screen-recording:camera/.test(code)) return 'TK-REC-008';
  if (/screen-recording:(?:native-encoder|video-encoder|export|size-export|edit|subtitle|burn-subtitles|trim|chapter-export)/.test(code)) return 'TK-REC-002';
  if (/screen_recording/.test(operation)) return 'TK-REC-001';
  if (/screenshot.*(?:window|viewer)/.test(code)) return 'TK-SHOT-002';
  if (/screenshot.*ocr/.test(code)) return 'TK-SHOT-004';
  if (/screenshot.*clipboard/.test(code)) return 'TK-SHOT-005';
  if (/screenshot.*(?:save|write|output)/.test(code)) return 'TK-SHOT-003';
  if (/screenshot/.test(operation + ' ' + code)) return 'TK-SHOT-001';
  if (/ai_|completion/.test(operation)) return 'TK-AI-000';
  if (/local_translation/.test(operation)) return 'TK-TRANSLATE-000';
  if (/transcri|recognition/.test(operation)) return 'TK-TRANS-000';
  if (/ocr/.test(operation)) return 'TK-OCR-000';
  if (/word-render|office|uno|word_to_pdf|ppt|excel_to_pdf/.test(operation + ' ' + code)) return 'TK-OFFICE-000';
  if (/audio|video|transcri|media/.test(operation)) return 'TK-MEDIA-000';
  if (/pdf/.test(operation)) return 'TK-PDF-000';
  if (/image|ocr/.test(operation)) return 'TK-IMAGE-000';
  if (/file|directory|output/.test(operation)) return 'TK-FILE-000';
  return 'TK-CORE-000';
}

export function diagnosticAdvice(incident = {}) {
  const { codes = [] } = incident;
  const identity = diagnosticIdentity(incident);
  const hasCode = (...values) => codes.some(code => typeof code === 'string' && values.includes(code.replace(/^code:/, '')));
  if (identity === 'TK-REC-001' && hasCode('sourceDisconnected', 'screen-recording:source-disconnected')) return 'recordingSource';
  if (identity === 'TK-REC-003' && hasCode('audioReconnectOpenFailed', 'audioReconnectStartFailed')) return 'audioReconnectFailed';
  if (identity === 'TK-REC-003' && hasCode('audioReconnectDeviceUnavailable')) {
    if (incident.stage === 'microphone-reconnect') return 'microphoneDisconnected';
    if (incident.stage === 'system-audio-reconnect') return 'systemDisconnected';
  }
  if (identity === 'TK-REC-003' && hasCode('microphoneDisconnected', 'screen-recording:microphone-disconnected')) return 'microphoneDisconnected';
  if (identity === 'TK-REC-003' && hasCode('systemDisconnected', 'screen-recording:system-disconnected')) return 'systemDisconnected';
  if (identity === 'TK-REC-004' && hasCode('savedTemporary', 'screen-recording:saved-temporary')) return 'recordingTemporary';
  if (identity === 'TK-REC-004' && hasCode('disk-full', 'reason:disk-full', 'lowSpaceStopped', 'screen-recording:low-space-stopped')) return 'space';
  if (identity === 'TK-SHOT-004' && hasCode('ocr:not-installed', 'ocr:model-load', 'ocr:checksum', 'ocr:runtime-unavailable', 'ocr:model-dictionary', 'ocr:storage')) return 'screenshotOcrModel';
  if (identity === 'TK-SHOT-004' && hasCode('ocr:image-too-large', 'ocr:too-complex')) return 'screenshotOcrSize';
  if (identity === 'TK-SHOT-002' && incident.stage === 'editor-load') return 'screenshotEditor';
  if (identity === 'TK-SHOT-002' && hasCode('screenshot:viewer-limit')) return 'screenshotViewerLimit';
  if (identity === 'TK-REC-001') return 'recording';
  if (identity === 'TK-REC-002') return 'encoder';
  if (identity === 'TK-REC-005') return 'toolbar';
  if (identity === 'TK-REC-003') return 'audio';
  if (identity === 'TK-REC-004' || identity === 'TK-SHOT-003') return 'output';
  if (identity === 'TK-REC-006') return 'recovery';
  if (identity === 'TK-REC-007') return 'history';
  if (identity === 'TK-REC-006' && hasCode('recoverySourceUnavailable', 'screen-recording:recovery-source-unavailable')) return 'recoverySource';
  if (identity === 'TK-REC-008') return 'camera';
  if (identity === 'TK-SHOT-001' || identity === 'TK-SHOT-002') return 'screenshot';
  if (identity === 'TK-SHOT-004') return 'ocr';
  if (identity === 'TK-SHOT-005') return 'clipboard';
  if (identity === 'TK-CORE-002') return 'webview';
  if (identity === 'TK-CORE-001') return 'panic';
  if (identity === 'TK-CORE-003') return 'window';
  if (identity === 'TK-CORE-004') return 'output';
  if (identity === 'TK-CORE-005') return 'devtools';
  if (identity === 'TK-SYS-001') return 'taskbar';
  if (identity === 'TK-SYS-002') return 'background';
  if (['TK-SYS-003', 'TK-SYS-004', 'TK-SYS-005', 'TK-SYS-006'].includes(identity)) return 'system';
  if (identity.startsWith('TK-FRONTEND-') && identity !== 'TK-FRONTEND-009') return 'frontend';
  if (identity === 'TK-DEP-001') return 'network';
  if (identity === 'TK-DEP-002') return 'checksum';
  if (identity === 'TK-DEP-003') return 'output';
  if (Object.hasOwn(batchAdvice, identity)) return batchAdvice[identity];
  if (identity.startsWith('TK-OFFICE-')) return 'office';
  if (identity.startsWith('TK-MEDIA-')) return 'media';
  const code = codes.join(' ');
  if (identity === 'TK-AI-001') return 'network';
  const ai = identity.startsWith('TK-AI-') || /ai-(?:provider|document|table|polish|translate):/.test(code);
  if (ai && /(?:http_error|http|http_status):(?:401|403)\b/.test(code)) return 'aiAuth';
  if (ai && /(?:http_error|http|http_status):429\b/.test(code)) return 'aiRate';
  if (ai && /timeout|network_error|connection_lost/.test(code)) return 'network';
  if (identity === 'TK-AI-003') return 'aiProtocol';
  if (['TK-OCR-003', 'TK-TRANS-003', 'TK-TRANSLATE-003'].includes(identity)) return 'output';
  if (identity.startsWith('TK-OCR-')) return 'ocr';
  if (identity.startsWith('TK-TRANS-')) return 'transcription';
  if (identity.startsWith('TK-TRANSLATE-')) return 'translation';
  if (identity === 'TK-FILE-001') return 'index';
  if (/MF_E_TRANSFORM_TYPE_NOT_SET/.test(code)) return 'encoder';
  if (/WEBVIEW_INVALID_STATE/.test(code)) return 'webview';
  if (/TASKBAR_START_TIMEOUT/.test(code)) return 'taskbar';
  if (/RECORDING_TOOLBAR_HANDLE_UNAVAILABLE/.test(code)) return 'toolbar';
  if (/BACKGROUND_RESOLVE_FAILED/.test(code)) return 'background';
  if (/needs-ffmpeg|ffmpeg.*(?:missing|unavailable|not-found)/i.test(code)) return 'ffmpeg';
  if (/disk-full|low-space|quota-exceeded/i.test(code)) return 'space';
  if (/permission-denied|output-publish|output-write|access-denied/i.test(code)) return 'output';
  if (/history-file-unavailable|history-delete-failed|history-reveal-failed/i.test(code)) return 'history';
  if (/screen-recording:(?:capture-failed|sources-failed|no-sources|unavailable|unsupported|preview-failed)/.test(code)) return 'recording';
  if (/word-render:|uno-|libreoffice/i.test(code)) return 'office';
  if (ai) return 'ai';
  if (identity.startsWith('TK-AI-')) return 'ai';
  if (identity.startsWith('TK-FILE-')) return 'output';
  if (identity === 'TK-FRONTEND-009') return 'feature';
  return 'unknown';
}

const legacySignals = [
  [/0xC00D6D60/i, 'MF_E_TRANSFORM_TYPE_NOT_SET'],
  [/WebView2.*0x8007139F/i, 'WEBVIEW_INVALID_STATE'],
  [/Taskbar component did not create its control window in time/i, 'TASKBAR_START_TIMEOUT'],
  [/Could not position the recording toolbar: the underlying handle is not available/i, 'RECORDING_TOOLBAR_HANDLE_UNAVAILABLE'],
  [/Custom background event: resolve-failed/i, 'BACKGROUND_RESOLVE_FAILED']
];

export function legacyFindings(text, file = 'toolknit-desktop.log') {
  return text.split(/\r?\n/).flatMap((line, index) => {
    const match = legacySignals.find(([pattern]) => pattern.test(line));
    const structured = line.match(/incident=([a-zA-Z0-9_:-]{1,100}) operation=([a-zA-Z0-9_:-]{1,100}) action=([a-zA-Z0-9_:-]{1,100}) outcome=(?:rejected|batch-failed|state-failed) duration_ms=(?:Some\((\d+)\)|None) codes=([a-zA-Z0-9_:,-]+)/);
    const timestamp = line.match(/^\[(\d{4}-\d{2}-\d{2})\]\[(\d{2}:\d{2}:\d{2})\]/);
    const wordStage = line.match(/\bstage=(word-render:[a-z-]{1,55})(?=\s|$)/)?.[1];
    const wordId = wordDiagnosticId(wordStage);
    const errorId = wordId || line.match(/\berror_id=(TK-[A-Z]+-\d{3})\b/)?.[1];
    if (!match && !structured && !errorId && !/\]\[(?:WARN|ERROR)\]/.test(line)) return [];
    const stage = wordId ? 'word-render' : line.match(/\bstage=([a-zA-Z0-9_-]{1,80})\b/)?.[1];
    const window = line.match(/\bwindow=([a-zA-Z0-9_-]{1,80})(?=\s|$)/)?.[1];
    const reportedIncident = line.match(/\bincident=([a-zA-Z0-9_:-]{1,100})(?=\s|$)/)?.[1];
    const details = [...line.matchAll(/\b(code|reason|cause|io_kind|kind|hresult|os|http|status|exit|os_code|os_error|http_status|exit_code|sqlite|extended)=(?:Some\()?([a-zA-Z0-9_:-]{1,80})(?:\))?(?=\s|$)/g)]
      .filter(([, , value]) => value !== 'None' && value !== 'unavailable')
      .map(([, key, value]) => `${key}:${value}`);
    if (wordId) details.push(wordStage);
    return [{ incidentId: structured?.[1] || reportedIncident || `legacy-${file.replace(/[^a-zA-Z0-9-]/g, '-')}-${index + 1}`, file, line: index + 1,
      ...(errorId ? { errorId } : {}), ...(stage ? { stage } : {}),
      ...(window ? { window } : {}),
      atMs: timestamp ? Date.parse(`${timestamp[1]}T${timestamp[2]}Z`) : null,
      operation: structured?.[2] || 'legacy-log', action: structured && structured[3] !== 'none' ? structured[3] : null,
      codes: structured ? structured[5].split(',').slice(0, 20) : [...(match ? [match[1]] : []), ...details].slice(0, 20).concat(!match && !details.length ? ['unclassified'] : []) }];
  });
}
