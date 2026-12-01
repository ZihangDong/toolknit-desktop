import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { applyTranslations, onLangChange, t } from '../../i18n.js';
import { tauriCorePromise } from '../../platform/tauri-runtime.js';
import { moveFocusOutOfHiddenRegion } from '../../shared/tool-page-shell.js';
import { initExtraSettings } from './extra-settings.js';
import { initTaskbarAppearance } from './taskbar.js';
import './system-settings.css';

const settingWidgets = {
  volume: 'Sound', mute: 'Sound', channel: 'Sound',
  mouseSpeed: 'Pointer', doubleClick: 'Pointer', wheel: 'Pointer',
  powerPlan: 'Energy', timeout: 'Energy',
  startAwake: 'Awake', stopAwake: 'Awake',
  previewDisplay: 'Display', finishDisplay: 'Display',
  transparency: 'Appearance'
};

export function initSystemSettings({ overlay, isTauri, refreshIcons }) {
  const scope = createLifecycleScope();
  const find = name => overlay.querySelector(`#systemSettings${name}`);
  const volume = find('Volume');
  const mute = find('Mute');
  const mouse = find('MouseSpeed');
  const plan = find('PowerPlan');
  const transparency = find('Transparency');
  const status = find('Status');
  const error = find('Error');
  const retry = find('Retry');
  const audioUnavailable = find('AudioUnavailable');
  const widgetErrors = [...overlay.querySelectorAll('[data-settings-error]')];
  const owner = overlay.ownerDocument;
  const tr = (key, vars) => t(`home.systemSettings.${key}`, vars);
  const queue = new Map();
  let current = null;
  let requestInFlight = '';
  let failure = null;
  let opened = false;
  let renderedPlans = '';
  const invoke = async (command, args) => (await tauriCorePromise).invoke(command, args);
  const extra = initExtraSettings({
    find, scope, owner, tr, submit, invoke,
    isPending: key => requestInFlight === key || queue.has(key),
    requestRead: refresh
  });
  const taskbar = initTaskbarAppearance({ find, scope, tr, invoke });

  function renderRange(input, value, name, action, suffix) {
    input.disabled = value == null;
    if (value != null && requestInFlight !== action && !queue.has(action)) input.value = value;
    find(`${name}Value`).textContent = value == null ? '—' : `${input.value}${suffix}`;
  }

  function renderToggle(button, value, action) {
    button.disabled = value == null;
    button.setAttribute('aria-disabled', String(requestInFlight === action || queue.has(action)));
    button.setAttribute('aria-checked', String(value === true));
    button.classList.toggle('active', value === true);
  }

  function renderPlans() {
    const plans = current?.power?.plans ?? [];
    const serialized = JSON.stringify(plans);
    if (serialized !== renderedPlans) {
      const options = plans.map(({ id, name }) => {
        const option = owner.createElement('option');
        option.value = id;
        option.textContent = name;
        return option;
      });
      plan.replaceChildren(...options);
      renderedPlans = serialized;
    }
    plan.disabled = !plans.length;
    if (requestInFlight !== 'powerPlan' && !queue.has('powerPlan')) plan.value = current?.power?.active ?? '';
  }

  function render() {
    const unsupported = !isTauri || current?.supported === false;
    const pendingRead = current === null && !failure;
    status.hidden = !unsupported && !pendingRead;
    status.textContent = status.hidden ? '' : tr(unsupported ? 'status.unsupported' : 'status.loading');
    error.hidden = !failure || Boolean(failure.widget);
    error.textContent = error.hidden ? '' : tr(`error.${failure.message}`);
    retry.hidden = error.hidden;
    for (const notice of widgetErrors) {
      notice.hidden = failure?.widget !== notice.dataset.settingsError;
      notice.textContent = notice.hidden ? '' : tr(`error.${failure.message}`);
    }
    retry.disabled = Boolean(requestInFlight);
    renderRange(volume, current?.volume, 'Volume', 'volume', '%');
    renderRange(mouse, current?.mouseSpeed, 'MouseSpeed', 'mouseSpeed', '');
    renderToggle(mute, current?.muted, 'mute');
    renderToggle(transparency, current?.transparency, 'transparency');
    renderPlans();
    audioUnavailable.hidden = !current?.supported || current.volume != null;
    extra.render(current);
    taskbar.render();
  }

  async function flush() {
    if (requestInFlight || !isTauri) return;
    while (queue.size) {
      const [key, request] = queue.entries().next().value;
      queue.delete(key);
      requestInFlight = key;
      failure = null;
      if (opened) render();
      try {
        current = await invoke('system_settings', { request });
        if (!opened && current?.displayPreview) {
          queue.set('finishDisplay', { action: 'finishDisplay', id: current.displayPreview.id, keep: false });
        }
      } catch {
        failure = { message: request.action === 'read' ? 'read' : 'write', widget: settingWidgets[request.action] };
        if (request.action !== 'read') {
          try { current = await invoke('system_settings', { request: { action: 'read' } }); } catch { /* Keep the last verified state. */ }
        }
      } finally {
        requestInFlight = '';
      }
    }
    if (opened) render();
  }

  function submit(action, value, details = {}, key = action) {
    queue.set(key, { action, value, ...details });
    void flush();
  }

  function refresh() {
    if (opened && !requestInFlight && !queue.size) submit('read');
  }

  for (const [input, name, action, suffix] of [
    [volume, 'Volume', 'volume', '%'],
    [mouse, 'MouseSpeed', 'mouseSpeed', '']
  ]) {
    scope.event(input, 'input', () => { find(`${name}Value`).textContent = `${input.value}${suffix}`; });
    scope.event(input, 'change', () => submit(action, input.valueAsNumber));
  }
  scope.event(mute, 'click', () => {
    if (mute.getAttribute('aria-disabled') !== 'true') submit('mute', !current.muted);
  });
  scope.event(transparency, 'click', () => {
    if (transparency.getAttribute('aria-disabled') !== 'true') submit('transparency', !current.transparency);
  });
  scope.event(plan, 'change', () => submit('powerPlan', plan.value));
  scope.event(retry, 'click', refresh);
  scope.event(owner.defaultView, 'focus', () => {
    refresh();
    if (isTauri) extra.refreshBrightness();
    if (isTauri) taskbar.refresh();
  });
  scope.use(onLangChange(() => { if (opened) render(); }));

  function open() {
    opened = true;
    overlay.inert = false;
    overlay.setAttribute('aria-hidden', 'false');
    overlay.classList.add('visible');
    applyTranslations();
    refreshIcons?.();
    extra.open();
    taskbar.open(isTauri);
    render();
    refresh();
    if (isTauri) extra.refreshBrightness();
    overlay.querySelector('[data-tool-close]')?.focus({ preventScroll: true });
  }

  function close() {
    opened = false;
    extra.close();
    taskbar.close();
    moveFocusOutOfHiddenRegion(overlay);
    overlay.inert = true;
    overlay.setAttribute('aria-hidden', 'true');
    overlay.classList.remove('visible');
  }

  return { open, close, dispose() { close(); scope.dispose(); } };
}
