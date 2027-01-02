import { onLangChange, t } from '../i18n.js';
import { rawInvoke } from '../platform/tauri-runtime.js';
import { pdfCapacityStatus, readPdfPageMode, resolvePdfCapacity, setAppPdfCapacity, writePdfPageMode } from '../core/limits/pdf-capacity.js';

const mib = value => Number.isFinite(value) && value >= 0 ? Math.floor(value / (1024 ** 2)) : null;
const desktop = () => Boolean(globalThis.window?.__TAURI_INTERNALS__);
const supported = new Set(['accepted', 'page_limit', 'low_memory', 'low_disk', 'above_recommended',
  'high_resolution', 'mode_changed', 'auto_changed', 'sampling_failed', 'started', 'completed', 'cancelled',
  'timeout', 'output_large', 'render_failed', 'write_failed', 'import_failed']);
let cached = resolvePdfCapacity(readPdfPageMode());
let showToast = () => {};
let pending = null;
let lastResolvedAuto = null;
let bound = false;
let sampleWarningShown = false;

const label = value => t(`pdfCapacity.modes.${value}`);
const translate = (value, params) => t(`pdfCapacity.${value}`, params);
const printablePages = value => Number.isFinite(value) ? value : label('unlimited');

function warn(key, params, kind = 'warning') {
  showToast(translate(key, params), { kind, duration: kind === 'warning' ? 9000 : 5500 });
}

function record(capacity, { tool, stage, result, pages = 0, limit = null, dpi = 0, elapsedMs = 0, processedPages = null }) {
  if (!desktop() || !supported.has(result)) return;
  const resources = capacity.resources;
  const details = {
    tool, stage, result, mode: capacity.mode, tier: capacity.tier, recommended: capacity.recommended,
    pages, pageLimit: Number.isFinite(limit) ? limit : null, dpi,
    totalMemoryMiB: mib(resources.totalMemoryBytes), availableMemoryMiB: mib(resources.availableMemoryBytes),
    tempAvailableMiB: mib(resources.tempAvailableBytes), logicalCores: resources.logicalCores ?? null,
    elapsedMs, processedPages, traceId: capacity.traceId ?? null
  };
  void rawInvoke('record_pdf_capacity_event', { details }).catch(() => {});
}

export function currentPdfCapacity() {
  return resolvePdfCapacity(readPdfPageMode(), cached.resources);
}

export async function refreshPdfCapacity() {
  if (pending) return pending;
  pending = (async () => {
    let resources;
    let failed = false;
    if (desktop()) {
      try { resources = await rawInvoke('get_pdf_capacity_resources'); }
      catch { failed = true; }
    } else {
      const reportedGiB = Number(globalThis.navigator?.deviceMemory);
      // Browser memory reporting is coarse and does not expose current free memory.
      resources = { totalMemoryBytes: reportedGiB * 1024 ** 3, logicalCores: globalThis.navigator?.hardwareConcurrency };
    }
    const next = resolvePdfCapacity(readPdfPageMode(), resources);
    if (failed) {
      record(next, { tool: 'pdf', stage: 'resource_sample', result: 'sampling_failed' });
      if (next.mode === 'auto' && !sampleWarningShown) warn('sampleFailed');
      sampleWarningShown = true;
    } else sampleWarningShown = false;
    if (next.mode === 'auto' && lastResolvedAuto && next.tier !== lastResolvedAuto) {
      warn('autoChanged', { tier: label(next.tier), ordinary: next.ordinary, heavy: next.heavy });
      record(next, { tool: 'pdf', stage: 'resource_sample', result: 'auto_changed' });
    }
    lastResolvedAuto = next.mode === 'auto' ? next.tier : null;
    cached = next;
    if (bound) setAppPdfCapacity(next);
    return next;
  })();
  try { return await pending; }
  finally { pending = null; }
}

export function checkPdfCapacity(capacity, { tool, workload, pages, stage, dpi = 0 }) {
  const { result, limit } = pdfCapacityStatus(capacity, workload, pages, dpi);
  record(capacity, { tool, stage, result, pages, limit, dpi });
  if (result !== 'accepted') warn(result, { pages, limit: printablePages(limit), tier: label(capacity.tier),
    recommended: workload === 'heavy' ? capacity.recommendedHeavy : capacity.recommendedOrdinary });
  return !['page_limit', 'low_memory', 'low_disk'].includes(result);
}

export async function preparePdfCapacity(details) {
  const capacity = { ...await refreshPdfCapacity(), traceId: globalThis.crypto?.randomUUID?.() ?? null };
  return { capacity, allowed: checkPdfCapacity(capacity, details) };
}

export function reportPdfCapacityOutcome(capacity, details) {
  if (!capacity) return;
  record(capacity, details);
  if (details.toast !== false && ['cancelled', 'timeout', 'output_large', 'render_failed', 'write_failed', 'import_failed'].includes(details.result)) {
    warn(details.result, { pages: details.pages }, details.result === 'cancelled' ? 'info' : 'warning');
  }
}

export function bindPdfCapacitySettings({ root, notify }) {
  bound = true;
  setAppPdfCapacity(cached);
  showToast = notify;
  const select = root?.querySelector('#pdfPageProfile');
  const summary = root?.querySelector('#pdfPageProfileSummary');
  const update = () => {
    if (!select || !summary) return;
    const capacity = currentPdfCapacity();
    select.value = capacity.mode;
    summary.textContent = translate('summary', { tier: label(capacity.tier), ordinary: printablePages(capacity.ordinary),
      heavy: printablePages(capacity.heavy) });
  };
  select?.addEventListener('change', () => {
    try {
      const mode = writePdfPageMode(select.value);
      const capacity = currentPdfCapacity();
      setAppPdfCapacity(capacity);
      lastResolvedAuto = null;
      record(capacity, { tool: 'pdf', stage: 'settings', result: 'mode_changed' });
      if (mode === 'unlimited') warn('unlimitedWarning');
      else warn('modeChanged', { tier: label(mode) }, 'info');
      update();
      void refreshPdfCapacity().then(update);
    } catch { warn('saveFailed'); update(); }
  });
  onLangChange(update);
  update();
  return () => { update(); void refreshPdfCapacity().then(update); };
}
