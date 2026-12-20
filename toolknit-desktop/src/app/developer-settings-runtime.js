import { loadTauriDialog } from '../platform/tauri-runtime.js';
import { diagnosticRecommendations, diagnosticIdentity, validIncidentId, wordDiagnosticIds } from '../platform/diagnostic-guidance.js';
import { showCaptureReport, showIncidentReport, validCaptureOperation } from '../platform/capture-diagnostics.js';

export function createDeveloperSettingsRuntime({ root, isTauri, tauriCorePromise, translate, onLanguageChange, notify }) {
  const get = id => root.getElementById(id);
  const toggle = get('developerF12');
  if (!toggle) return;

  const hint = get('developerF12Hint');
  const run = get('runDesktopDiagnostics');
  const select = get('selectDesktopDiagnosticFolder');
  const logs = get('openDesktopLogs');
  const copy = get('copyDesktopDiagnostics');
  const status = get('desktopDiagnosticStatus');
  const results = get('desktopDiagnosticResults');
  const filters = get('desktopDiagnosticFilters');
  const lookup = get('desktopDiagnosticLookup');
  const lookupStatus = get('desktopDiagnosticLookupStatus');
  const historyId = get('desktopDiagnosticId');
  const historyTime = get('desktopDiagnosticTime');
  const resetHistory = get('resetDesktopDiagnosticFilters');
  const historyCount = get('desktopDiagnosticCount');
  const tr = (key, args) => translate(`settings.developer.${key}`, args);
  const invoke = async (command, args) => (await tauriCorePromise).invoke(command, args);
  let report = null;
  let running = false;
  let statusKey = '';

  function renderStatus(key = statusKey) {
    statusKey = key;
    status.hidden = !key;
    status.textContent = key ? tr(key) : '';
  }

  function renderF12({ supported, enabled }) {
    toggle.setAttribute('aria-pressed', String(enabled));
    toggle.disabled = !supported;
    hint.setAttribute('data-i18n', supported ? 'settings.developer.f12Hint' : 'settings.developer.f12Unavailable');
    hint.textContent = tr(supported ? 'f12Hint' : 'f12Unavailable');
  }

  function diagnosticLines() {
    const checks = report.checks.map(check => {
      const [stage, cause] = check.code.split(':');
      const finding = cause
        ? tr('details.ioFailure', { stage: tr(`stages.${stage}`), cause: tr(`causes.${cause}`) })
        : tr(`details.${stage}`);
      const details = [finding];
      if (!['ok', 'not-run'].includes(check.code)) details.push(`[${check.code}]`);
      if (Number.isInteger(check.osCode)) details.push(tr('osCode', { code: check.osCode }));
      if (Number.isFinite(check.freeBytes)) {
        const mib = Math.floor(check.freeBytes / (1024 * 1024)).toLocaleString(root.documentElement.lang);
        details.push(tr('free', { mib }));
      }
      if (check.id === 'office' && report.officeVersion) details.push(report.officeVersion);
      return `${tr(`checks.${check.id}`)} · ${details.join(' · ')}`;
    });
    const allFailures = report.recentFailures || [];
    const allNative = report.nativeFailures || [];
    const query = historyId.value.trim().toLowerCase();
    const days = Number(historyTime.value);
    const now = Date.now();
    const cutoff = now - days * 86400000;
    const matches = (failure, at) => {
      if (query && ![diagnosticIdentity(failure), failure.operationId, failure.incidentId, ...failure.codes, ...wordDiagnosticIds(failure.codes)]
        .some(value => value?.toLowerCase().startsWith(query))) return false;
      return !days || (Number.isFinite(at) && at >= cutoff && at <= now);
    };
    const frontendMatches = allFailures.filter(failure => matches(failure, failure.atMs));
    const nativeMatches = allNative.filter(failure => matches(failure, Date.parse(failure.timestamp)));
    const failures = frontendMatches.map(failure => {
      const date = new Date(failure.atMs);
      const timestamp = !Number.isFinite(failure.atMs) || Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(root.documentElement.lang);
      return tr('incident', { id: failure.incidentId, type: diagnosticIdentity(failure), time: timestamp,
        operation: [failure.window, failure.operation, failure.action].filter(Boolean).join('/'),
        codes: failure.codes.join(', '), duration: failure.durationMs ?? '—',
        advice: diagnosticRecommendations(failure).map(key => tr(`advice.${key}`)).join(' ') });
    });
    const native = nativeMatches.map(failure => [tr('nativeIncident', {
      type: diagnosticIdentity(failure), time: failure.timestamp || '—',
      id: failure.incidentId || '—',
      stage: failure.stage || '—', codes: failure.codes.join(', '),
      file: failure.file, line: failure.line,
      advice: diagnosticRecommendations(failure).map(key => tr(`advice.${key}`)).join(' '),
    }), failure.operationId].filter(Boolean).join(' · '));
    const counts = new Map();
    for (const failure of [...frontendMatches, ...nativeMatches]) {
      const id = diagnosticIdentity(failure);
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    const recurrent = [...counts].filter(([, count]) => count > 1)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    historyCount.textContent = tr('filterCount', {
      matched: failures.length + native.length, total: allFailures.length + allNative.length,
    }) + (recurrent.length ? ' · ' + tr('filterRecurring', {
      counts: recurrent.map(([id, count]) => id + ' × ' + count).join(', '),
    }) : '');
    resetHistory.disabled = !query && !days;
    return [...checks, ...failures, ...native, ...(report.failureLogState === 'unavailable'
      ? [tr('incidentLogUnavailable')] : failures.length || native.length ? []
        : [tr(query || days ? 'filterEmpty' : 'noIncidents')])];
  }

  function renderReport() {
    results.hidden = !report;
    filters.hidden = !report;
    copy.hidden = !report;
    results.replaceChildren(...(report ? diagnosticLines().map(line => {
      const item = root.createElement('li');
      item.textContent = line;
      return item;
    }) : []));
  }

  function clearLookupError() {
    historyId.removeAttribute('aria-invalid');
    lookupStatus.textContent = '';
  }

  historyId.addEventListener('input', () => {
    clearLookupError();
    renderReport();
  });
  historyTime.addEventListener('change', renderReport);
  resetHistory.addEventListener('click', () => {
    historyId.value = '';
    historyTime.value = '0';
    clearLookupError();
    renderReport();
    historyId.focus();
  });

  onLanguageChange(() => {
    renderStatus();
    renderReport();
    if (historyId.hasAttribute('aria-invalid')) lookupStatus.textContent = tr('lookupInvalid');
  });
  if (!isTauri) {
    renderF12({ supported: false, enabled: false });
    renderStatus('desktopOnly');
    return;
  }

  run.disabled = false;
  select.disabled = false;
  logs.disabled = false;
  lookup.hidden = false;
  lookup.addEventListener('submit', event => {
    event.preventDefault();
    const id = historyId.value.trim().toLowerCase();
    const openReport = validCaptureOperation(id) ? showCaptureReport : validIncidentId(id) ? showIncidentReport : null;
    if (!openReport) {
      historyId.setAttribute('aria-invalid', 'true');
      lookupStatus.textContent = tr('lookupInvalid');
      historyId.focus();
      return;
    }
    clearLookupError();
    void openReport(id);
  });
  void invoke('get_f12_devtools').then(renderF12, () => renderStatus('f12Failed'));
  toggle.addEventListener('click', async () => {
    if (toggle.disabled) return;
    toggle.disabled = true;
    try {
      const enabled = toggle.getAttribute('aria-pressed') !== 'true';
      renderF12(await invoke('set_f12_devtools', { enabled }));
    } catch {
      toggle.disabled = false;
      notify(tr('f12Failed'));
    }
  });
  async function runDiagnostics(pickFolder) {
    if (running) return;
    running = true;
    run.disabled = true;
    select.disabled = true;
    try {
      const selectedDirectory = pickFolder
        ? await (await loadTauriDialog()).open({ directory: true, multiple: false, title: tr('selectFolder') })
        : null;
      if (pickFolder && !selectedDirectory) return;
      report = null;
      renderReport();
      renderStatus('running');
      report = await invoke('run_desktop_diagnostics', { selectedDirectory });
      renderReport();
      renderStatus('complete');
    } catch {
      renderStatus('failed');
    } finally {
      run.disabled = false;
      select.disabled = false;
      running = false;
    }
  }
  run.addEventListener('click', () => runDiagnostics(false));
  select.addEventListener('click', () => runDiagnostics(true));
  logs.addEventListener('click', () => invoke('open_diagnostics_logs').catch(() => notify(tr('logsFailed'))));
  copy.addEventListener('click', async () => {
    if (!report) return;
    try {
      const heading = `ToolKnit ${report.version} · ${report.platform} ${report.architecture}`;
      await navigator.clipboard.writeText([heading, ...diagnosticLines()].join('\n'));
      notify(tr('copied'));
    } catch {
      notify(tr('copyFailed'));
    }
  });
}
