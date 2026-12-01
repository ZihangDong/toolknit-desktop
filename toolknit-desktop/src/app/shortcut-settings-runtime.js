import { createLifecycleScope } from './tool-lifecycle.js';
import {
  GLOBAL_SHORTCUTS, FOCUS_SHORTCUTS, normalizeShortcut, shortcutFromEvent, canRegisterGlobally, conflictsWithInputMethod,
  readFocusShortcuts, setFocusShortcut, keysForShortcut, findFocusConflict
} from './shortcuts.js';

export function createShortcutSettingsRuntime({ root = document, isTauri, tauriCorePromise,
  translate, onLanguageChange, showToast = () => {} }) {
  const panel = root.getElementById('settingsShortcutPanel');
  if (!panel) return { refresh() {} };
  const scope = createLifecycleScope();
  const windowRef = root.defaultView;
  const tr = (key, params) => translate(`settings.shortcuts.${key}`, params);
  const invoke = async (command, args) => (await tauriCorePromise).invoke(command, args);
  const rows = new Map();
  const globalState = new Map();
  const systemConflicts = new Set();
  const master = panel.querySelector('[data-shortcut-master]');
  const recheck = panel.querySelector('[data-shortcut-recheck]');
  const desktopNote = panel.querySelector('[data-shortcut-desktop-note]');
  const status = panel.querySelector('[data-shortcut-message]');
  const overlay = panel.closest('#settingsOverlay');
  let enabled = false, busy = false, recording = null;

  function button(key, action) {
    const element = root.createElement('button');
    element.type = 'button';
    element.className = 'settings-v2-btn';
    element.addEventListener('click', action);
    element.dataset.shortcutCopy = key;
    return element;
  }

  function makeRow(id, group) {
    const row = root.createElement('div');
    row.className = 'settings-shortcut-row';
    row.dataset.shortcutId = id;
    const heading = root.createElement('label');
    heading.htmlFor = `settings-shortcut-${id}`;
    heading.dataset.shortcutCopy = id;
    const hint = root.createElement('span');
    hint.id = `settings-shortcut-status-${id}`;
    hint.className = 'settings-shortcut-status';
    const copy = root.createElement('div');
    copy.className = 'settings-shortcut-copy';
    copy.append(heading, hint);
    const input = root.createElement('input');
    input.id = heading.htmlFor;
    input.type = 'text';
    input.maxLength = 80;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-describedby', hint.id);
    const record = button('record', () => startRecording(id));
    if (id === 'picker') record.id = 'screenPickerShortcutBtn';
    const save = button('save', () => void commit(id, 'save'));
    const reset = button('reset', () => void commit(id, 'reset'));
    const disable = button('disable', () => void commit(id, 'disable'));
    const actions = root.createElement('div');
    actions.className = 'settings-shortcut-actions';
    actions.append(input, record, save, reset, disable);
    row.append(copy, actions);
    panel.querySelector(`[data-shortcut-rows="${group}"]`).append(row);
    rows.set(id, { group, input, hint, record, actions });
    scope.event(input, 'keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        void commit(id, 'save');
      }
    });
  }
  Object.keys(GLOBAL_SHORTCUTS).forEach(id => makeRow(id, 'global'));
  Object.keys(FOCUS_SHORTCUTS).forEach(id => makeRow(id, 'focus'));

  function globalCall(id, value, write = false) {
    if (id === 'launcher') return invoke('launcher_settings', {
      request: write ? { action: 'save', shortcut: value, allowConflict: true } : { action: 'status' }
    });
    if (id === 'screenshot') return invoke('quick_screenshot', {
      request: write ? { action: 'set-shortcut', shortcut: value } : { action: 'preferences' }
    });
    return write ? invoke('set_screen_picker_shortcut', { shortcut: value, allowConflict: true })
      : invoke('get_screen_picker_shortcut');
  }

  function putGlobal(id, result) {
    globalState.set(id, { shortcut: id === 'picker' ? result.value || null : result.shortcut,
      registered: result.registered, error: result.error });
  }

  function say(key, error = false) {
    status.textContent = key ? tr(key) : '';
    status.dataset.warning = String(error);
  }

  function sameShortcut(left, right) {
    return Boolean(left) && (normalizeShortcut(left) || left) === (normalizeShortcut(right) || right);
  }

  function conflict(id, key, bindings) {
    if (!key) return '';
    const global = [...globalState].find(([other, value]) => other !== id && sameShortcut(value.shortcut, key));
    if (global && (enabled || Object.hasOwn(GLOBAL_SHORTCUTS, id))) return global[0];
    return findFocusConflict(id, normalizeShortcut(key), bindings);
  }

  function render({ values = false } = {}) {
    const bindings = readFocusShortcuts();
    master.setAttribute('aria-checked', String(enabled));
    master.classList.toggle('active', enabled);
    master.disabled = !isTauri || busy;
    recheck.disabled = !isTauri || busy;
    desktopNote.hidden = isTauri;
    for (const [id, row] of rows) {
      const global = row.group === 'global';
      const state = globalState.get(id);
      const shortcut = global ? state?.shortcut : keysForShortcut(id, bindings)[0];
      if (values) row.input.value = shortcut || '';
      row.input.placeholder = tr('disabled');
      const unavailable = !isTauri && (global || FOCUS_SHORTCUTS[id]?.desktop);
      row.input.disabled = busy || unavailable;
      const buttons = row.actions.querySelectorAll('button');
      for (const button of buttons) button.disabled = busy || (unavailable && (!global || button !== row.record));
      const other = conflict(id, shortcut, bindings);
      const inputConflict = conflictsWithInputMethod(shortcut);
      const warning = inputConflict || other || state?.error || systemConflicts.has(id);
      row.hint.dataset.warning = String(Boolean(warning));
      const alternatives = global ? [] : keysForShortcut(id, bindings).slice(1).filter(key => !key.startsWith('Super+'));
      row.hint.textContent = unavailable ? tr('unavailable')
        : inputConflict ? tr('inputMethodConflict') : other ? tr('appConflict', { action: tr(other) })
        : warning ? tr('systemConflict')
        : !shortcut ? tr(global && !state ? 'unavailable' : 'disabled')
        : global ? (state.registered ? tr('registered') : enabled ? tr('notRegistered') : tr('masterOff'))
        : alternatives.length ? tr('alsoWorks', { keys: alternatives.join(' / ') }) : '';
    }
  }

  async function readGlobals() {
    if (!isTauri) return;
    const ids = Object.keys(GLOBAL_SHORTCUTS);
    const [masterState, ...states] = await Promise.allSettled([invoke('shortcut_registration_status'),
      ...ids.map(id => globalCall(id))]);
    if (masterState.status === 'fulfilled') enabled = masterState.value;
    states.forEach((state, index) => {
      if (state.status === 'fulfilled') putGlobal(ids[index], state.value);
    });
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      await readGlobals();
      for (const [id, shortcut] of Object.entries(readFocusShortcuts())) await checkFocused(id, shortcut);
    } finally {
      busy = false;
      render({ values: true });
    }
  }

  async function checkFocused(id, shortcut) {
    systemConflicts.delete(id);
    if (!isTauri || !canRegisterGlobally(shortcut) || conflictsWithInputMethod(shortcut)) return;
    try { await invoke('check_global_shortcut', { shortcut }); }
    catch (error) {
      if (String(error).includes('shortcut:in-use')) systemConflicts.add(id);
    }
  }

  async function commit(id, mode) {
    if (busy) return;
    const row = rows.get(id), global = row.group === 'global';
    if (!isTauri && (global || FOCUS_SHORTCUTS[id]?.desktop)) return;
    const key = mode === 'reset' ? (global ? GLOBAL_SHORTCUTS[id] : undefined)
      : mode === 'disable' ? null : normalizeShortcut(row.input.value);
    if (mode === 'save' && (!key || (global && !canRegisterGlobally(key) && !conflictsWithInputMethod(key)))) {
      say(global ? 'invalidGlobal' : 'invalid', true);
      return;
    }
    stopRecording();
    busy = true;
    render();
    try {
      if (global) putGlobal(id, await globalCall(id, key, true));
      else {
        setFocusShortcut(id, key);
        await checkFocused(id, key === undefined ? FOCUS_SHORTCUTS[id].keys[0] : key);
      }
      const warning = Boolean(conflictsWithInputMethod(key) || globalState.get(id)?.error || systemConflicts.has(id)
        || conflict(id, key, readFocusShortcuts()));
      say(warning ? 'savedWithConflict' : 'saved', warning);
    } catch (error) {
      say(String(error).includes('invalid') ? (global ? 'invalidGlobal' : 'invalid') : 'saveFailed', true);
    } finally {
      busy = false;
      render({ values: true });
    }
  }

  function stopRecording() {
    if (!recording) return;
    rows.get(recording).record.removeAttribute('aria-pressed');
    recording = null;
  }

  function startRecording(id) {
    const row = rows.get(id);
    if (row.group === 'global' && !isTauri) {
      showToast(tr('desktopOnly'));
      return;
    }
    if (busy) return;
    const same = recording === id;
    stopRecording();
    if (same) { say(); return; }
    recording = id;
    row.record.setAttribute('aria-pressed', 'true');
    say('recording');
  }

  scope.event(windowRef, 'keydown', event => {
    if (!recording) return;
    const key = shortcutFromEvent(event);
    if (!conflictsWithInputMethod(key)) event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Escape') {
      stopRecording();
      say();
      return;
    }
    if (!key || event.repeat) return;
    const row = rows.get(recording);
    stopRecording();
    row.input.value = key;
    say('review');
  }, true);

  scope.event(master, 'click', async () => {
    if (busy || !isTauri) return;
    busy = true;
    stopRecording();
    render();
    try {
      enabled = await invoke('set_global_shortcuts_enabled', { value: !enabled });
      await readGlobals();
      say(enabled && [...globalState.values()].some(value => value.error) ? 'savedWithConflict' : 'saved',
        enabled && [...globalState.values()].some(value => value.error));
    } catch {
      await readGlobals();
      say('saveFailed', true);
    } finally { busy = false; render(); }
  });

  scope.event(recheck, 'click', async () => {
    if (busy || !isTauri) return;
    busy = true;
    stopRecording();
    render();
    try {
      await readGlobals();
      for (const [id, value] of globalState) {
        if (value.shortcut && !value.registered) putGlobal(id, await globalCall(id, value.shortcut, true));
      }
      const bindings = readFocusShortcuts();
      for (const [id, shortcut] of Object.entries(bindings)) await checkFocused(id, shortcut);
      const warning = Object.values(bindings).some(conflictsWithInputMethod)
        || [...globalState.values()].some(value => value.error || conflictsWithInputMethod(value.shortcut)) || systemConflicts.size > 0
        || [...rows.keys()].some(id => conflict(id, globalState.get(id)?.shortcut ?? (FOCUS_SHORTCUTS[id]
          ? keysForShortcut(id, bindings)[0] : ''), bindings));
      say(warning ? 'checkedWithConflict' : 'checked', warning);
    } catch { say('checkFailed', true); }
    finally { busy = false; render(); }
  });

  function renderCopy() {
    for (const node of panel.querySelectorAll('[data-shortcut-copy]')) node.textContent = tr(node.dataset.shortcutCopy);
    render();
  }
  const observer = new MutationObserver(() => {
    if (overlay.classList.contains('visible')) void refresh();
    else { stopRecording(); say(); }
  });
  observer.observe(overlay, { attributes: true, attributeFilter: ['class'] });
  scope.use(() => observer.disconnect());
  scope.use(onLanguageChange(renderCopy));
  scope.event(windowRef, 'pagehide', () => scope.dispose(), { once: true });
  renderCopy();
  render({ values: true });
  return { refresh };
}
