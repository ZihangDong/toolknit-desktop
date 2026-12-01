export function initTaskbarAppearance({ find, scope, tr, invoke }) {
  const opacity = find('TaskbarOpacity');
  const color = find('TaskbarColor');
  const toggle = find('TaskbarCustom');
  const restore = find('TaskbarRestore');
  const status = find('TaskbarState');
  const error = find('TaskbarError');
  let open = false;
  let supported = null;
  let enabled = false;
  let pending = false;
  let failure = '';
  let draft = { opacity: 50, color: '#202020' };

  function render() {
    const updating = pending && supported === true;
    const available = supported === true;
    toggle.disabled = !available || pending;
    toggle.setAttribute('aria-checked', String(enabled));
    toggle.classList.toggle('active', enabled);
    opacity.disabled = !available || pending;
    color.disabled = !available || pending;
    restore.disabled = !enabled || pending;
    opacity.value = draft.opacity;
    color.value = draft.color;
    find('TaskbarOpacityValue').textContent = draft.opacity + '%';
    status.textContent = tr(updating ? 'taskbarApplying' : available
      ? (enabled ? 'taskbarOn' : 'taskbarOff')
      : supported === false ? 'taskbarUnsupported' : 'status.loading');
    status.hidden = supported == null && Boolean(failure);
    error.hidden = !failure;
    error.textContent = failure ? tr(failure === 'conflict' ? 'taskbarConflict' : 'taskbarError') : '';
    find('TaskbarControls').hidden = supported === false;
  }

  async function request(action) {
    if (!open || pending) return;
    pending = true;
    failure = '';
    render();
    const args = action === 'apply' ? { action, style: draft } : { action };
    try {
      const state = await invoke('advanced_taskbar', { request: args });
      supported = state.supported;
      enabled = Boolean(state.style);
      if (state.style) draft = state.style;
    } catch (reason) {
      failure = reason === 'conflict' ? reason : 'write';
    } finally {
      pending = false;
      if (open) render();
    }
  }

  scope.event(toggle, 'click', () => { void request(enabled ? 'restore' : 'apply'); });
  scope.event(restore, 'click', () => { void request('restore'); });
  scope.event(opacity, 'input', () => { find('TaskbarOpacityValue').textContent = opacity.value + '%'; });
  scope.event(opacity, 'change', () => {
    draft = { ...draft, opacity: opacity.valueAsNumber };
    if (enabled) void request('apply');
  });
  scope.event(color, 'change', () => {
    draft = { ...draft, color: color.value };
    if (enabled) void request('apply');
  });

  return {
    render,
    open(isTauri) {
      open = true;
      if (isTauri) void request('read');
      else {
        supported = false;
        render();
      }
    },
    refresh() { if (open && supported !== false) void request('read'); },
    close() { open = false; }
  };
}
