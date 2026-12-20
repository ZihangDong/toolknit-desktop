import { ArrowUpRight, Bookmark, ChevronLeft, ChevronRight, Circle, CircleDot, createIcons, Eraser, GripVertical, Mic, MicOff, MousePointer2, Move, Pause, Play, Square, Trash2, Undo2, Video, VideoOff, Volume2, VolumeX, X } from 'lucide';
import { getLang, setLangWithoutFade, t } from '../../i18n.js';
import { getCurrentWindow, rawInvoke } from '../../platform/tauri-runtime.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { applyTheme, readAppearancePreference } from '../../app/theme-palette.js';
import './toolbar.css';

const icons = { ArrowUpRight, Bookmark, ChevronLeft, ChevronRight, Circle, CircleDot, Eraser, GripVertical, Mic, MicOff, MousePointer2, Move, Pause, Play, Square, Trash2, Undo2, Video, VideoOff, Volume2, VolumeX, X };
const modes = {
  off: ['annotationOffTool', 'mouse-pointer-2'],
  move: ['annotationMoveTool', 'move'],
  pointer: ['annotationPointerTool', 'circle-dot'],
  arrow: ['annotationArrowTool', 'arrow-up-right'],
  rectangle: ['annotationRectangleTool', 'square'],
  ellipse: ['annotationEllipseTool', 'circle'],
  eraser: ['annotationEraserTool', 'eraser']
};
const instructions = {
  off: 'annotationSelectTool',
  move: 'annotationMoveHint',
  pointer: 'annotationPointerToolbar',
  eraser: 'annotationEraserHint'
};
const tools = [...document.querySelectorAll('[data-annotation]')];
const hint = document.getElementById('recordingToolbarHint');
const clear = document.getElementById('recordingToolbarClear');
const undo = document.getElementById('recordingToolbarUndo');
const audio = document.getElementById('recordingToolbarAudio');
const mic = document.getElementById('recordingToolbarMic');
const system = document.getElementById('recordingToolbarSystem');
const phase = document.getElementById('recordingToolbarPhase');
const clock = document.getElementById('recordingToolbarTime');
const start = document.getElementById('recordingToolbarStart');
const dismiss = document.getElementById('recordingToolbarDismiss');
const size = document.getElementById('recordingToolbarSize');
const changeSize = value => call({ compact: { value, animate: !matchMedia('(prefers-reduced-motion: reduce)').matches } });
const pause = document.getElementById('recordingToolbarPause');
const stop = document.getElementById('recordingToolbarStop');
const mark = document.getElementById('recordingToolbarMark');
const camera = document.getElementById('recordingToolbarCamera');
const scope = createLifecycleScope();
applyTheme(document.documentElement, readAppearancePreference(window));
let themeKey = '';
let queue = Promise.resolve();
let pending = 0;
let currentPhase = '';
let markedAt = 0;
let markers = 0;
let cameraVisible;
const translate = key => t(`home.screenRecording.${key}`);

function formatClock(ms) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}

function label(button, key, icon) {
  const text = translate(key);
  const marker = document.createElement('i');
  marker.dataset.lucide = icon;
  marker.setAttribute('aria-hidden', 'true');
  button.replaceChildren(marker);
  button.setAttribute('aria-label', text);
  button.title = text;
  const mode = button.dataset.annotation;
  if (mode && mode !== 'off') {
    const instruction = instructions[mode] ?? 'annotationDragToolbar';
    button.title = `${text}\n${translate(instruction)}`;
  }
}

function renderAudio(button, status, enabled, labels) {
  button.hidden = !status?.enabled;
  button.disabled = !enabled || !status?.enabled || status.disconnected;
  const state = status?.disconnected ? labels.disconnected : status?.muted ? labels.unmute : labels.mute;
  const icon = status?.disconnected || status?.muted ? labels.offIcon : labels.onIcon;
  const title = translate(state);
  if (button.getAttribute('aria-label') !== title) {
    label(button, state, icon);
    createIcons({ icons });
  }
  button.dataset.disconnected = String(Boolean(status?.disconnected));
  button.setAttribute('aria-pressed', String(Boolean(status?.muted)));
  button.style.setProperty('--audio-level', String(status?.muted || status?.disconnected ? 0 : status?.level ?? 0));
}

async function render(status) {
  if (status.lang !== getLang()) {
    await setLangWithoutFade(status.lang);
    if (scope.disposed) return;
    currentPhase = '';
    cameraVisible = undefined;
  }
  const key = String(status.dark) + ':' + (status.themeColor || 'neutral');
  if (status.setup && themeKey !== key) {
    applyTheme(document.documentElement, {
      mode: status.dark ? 'dark' : 'light',
      preset: status.themeColor ? 'custom' : 'neutral', customColor: status.themeColor
    });
    themeKey = key;
  }
  const nextPhase = status.setup ? 'setup' : status.phase;
  const changed = nextPhase !== currentPhase;
  const compact = !status.setup && Boolean(status.compact);
  if (changed || compact !== document.body.classList.contains('is-mini')) {
    document.body.classList.toggle('is-mini', compact);
    size.hidden = !['recording', 'paused'].includes(nextPhase);
    size.setAttribute('aria-expanded', String(!compact));
    if (!size.hidden) {
      label(size, compact ? 'expandToolbar' : 'collapseToolbar', compact ? 'chevron-right' : 'chevron-left');
      createIcons({ icons });
    }
  }
  if (changed) {
    currentPhase = nextPhase;
    document.body.dataset.phase = nextPhase;
    start.hidden = dismiss.hidden = !status.setup;
    dismiss.title = translate('dismissSetup');
    dismiss.setAttribute('aria-label', dismiss.title);
    hint.hidden = Boolean(status.setup);
    document.getElementById('recordingToolbarTools').hidden = Boolean(status.setup);
    document.getElementById('recordingToolbarControls').hidden = Boolean(status.setup);
    if (status.setup) {
      start.textContent = translate('start');
      audio.hidden = true;
      markers = markedAt = 0;
      document.body.classList.remove('is-low-space', 'is-marked');
      createIcons({ icons });
    }
  }
  if (status.setup) {
    start.disabled = !status.canStart;
    clock.textContent = formatClock(status.countdown * 1000);
    phase.textContent = phase.title = translate(status.countdown ? 'countdown' : status.canStart ? 'idle' : 'setup');
    return;
  }
  if (changed) {
    label(pause, status.phase === 'paused' ? 'resume' : 'pause', status.phase === 'paused' ? 'play' : 'pause');
    label(stop, 'stop', 'square');
    label(mark, 'mark', 'bookmark');
    for (const button of tools) label(button, ...modes[button.dataset.annotation]);
    label(clear, 'clearAnnotations', 'trash-2');
    label(undo, 'undoAnnotation', 'undo-2');
    audio.setAttribute('aria-label', translate('audio'));
    document.getElementById('recordingToolbarTools').setAttribute('aria-label', translate('annotationTools'));
    document.getElementById('recordingToolbarControls').setAttribute('aria-label', translate('session'));
    createIcons({ icons });
  }
  const enabled = status.phase === 'recording' || status.phase === 'paused';
  if (cameraVisible !== status.cameraVisible) {
    cameraVisible = status.cameraVisible;
    label(camera, cameraVisible ? 'cameraHide' : 'cameraShow', cameraVisible ? 'video' : 'video-off');
    createIcons({ icons });
  }
  camera.hidden = !status.cameraConfigured;
  camera.disabled = !enabled;
  pause.disabled = stop.disabled = !enabled;
  mark.disabled = status.phase !== 'recording';
  clear.disabled = mark.disabled;
  undo.disabled = mark.disabled || !status.annotationCount;
  renderAudio(mic, status.microphone, enabled, {
    disconnected: 'microphoneDisconnected', mute: 'muteMicrophone', unmute: 'unmuteMicrophone',
    offIcon: 'mic-off', onIcon: 'mic'
  });
  renderAudio(system, status.systemSound, enabled, {
    disconnected: 'systemDisconnected', mute: 'muteSystem', unmute: 'unmuteSystem',
    offIcon: 'volume-x', onIcon: 'volume-2'
  });
  audio.hidden = mic.hidden && system.hidden;
  for (const button of tools) {
    button.disabled = mark.disabled;
    button.setAttribute('aria-pressed', String(button.dataset.annotation === status.annotation));
  }
  const hintKey = status.phase === 'paused' ? 'annotationPaused'
    : instructions[status.annotation] ?? 'annotationDragToolbar';
  const hintText = translate(hintKey);
  if (hint.textContent !== hintText) hint.textContent = hintText;
  if (status.markerCount > markers) markedAt = Date.now();
  if (status.markerCount < markers || !enabled) markedAt = 0;
  markers = status.markerCount;
  const justMarked = status.lastMarkerMs != null && Date.now() - markedAt < 1800;
  const disconnected = status.microphone?.disconnected ? 'microphoneDisconnected'
    : status.systemSound?.disconnected ? 'systemDisconnected' : '';
  const warning = status.lowSpace ? 'lowSpaceShort' : status.videoStalled ? 'videoSamplesStalledShort' : disconnected;
  const statusKey = warning || (justMarked ? 'markerAddedAt' : status.phase);
  if (compact && warning && !size.hidden) changeSize(false);
  const statusText = translate(statusKey).replace('{time}', formatClock(status.lastMarkerMs ?? 0));
  if (phase.textContent !== statusText) {
    phase.textContent = statusText;
    phase.title = statusText;
  }
  document.body.classList.toggle('is-marked', justMarked && !warning);
  document.body.classList.toggle('is-low-space', Boolean(warning));
  clock.textContent = formatClock(status.elapsedMs);
}

let ready = false;
let confirmed = 0;
let scheduled = 0;
function confirmFrame(id) {
  if (!id || confirmed === id || scheduled === id || document.hidden) return;
  scheduled = id;
  requestAnimationFrame(() => requestAnimationFrame(async () => {
    if (scheduled !== id || scope.disposed) return;
    scheduled = 0;
    if (document.hidden || !phase.textContent || !clock.getClientRects().length) return;
    try {
      await rawInvoke('screen_recording_toolbar', { action: { painted: id }, annotation: null });
      confirmed = id;
    } catch { /* Next status poll retries this presentation. */ }
  }));
}

function call(action, annotation = null) {
  pending += 1;
  queue = queue.then(async () => {
    const status = await rawInvoke('screen_recording_toolbar', { action, annotation });
    await render(status);
    if (scope.disposed) return;
    // Hidden WebViews may suspend animation frames. Commit layout before
    // revealing the HWND, then acknowledge a separate visible frame.
    if (!ready && phase.textContent && clock.getBoundingClientRect().width > 0) {
      const first = await rawInvoke('screen_recording_toolbar', { action: 'ready', annotation: null });
      ready = true;
      await render(first);
    }
    confirmFrame(status.presentation);
  }).catch(() => {}).finally(() => { pending -= 1; });
}

scope.event(size, 'click', () => changeSize(!document.body.classList.contains('is-mini')));
scope.event(document.querySelector('main'), 'pointerdown', event => {
  if (event.button !== 0 || event.target.closest('button')) return;
  if (document.body.classList.contains('is-mini') || event.target.closest('.recording-toolbar-grip')) {
    void getCurrentWindow().startDragging().catch(() => {});
  }
});
scope.event(pause, 'click', () => call('togglePause'));
scope.event(dismiss, 'click', () => call('dismissSetup'));
scope.event(start, 'click', () => call('start'));
scope.event(document, 'visibilitychange', () => { if (!document.hidden) call('status'); });
scope.event(stop, 'click', () => call('stop'));
scope.event(mark, 'click', () => call('mark'));
scope.event(clear, 'click', () => call('clearAnnotations'));
scope.event(undo, 'click', () => call('undoAnnotation'));
scope.event(mic, 'click', () => call('toggleMicrophone'));
scope.event(system, 'click', () => call('toggleSystemSound'));
for (const button of tools) {
  scope.event(button, 'click', () => call('setAnnotation', button.dataset.annotation));
}
scope.event(camera, 'click', () => call('toggleCamera'));
scope.event(window, 'pagehide', () => scope.dispose(), { once: true });
call('status');
scope.interval(() => {
  if ((!ready || !document.hidden) && !pending) call('status');
}, 250);
