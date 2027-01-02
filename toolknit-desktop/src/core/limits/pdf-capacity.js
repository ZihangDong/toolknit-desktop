import profiles from './pdf-capacity.json' with { type: 'json' };

const GIB = 1024 ** 3;
const storageKey = 'toolknit.pdfPageProfile';
let appCapacity = null;
export const PDF_PAGE_MODES = Object.freeze(['auto', ...profiles.map(profile => profile.id), 'unlimited']);

export function normalizePdfPageMode(mode) {
  return PDF_PAGE_MODES.includes(mode) ? mode : 'auto';
}

export function readPdfPageMode(storage) {
  try { return normalizePdfPageMode((storage ?? globalThis.localStorage)?.getItem(storageKey)); }
  catch { return 'auto'; }
}

export function writePdfPageMode(mode, storage) {
  const selected = normalizePdfPageMode(mode);
  (storage ?? globalThis.localStorage)?.setItem(storageKey, selected);
  return selected;
}

export function setAppPdfCapacity(capacity) {
  appCapacity = capacity;
}

export function appPdfPageLimit(workload, standaloneLimit) {
  return appCapacity?.[workload] ?? standaloneLimit;
}

export function resolvePdfCapacity(mode, resources = {}) {
  mode = normalizePdfPageMode(mode);
  resources ??= {};
  const automatic = profiles.findLast(({ memory, available, cores }) =>
    resources.totalMemoryBytes >= memory * GIB &&
    resources.availableMemoryBytes >= available * GIB &&
    resources.logicalCores >= cores) || profiles[0];
  const active = mode === 'auto' ? automatic : profiles.find(profile => profile.id === mode);
  return {
    mode, tier: active?.id ?? 'unlimited', recommended: automatic.id,
    recommendedOrdinary: automatic.ordinary, recommendedHeavy: automatic.heavy,
    ordinary: active?.ordinary ?? Infinity, heavy: active?.heavy ?? Infinity, resources
  };
}

export function pdfCapacityStatus(capacity, workload, pages, dpi = 0) {
  const limit = capacity[workload];
  const recommended = workload === 'heavy' ? capacity.recommendedHeavy : capacity.recommendedOrdinary;
  const { availableMemoryBytes, tempAvailableBytes } = capacity.resources;
  if (pages > limit) return { limit, result: 'page_limit' };
  if (workload === 'heavy' && Number.isFinite(availableMemoryBytes) && availableMemoryBytes < GIB / 2) {
    return { limit, result: 'low_memory' };
  }
  if (workload === 'heavy' && Number.isFinite(tempAvailableBytes) && tempAvailableBytes < GIB / 4) {
    return { limit, result: 'low_disk' };
  }
  if (pages > recommended) return { limit, result: 'above_recommended' };
  if (workload === 'heavy' && dpi >= 300 && pages >= recommended / 2) return { limit, result: 'high_resolution' };
  return { limit, result: 'accepted' };
}
