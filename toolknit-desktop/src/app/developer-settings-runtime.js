import { loadTauriDialog } from '../platform/tauri-runtime.js';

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
    return report.checks.map(check => {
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
  }

  function renderReport() {
    results.hidden = !report;
    copy.hidden = !report;
    results.replaceChildren(...(report ? diagnosticLines().map(line => {
      const item = root.createElement('li');
      item.textContent = line;
      return item;
    }) : []));
  }

  onLanguageChange(() => { renderStatus(); renderReport(); });
  if (!isTauri) {
    renderF12({ supported: false, enabled: false });
    renderStatus('desktopOnly');
    return;
  }

  run.disabled = false;
  select.disabled = false;
  logs.disabled = false;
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
