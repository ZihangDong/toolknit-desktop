let currentReport = null;

/** Report only application-owned context. Never serialize the exception or event. */
export function reportFrontendFailure(kind, context = {}) {
  try {
    const report = globalThis.window?.__toolknitFrontendDiagnostics?.report || currentReport;
    return Boolean(report?.(kind, context));
  } catch { /* diagnostics cannot break recovery */ }
  return false;
}

/**
 * Self-contained so Vite can inline this installer as a classic head script.
 * It must execute even when the application's module graph cannot load.
 */
export function createFrontendDiagnostics({
  view = globalThis.window,
  invoke,
  logger = globalThis.console,
  isDesktop = () => Boolean(view?.__TAURI_INTERNALS__),
  now = Date.now,
  createId = () => `tk-${globalThis.crypto.randomUUID()}`
} = {}) {
  if (!view?.addEventListener || !view?.removeEventListener || typeof invoke !== 'function') {
    return Object.freeze({ report() {}, dispose() {} });
  }
  if (view.__toolknitFrontendDiagnostics) return view.__toolknitFrontendDiagnostics;
  const codes = Object.freeze({
    runtime: 'TK-FRONTEND-001', promise: 'TK-FRONTEND-002', module: 'TK-FRONTEND-003',
    initialize: 'TK-FRONTEND-004', open: 'TK-FRONTEND-005', close: 'TK-FRONTEND-006',
    startup: 'TK-FRONTEND-007', timeout: 'TK-FRONTEND-008', operation: 'TK-FRONTEND-009'
  });
  const errorTypes = Object.freeze({ Error: 'error', TypeError: 'type-error', RangeError: 'range-error',
    ReferenceError: 'reference-error', SyntaxError: 'syntax-error', URIError: 'uri-error',
    EvalError: 'eval-error', AggregateError: 'aggregate-error' });
  const errorType = error => typeof error?.name === 'string'
    && Object.prototype.hasOwnProperty.call(errorTypes, error.name) ? errorTypes[error.name] : null;
  const position = (value, limit) => Number.isInteger(value) && value > 0 && value <= limit ? value : null;
  let disposed = false;
  const recent = new Map();
  const safeToken = (value, limit = 64) => typeof value === 'string'
    && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value.slice(0, limit) : 'unknown';
  const safeCode = value => typeof value === 'string' && value.length <= 100 && (
    /^TK-[A-Z]+-\d{3}$/.test(value)
    || /^[a-z][a-z0-9-]{1,32}:[a-z][a-z0-9_-]{1,55}(?::[a-z0-9_-]{1,32}){0,3}$/.test(value)
    || /^[A-Z][A-Z0-9_]{1,39}$/.test(value)
  ) ? value : null;

  function report(kind, context = {}) {
    try {
      if (disposed || typeof codes[kind] !== 'string') return false;
      const { stage = kind, tool = null, code } = context;
      // The native recorder accepts at most 100 ASCII characters per field.
      const action = tool ? `${safeToken(stage, 32)}:${safeToken(tool)}` : safeToken(stage);
      const time = now();
      const detailCode = safeCode(code);
      const key = `${codes[kind]}:${action}:${detailCode || ''}`;
      if (recent.has(key) && time - recent.get(key) < 5000) return true;
      const desktop = isDesktop();
      const failureCodes = detailCode && detailCode !== codes[kind] ? [detailCode, codes[kind]] : [codes[kind]];
      const payload = desktop ? { operation: 'frontend', action, outcome: 'rejected', codes: failureCodes,
        incidentId: createId(), durationMs: 0 } : null;
      recent.set(key, time);
      if (recent.size > 100) recent.delete(recent.keys().next().value);
      if (!desktop) {
        const write = kind === 'operation' ? logger?.warn : logger?.error;
        write?.call(logger, `error_id=${codes[kind]} operation=frontend stage=${safeToken(stage, 32)}${tool ? ` tool=${safeToken(tool)}` : ''} action=${action}${detailCode ? ` code=${detailCode}` : ''}`);
        return true;
      }
      // Both synchronous bridge failures and rejected writes are consumed here.
      void Promise.resolve().then(() => invoke('record_tool_failure', payload)).catch(() => {});
      return true;
    } catch { /* a failed diagnostic must never become another global error */ }
    return false;
  }

  function onError(event) {
    try {
      const tag = event.target?.tagName;
      if (tag === 'SCRIPT' || tag === 'LINK') report('module', { stage: tag === 'SCRIPT' ? 'script-resource' : 'style-resource' });
      else if (!tag || event.target === view) {
        const type = errorType(event.error);
        const line = position(event.lineno, 10000000);
        const column = position(event.colno, 1000000);
        const code = type ? `js-runtime:${type}${line ? `:line_${line}` : ''}${column ? `:column_${column}` : ''}` : undefined;
        report('runtime', { code });
      }
    } catch { report('runtime'); }
  }

  function onRejection(event) {
    try {
      const reason = event.reason;
      if (reason?.name === 'AbortError' || reason?.code === 'CANCELLED') return;
      const type = errorType(reason);
      report('promise', { code: type ? `js-promise:${type}` : undefined });
    } catch { report('promise'); }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    view.removeEventListener('error', onError, true);
    view.removeEventListener('unhandledrejection', onRejection);
    view.removeEventListener('pagehide', dispose);
    recent.clear();
    if (view.__toolknitFrontendDiagnostics === installation) delete view.__toolknitFrontendDiagnostics;
  }

  const installation = Object.freeze({ report, dispose });
  Object.defineProperty(view, '__toolknitFrontendDiagnostics', { value: installation, configurable: true });
  view.addEventListener('error', onError, true);
  view.addEventListener('unhandledrejection', onRejection);
  view.addEventListener('pagehide', dispose, { once: true });
  return installation;
}

/** Direct injection keeps Node tests and non-HTML hosts independent of Tauri. */
export function installFrontendDiagnostics(options = {}) {
  const installation = createFrontendDiagnostics(options);
  currentReport = installation.report;
  return installation.dispose;
}
