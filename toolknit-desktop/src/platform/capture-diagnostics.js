import { t } from '../i18n.js';
import { diagnosticRecommendations, diagnosticIdentity, validIncidentId, wordDiagnosticIds } from './diagnostic-guidance.js';
import { loadTauriDialog, tauriCorePromise } from './tauri-runtime.js';
import { writeUniqueBinaryFile } from './binary-output.js';
import './capture-diagnostics.css';

const labels = key => t(`captureDiagnostics.${key}`);
export const validCaptureOperation = id => typeof id === 'string' && /^op-[a-f0-9]{32}$/.test(id);
export const newCaptureOperation = () => `op-${globalThis.crypto.randomUUID().replaceAll('-', '')}`;

function node(tag, value) {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
}

function button(label, action) {
  const element = node('button', label);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

export function renderCaptureChecks(list, checks, errorLabel) {
  list.replaceChildren(...checks.map(check => {
    const stage = labels(`stages.${check.key}`);
    const state = check.error ? errorLabel(check.error) : labels('outcomes.ok');
    const row = node('li', `${stage} · ${state}`);
    if (check.error) row.dataset.failed = 'true';
    return row;
  }));
  list.hidden = checks.length === 0;
}

let currentReport;

export function showCaptureReport(operationId) {
  if (!validCaptureOperation(operationId)) return;
  return showReport(operationId, {
    load: invoke => invoke('capture_operation_report', { operationId }),
    entries: report => report.entries,
  });
}

export function showIncidentReport(incidentId) {
  if (!validIncidentId(incidentId)) return;
  return showReport(incidentId, {
    incident: true,
    load: invoke => invoke('desktop_incident_report', { incidentId }),
    entries: report => {
      const { record, nativeEntries } = report;
      if (!record) return nativeEntries;
      const timestamp = new Date(record.atMs);
      return [{
        ...record,
        errorId: diagnosticIdentity(record),
        timestamp: Number.isNaN(timestamp.getTime()) ? null : timestamp.toISOString(),
        stage: [record.window, record.operation, record.action].filter(Boolean).join('/'),
      }, ...nativeEntries];
    },
  });
}

async function showReport(reportId, { load, entries, incident = false }) {
  // close() clears the open flag immediately, but its close event is queued.
  // Only a direct transition from an open report inherits its original focus.
  const previous = currentReport;
  const opener = previous?.dialog.open ? previous.opener : document.activeElement;
  if (previous) {
    previous.dialog.close();
    previous.dialog.remove();
  }
  const dialog = document.createElement('dialog');
  currentReport = { dialog, opener };
  dialog.className = 'capture-report';
  dialog.setAttribute('aria-labelledby', 'captureReportTitle');
  const title = node('h2', labels(incident ? 'incidentTitle' : 'title'));
  title.id = 'captureReportTitle';
  const info = node('p', labels(incident ? 'incidentScope' : 'scope'));
  const id = node('code', reportId);
  const state = node('p', labels('loading'));
  state.setAttribute('role', 'status');
  const rows = document.createElement('ol');
  const actions = document.createElement('div');
  actions.className = 'capture-diagnostic-actions';
  const close = button(labels('close'), () => dialog.close());
  close.autofocus = true;
  actions.append(close);
  dialog.append(title, info, id, state, rows, actions);
  dialog.addEventListener('close', () => {
    if (currentReport?.dialog === dialog) {
      currentReport = null;
      if (opener?.isConnected) opener.focus();
    }
    dialog.remove();
  }, { once: true });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dialog.close();
    }
  });
  document.body.append(dialog);
  dialog.showModal();

  try {
    const { invoke } = await tauriCorePromise;
    const report = await load(invoke);
    if (!dialog.open) return;
    const records = entries(report);
    state.textContent = records.length
      ? `${report.appVersion} · ${report.platform} · ${report.architecture}`
      : labels(incident ? (report.partial ? 'incidentPartialEmpty' : 'incidentEmpty') : 'empty');
    if (report.partial && records.length) state.after(node('p', labels('incidentPartial')));
    if (report.truncated) state.after(node('p', labels('truncated')));
    const recommendations = [...new Set(records.filter(row => row.errorId).flatMap(diagnosticRecommendations))];
    const advice = recommendations.map(key => t(`settings.developer.advice.${key}`));
    rows.replaceChildren(...records.map(row => {
      const key = `captureDiagnostics.stages.${row.stage}`;
      const stage = t(key);
      const outcome = row.outcome ? labels(`outcomes.${row.outcome}`) : null;
      const rowTitle = [row.timestamp, stage === key ? row.stage : stage, outcome, row.errorId].filter(Boolean);
      const li = node('li', rowTitle.join(' · '));
      if (row.outcome === 'warning') li.dataset.warning = 'true';
      else if (row.errorId) li.dataset.failed = 'true';
      const details = [...new Set([...row.codes, ...wordDiagnosticIds(row.codes)])];
      if (Number.isInteger(row.durationMs)) details.push(`${row.durationMs} ms`);
      if (row.file && Number.isInteger(row.line)) details.push(`${row.file}:${row.line}`);
      if (details.length) li.append(node('small', details.join(' · ')));
      return li;
    }));
    if (advice.length) {
      const hints = document.createElement('ul');
      hints.append(...advice.map(value => node('li', value)));
      rows.after(node('h3', labels('advice')), hints);
    }
    if (incident) {
      const operationId = records.find(row => validCaptureOperation(row.operationId))?.operationId;
      if (operationId) actions.prepend(button(labels('openTimeline'), () => void showCaptureReport(operationId)));
    }
    const payload = JSON.stringify({ ...report, advice }, null, 2);
    const copy = button(labels('copy'), async () => {
      try {
        await navigator.clipboard.writeText(payload);
        state.textContent = labels('copied');
      } catch { state.textContent = labels('copyFailed'); }
    });
    const save = button(labels('export'), async () => {
      save.disabled = true;
      try {
        const { open } = await loadTauriDialog();
        const directory = await open({ directory: true, multiple: false });
        if (!directory || !dialog.open) return;
        await writeUniqueBinaryFile(invoke, {
          directory,
          fileName: `ToolKnit-${reportId}.json`,
          bytes: new TextEncoder().encode(payload)
        });
        state.textContent = labels('exported');
      } catch { state.textContent = labels('exportFailed'); }
      finally { save.disabled = false; }
    });
    actions.prepend(copy, save);
  } catch {
    state.textContent = labels(incident ? 'incidentUnavailable' : 'unavailable');
  }
}
