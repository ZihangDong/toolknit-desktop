import { sanitizeWordHistory } from './word-conversion-history.js';
import { validIncidentId } from '../platform/diagnostic-guidance.js';
import { BATCH_COMMANDS, sanitizeBatchHistory, batchCanRecover } from './batch-conversion-history.js';
const STORAGE_KEY = 'toolknit.tasks.v1';
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);

/** Metadata only: file bytes and credentials never enter task history. */
export function createTaskCenter({ storage, limit = 100, now = () => new Date().toISOString(),
  notifyMs = 80, persistMs = 300, schedule = setTimeout, unschedule = clearTimeout } = {}) {
  const listeners = new Set(), actions = new Map();
  let notifyTimer = null, persistTimer = null, dirty = false;
  let recoveryRunner;
  function cleanRecovery(tool, value) {
    if (tool === 'word-to-pdf') return sanitizeWordHistory(value);
    const recipe = sanitizeBatchHistory(value);
    return recipe && BATCH_COMMANDS[recipe.command].tool === tool ? recipe : null;
  }
  let persistenceAvailable = Boolean(storage?.setItem);
  function cleanRow(row) {
    if (!row || typeof row.id !== 'string' || typeof row.label !== 'string') return null;
    return { id: row.id.slice(0, 100), label: row.label.slice(0, 240), tool: String(row.tool || '').slice(0, 100),
      state: String(row.state || 'interrupted'), progress: Number.isFinite(row.progress) ? row.progress : null,
      message: String(row.message || '').slice(0, 4096), createdAt: typeof row.createdAt === 'string' && Number.isFinite(Date.parse(row.createdAt)) ? row.createdAt.slice(0, 80) : now(),
      ...(typeof row.finishedAt === 'string' && Number.isFinite(Date.parse(row.finishedAt)) ? { finishedAt: row.finishedAt.slice(0, 80) } : {}),
      outputs: Array.isArray(row.outputs) ? row.outputs.filter(path => typeof path === 'string' && path.length <= 4096 && !path.includes('\0')).slice(0, 500) : [],
      ...(row.state === 'failed' && validIncidentId(row.incidentId) ? { incidentId: row.incidentId } : {}),
      ...(cleanRecovery(row.tool,row.recovery) ? { recovery: cleanRecovery(row.tool,row.recovery) } : {}) };
  }
  let tasks = [];
  try {
    const saved = JSON.parse(storage?.getItem(STORAGE_KEY) || '[]');
    if (Array.isArray(saved)) tasks = saved.slice(0, limit).map(cleanRow).filter(Boolean)
      .map(row => TERMINAL.has(row.state) ? row : { ...row, state: 'interrupted', finishedAt: now(), message: 'interrupted' });
  } catch { persistenceAvailable = false; }
  function persist() {
    if (persistTimer !== null) unschedule(persistTimer);
    persistTimer = null;
    if (!dirty) return;
    dirty = false;
    try { storage?.setItem(STORAGE_KEY, JSON.stringify(tasks.map(cleanRow))); persistenceAvailable = Boolean(storage?.setItem); }
    catch { persistenceAvailable = false; }
  }
  function notify() {
    if (notifyTimer !== null) unschedule(notifyTimer);
    notifyTimer = null;
    for (const fn of listeners) { try { fn(); } catch {} }
  }
  function publish({ progressOnly = false } = {}) {
    dirty = true;
    if (progressOnly) {
      if (notifyTimer === null) { notifyTimer = schedule(notify, notifyMs); notifyTimer?.unref?.(); }
      // Do not reset this deadline: long running jobs still checkpoint regularly.
      if (persistTimer === null) { persistTimer = schedule(persist, persistMs); persistTimer?.unref?.(); }
      return;
    }
    const active = tasks.filter(row => !TERMINAL.has(row.state));
    const recent = tasks.filter(row => TERMINAL.has(row.state)).slice(0, limit);
    const kept = new Set([...active, ...recent].map(row => row.id));
    tasks = tasks.filter(row => kept.has(row.id));
    for (const id of actions.keys()) if (!kept.has(id)) actions.delete(id);
    persist();
    notify();
  }
  function update(id, patch) {
    const row = tasks.find(item => item.id === id);
    if (!row) return;
    Object.assign(row, patch); publish();
  }
  function begin({ id = globalThis.crypto?.randomUUID?.() || `task-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    label, tool = '', cancel, retry, recovery } = {}) {
    const recipe = cleanRecovery(tool,recovery);
    tasks.unshift({ id, label: String(label || tool), tool, state: 'running', progress: null, message: '', createdAt: now(), outputs: [], ...(recipe ? { recovery: recipe } : {}) });
    actions.set(id, { cancel, retry }); publish();
    let settled = false;
    let incidentId;
    return {
      id,
      incident(value) {
        if (incidentId || !validIncidentId(value)) return;
        incidentId = value;
        if (tasks.find(row => row.id === id)?.state === 'failed') update(id, { incidentId });
      },
      recovery(value) { if (!settled) update(id, { recovery: cleanRecovery(tool,value) }); },
      queued() { if (!settled) update(id, { state: 'queued' }); },
      start() { if (!settled) update(id, { state: 'running' }); },
      disableCancellation() { const action = actions.get(id); if (action) action.cancel = null; publish(); },
      progress(percent, message = '') {
        if (settled) return;
        const value = Number(percent);
        const progress = percent === null || !Number.isFinite(value) ? null : Math.max(0, Math.min(99, value));
        const row = tasks.find(item => item.id === id);
        if (!row || row.progress === progress && row.message === message) return;
        Object.assign(row, { progress, message }); publish({ progressOnly: true });
      },
      finish({ outputs = [], message = '' } = {}) {
        if (settled) return; settled = true;
        actions.delete(id);
        update(id, { state: 'succeeded', progress: 100, outputs: outputs.filter(path => typeof path === 'string'), message, finishedAt: now() });
      },
      fail(error, { outputs = [] } = {}) {
        if (settled) return; settled = true;
        const cancelled = error?.name === 'AbortError' || error?.code === 'CANCELLED';
        update(id, { state: cancelled ? 'cancelled' : 'failed', outputs, message: String(error?.message || error), finishedAt: now(),
          ...(!cancelled && incidentId ? { incidentId } : {}) });
      }
    };
  }
  if (tasks.length) publish();
  return {
    begin,
    flush() { persist(); if (notifyTimer !== null) notify(); },
    dispose() { persist(); if (notifyTimer !== null) unschedule(notifyTimer); notifyTimer = null; listeners.clear(); actions.clear(); },
    list: () => tasks.map(row => ({ ...cleanRow(row), canRecover: TERMINAL.has(row.state) && Boolean(row.recovery)
      && (row.tool === 'word-to-pdf' || batchCanRecover(row.recovery)), canCancel: ['queued', 'running'].includes(row.state) && typeof actions.get(row.id)?.cancel === 'function', canRetry: ['failed', 'cancelled'].includes(row.state) && typeof actions.get(row.id)?.retry === 'function' })),
    setRecoveryRunner(run) { recoveryRunner = run; },
    recover(id) {
      const row = tasks.find(item => item.id === id);
      if (!row || !TERMINAL.has(row.state) || !batchCanRecover(row.recovery) || !recoveryRunner) return;
      return recoveryRunner(sanitizeBatchHistory(row.recovery));
    },
    persistenceAvailable: () => persistenceAvailable,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async cancel(id) {
      const row = tasks.find(item => item.id === id), action = actions.get(id)?.cancel;
      if (!['queued', 'running'].includes(row?.state) || typeof action !== 'function') return false;
      const previousState = row.state;
      update(id, { state: 'cancelling' });
      try { await action(); return true; } catch (error) {
        if (row.state === 'cancelling') update(id, { state: previousState, message: String(error?.message || error) });
        return false;
      }
    },
    retry(id) {
      const row = tasks.find(item => item.id === id);
      if (!['failed', 'cancelled'].includes(row?.state)) return;
      return actions.get(id)?.retry?.();
    },
    clearFinished() {
      const removed = tasks.filter(row => TERMINAL.has(row.state));
      tasks = tasks.filter(row => !TERMINAL.has(row.state));
      for (const row of removed) actions.delete(row.id);
      publish();
    }
  };
}

let storage;
try { storage = globalThis.localStorage; } catch {}
export const taskCenter = createTaskCenter({ storage });
globalThis.window?.addEventListener?.('pagehide', () => taskCenter.flush());
globalThis.document?.addEventListener?.('visibilitychange', () => { if (document.hidden) taskCenter.flush(); });
