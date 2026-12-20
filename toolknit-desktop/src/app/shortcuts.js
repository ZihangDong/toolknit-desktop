import { getLocalStorage } from '../platform/safe-storage.js';
import inputMethodShortcuts from './system-input-shortcuts.json' with { type: 'json' };

const STORAGE_KEY = 'toolknit.shortcuts.focus.v1';
export const SHORTCUTS_CHANGED = 'toolknit:shortcuts-changed';

export const GLOBAL_SHORTCUTS = Object.freeze({
  launcher: 'Ctrl+Alt+Shift+F6',
  screenshot: 'Alt+Q',
  picker: 'Ctrl+Shift+C',
  recordingPause: 'Ctrl+Alt+Shift+F9',
  recordingStop: 'Ctrl+Alt+Shift+F10',
  recordingMark: 'Ctrl+Alt+Shift+F11',
  recordingStart: 'Ctrl+Alt+Shift+F8',
  recordingAnnotate: 'Ctrl+Alt+Shift+F12'
});

const commandKeys = (...keys) => keys.flatMap(key => [`Ctrl+${key}`, `Super+${key}`]);
export const FOCUS_SHORTCUTS = Object.freeze({
  openLauncher: { keys: commandKeys('K'), scopes: ['app'] },
  captureFocused: { keys: [], scopes: ['app'], desktop: true },
  pickColorFocused: { keys: [], scopes: ['app'], desktop: true },
  undo: { keys: commandKeys('Z'), scopes: ['editor', 'capture'] },
  redo: { keys: commandKeys('Shift+Z', 'Y'), scopes: ['editor', 'capture'] },
  remove: { keys: ['Delete', 'Backspace'], scopes: ['editor', 'capture'] },
  editSelection: { keys: ['F2', 'Enter'], scopes: ['editor'] },
  selectAllPages: { keys: commandKeys('A'), scopes: ['editor'] },
  previousItem: { keys: ['ArrowLeft', 'PageUp'], scopes: ['editor', 'prompter'] },
  nextItem: { keys: ['ArrowRight', 'PageDown'], scopes: ['editor', 'prompter'] },
  firstSlide: { keys: ['Home'], scopes: ['editor'] },
  lastSlide: { keys: ['End'], scopes: ['editor'] },
  saveScreenshot: { keys: commandKeys('S'), scopes: ['capture', 'viewer'] },
  copyScreenshot: { keys: commandKeys('C'), scopes: ['capture', 'viewer'] },
  confirmScreenshot: { keys: ['Enter'], scopes: ['capture'] },
  nudgeLeft: { keys: ['ArrowLeft', 'Shift+ArrowLeft'], scopes: ['capture', 'crop'] },
  nudgeRight: { keys: ['ArrowRight', 'Shift+ArrowRight'], scopes: ['capture', 'crop'] },
  nudgeUp: { keys: ['ArrowUp', 'Shift+ArrowUp'], scopes: ['capture', 'crop'] },
  nudgeDown: { keys: ['ArrowDown', 'Shift+ArrowDown'], scopes: ['capture', 'crop'] },
  moveImagePageUp: { keys: ['ArrowUp'], scopes: ['image-pdf'] },
  moveImagePageDown: { keys: ['ArrowDown'], scopes: ['image-pdf'] },
  togglePlayback: { keys: ['Space'], scopes: ['prompter'] },
  increaseSpeed: { keys: ['Equal', 'Shift+Equal'], scopes: ['prompter'] },
  decreaseSpeed: { keys: ['Minus', 'Shift+Minus'], scopes: ['prompter'] },
  resetPlayback: { keys: ['R'], scopes: ['prompter'] },
  togglePrompterFocus: { keys: ['F'], scopes: ['prompter'] }
});

const namedKeys = ['Space', 'Enter', 'Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'PageUp', 'PageDown', 'Home', 'End', 'Insert', 'Equal', 'Minus', 'BracketLeft', 'BracketRight',
  'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash', 'Backquote', 'PrintScreen'];
const modifiers = ['Ctrl', 'Alt', 'Shift', 'Super'];
const aliases = { control: 'Ctrl', cmd: 'Super', command: 'Super', meta: 'Super', win: 'Super',
  return: 'Enter', esc: 'Escape', spacebar: 'Space', ' ': 'Space', '=': 'Equal', '-': 'Minus',
  '.': 'Period', ',': 'Comma', '/': 'Slash' };

function canonicalToken(value) {
  const token = value.toLowerCase();
  if (/^[a-z0-9]$|^f([1-9]|1[0-9]|2[0-4])$/.test(token)) return token.toUpperCase();
  if (/^key[a-z]$/.test(token)) return token.slice(3).toUpperCase();
  if (/^digit[0-9]$/.test(token)) return token.slice(5);
  return (Object.hasOwn(aliases, token) ? aliases[token] : null) || modifiers.find(key => key.toLowerCase() === token)
    || namedKeys.find(key => key.toLowerCase() === token) || '';
}

export function normalizeShortcut(value) {
  if (typeof value !== 'string') return '';
  const tokens = value.split('+').map(token => canonicalToken(token.trim()));
  const key = tokens.pop();
  if (!key || modifiers.includes(key) || key === 'Escape' || tokens.some(token => !modifiers.includes(token))) return '';
  return [...modifiers.filter(token => tokens.includes(token)), key].join('+');
}

export function shortcutFromEvent(event) {
  if (event.isComposing || event.getModifierState?.('AltGraph')) return '';
  const key = canonicalToken(event.code || '') || canonicalToken(event.key || '');
  if (!key || modifiers.includes(key) || key === 'Escape') return '';
  return [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Super', key]
    .filter(Boolean).join('+');
}

export function canRegisterGlobally(shortcut) {
  return /(?:^|\+)(Ctrl|Alt|Super)\+/.test(shortcut);
}

export function conflictsWithInputMethod(shortcut) {
  return inputMethodShortcuts.includes(normalizeShortcut(shortcut));
}

export function readFocusShortcuts(storage = getLocalStorage()) {
  try {
    const stored = JSON.parse(storage?.getItem(STORAGE_KEY) || '{}');
    return Object.fromEntries(Object.keys(FOCUS_SHORTCUTS).flatMap(id => {
      const value = stored?.[id];
      if (value === null) return [[id, null]];
      const shortcut = normalizeShortcut(value);
      return shortcut ? [[id, shortcut]] : [];
    }));
  } catch {
    return {};
  }
}

export function setFocusShortcut(id, value, storage = getLocalStorage()) {
  const bindings = readFocusShortcuts(storage);
  if (value === undefined) delete bindings[id];
  else bindings[id] = value;
  storage.setItem(STORAGE_KEY, JSON.stringify(bindings));
  globalThis.window?.dispatchEvent(new Event(SHORTCUTS_CHANGED));
}

export function keysForShortcut(id, bindings) {
  return Object.hasOwn(bindings, id) ? (bindings[id] ? [bindings[id]] : []) : FOCUS_SHORTCUTS[id].keys;
}

export function matchesShortcut(event, id, bindings = readFocusShortcuts()) {
  if (event.defaultPrevented) return false;
  const shortcut = shortcutFromEvent(event);
  return !inputMethodShortcuts.includes(shortcut) && keysForShortcut(id, bindings).includes(shortcut);
}

export function findFocusConflict(id, shortcut, bindings) {
  const scopes = FOCUS_SHORTCUTS[id]?.scopes || ['app'];
  return Object.entries(FOCUS_SHORTCUTS).find(([other, action]) => other !== id
    && (scopes.includes('app') || action.scopes.includes('app') || action.scopes.some(scope => scopes.includes(scope)))
    && keysForShortcut(other, bindings).includes(shortcut))?.[0];
}
