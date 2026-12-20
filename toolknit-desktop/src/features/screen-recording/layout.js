const layoutKey = 'toolknit.screenRecording.layout.v1';

// The compact preset is temporary. Its switches never replace the saved layout.
const parts = [
  ['source', 'source', true],
  ['audio', 'layoutAudio', true],
  ['quality', 'layoutQuality', true],
  ['cursor', 'layoutCursor', true],
  ['camera', 'cameraPip', false],
  ['mainWindow', 'layoutMainWindow', true],
  ['toolbar', 'layoutToolbar', true],
  ['countdown', 'countdown', true],
  ['format', 'layoutFormat', false],
  ['estimate', 'layoutEstimate', false],
  ['limits', 'layoutLimits', false],
  ['recovery', 'layoutRecovery', true],
  ['markers', 'timelineMarkers', false],
  ['profiles', 'profiles', false],
  ['history', 'history', true],
  ['hints', 'layoutHints', false]
];
const basics = new Set(['source', 'audio', 'quality']);
const defaults = () => Object.fromEntries(parts.map(([id, , visible]) => [id, visible]));

export function layoutMarkup(text) {
  const rows = parts.map(([id, key]) => `
    <label class="rec-switch-field">
      <span ${text(key)}></span>
      <span class="rec-toggle"><input type="checkbox" role="switch" data-layout-part="${id}"><span aria-hidden="true"></span></span>
    </label>`).join('');
  return `
    <div class="rec-layout-tools">
      <button type="button" data-rec-compact aria-pressed="false">
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <rect x="2" y="3" width="16" height="14" rx="2"/><path d="M6 7h8M6 11h5"/>
        </svg><span ${text('layoutCompact')}></span>
      </button>
      <div class="rec-layout-picker">
        <button type="button" data-rec-components aria-controls="recLayoutPanel" aria-expanded="false">
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="M2 5h3m4 0h9M2 15h9m4 0h3"/><circle cx="7" cy="5" r="2.2"/><circle cx="13" cy="15" r="2.2"/>
          </svg><span id="recLayoutLabel" ${text('layoutComponents')}></span>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m2 4 4 4 4-4"/></svg>
        </button>
        <section id="recLayoutPanel" data-rec-layout-panel aria-labelledby="recLayoutLabel" hidden>
          <p class="screen-recording-meta" ${text('layoutNote')}></p>
          <button type="button" data-rec-layout-exit ${text('layoutExit')} hidden></button>
          <div class="rec-layout-rows">${rows}</div>
          <div class="rec-layout-footer">
            <button type="button" data-rec-layout-all ${text('layoutAll')}></button>
            <button type="button" data-rec-layout-reset ${text('layoutReset')}></button>
          </div>
        </section>
      </div>
    </div>`;
}

export function initRecordingLayout({ overlay, scope, find, onChange }) {
  const trigger = find('components'), panel = find('layout-panel'), compactButton = find('compact');
  const picker = trigger.parentElement;
  const view = overlay.ownerDocument.defaultView;
  const workbench = overlay.querySelector('.screen-recording-workbench');
  const switches = [...panel.querySelectorAll('[data-layout-part]')];
  const elements = [...overlay.querySelectorAll('[data-rec-part]')];
  const options = find('options');
  const audio = find('audio'), audioSlot = find('audio-slot');
  const wide = view.matchMedia('(min-width: 661px)');
  const layout = defaults();
  let compact = false;
  const visible = key => compact ? basics.has(key) : layout[key];
  try {
    const saved = JSON.parse(view.localStorage.getItem(layoutKey));
    compact = saved?.compact === true;
    for (const key of Object.keys(layout)) {
      if (typeof saved?.parts?.[key] === 'boolean') layout[key] = saved.parts[key];
    }
  } catch { /* Preferences are optional. */ }

  function reflowAudio() {
    // Reuse the same fieldset so changing layouts keeps devices, meters and handlers.
    const inSidebar = wide.matches && visible('audio') && !visible('profiles')
      && !options.hasAttribute('data-layout-hidden');
    if (inSidebar === audioSlot.contains(audio)) return;
    if (inSidebar) audioSlot.append(audio);
    else options.before(audio);
  }
  scope.event(wide, 'change', reflowAudio);

  function apply() {
    compactButton.setAttribute('aria-pressed', String(compact));
    find('layout-exit').hidden = !compact;
    for (const input of switches) {
      input.checked = visible(input.dataset.layoutPart);
      input.disabled = compact;
    }
    // Leave the feature's own conditional visibility and input values intact.
    for (const el of elements) {
      el.toggleAttribute('data-layout-hidden', !el.dataset.recPart.split(' ').every(visible));
    }
    options.toggleAttribute('data-layout-hidden', !options.querySelector(':scope > :not(legend, [data-layout-hidden])'));
    reflowAudio();
  }

  function commit() {
    apply();
    try {
      view.localStorage.setItem(layoutKey, JSON.stringify({ compact, parts: layout }));
    } catch { /* Keep the current layout in memory when storage is unavailable. */ }
    onChange();
  }

  function close(restoreFocus = false) {
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  function reveal(key) {
    if (visible(key)) return;
    compact = false;
    layout[key] = true;
    commit();
  }

  function fitPanel() {
    if (panel.hidden) return;
    const bottom = Math.min(view.innerHeight, workbench.getBoundingClientRect().bottom);
    const available = bottom - panel.getBoundingClientRect().top - 12;
    panel.style.maxHeight = Math.max(180, Math.floor(available)) + 'px';
  }
  scope.event(view, 'resize', fitPanel);
  scope.event(trigger, 'click', () => {
    if (!panel.hidden) return close();
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    fitPanel();
    panel.querySelector('.rec-layout-rows').scrollTop = 0;
    (compact ? find('layout-exit') : switches[0]).focus({ preventScroll: true });
  });
  scope.event(overlay.ownerDocument, 'pointerdown', event => {
    if (!panel.hidden && !picker.contains(event.target)) close();
  }, true);
  scope.event(overlay, 'focusin', event => {
    if (!panel.hidden && !picker.contains(event.target)) close();
  });
  scope.event(overlay, 'keydown', event => {
    if (panel.hidden || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  });
  scope.event(compactButton, 'click', () => {
    close();
    compact = !compact;
    commit();
  });
  scope.event(find('layout-exit'), 'click', () => {
    compact = false;
    commit();
    switches[0].focus();
  });
  scope.event(panel, 'change', event => {
    const key = event.target.dataset.layoutPart;
    if (!compact && Object.hasOwn(layout, key)) {
      layout[key] = event.target.checked;
      commit();
    }
  });
  for (const action of ['all', 'reset']) {
    scope.event(find('layout-' + action), 'click', () => {
      compact = false;
      for (const [key, , initial] of parts) layout[key] = action === 'all' || initial;
      commit();
      close(true);
    });
  }
  apply();
  return { close, visible, reveal };
}
