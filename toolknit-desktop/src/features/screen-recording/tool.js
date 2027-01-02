import { initRecordingLayout } from './layout.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { getAppliedThemeConfig, THEME_PRESETS } from '../../app/theme-palette.js';
import { applyTranslations } from '../../i18n.js';
import { loadTauriDialog, tauriCorePromise, tauriEventPromise } from '../../platform/tauri-runtime.js';
import { moveFocusOutOfHiddenRegion } from '../../shared/tool-page-shell.js';
import { newCaptureOperation, renderCaptureChecks, showCaptureReport, validCaptureOperation } from '../../platform/capture-diagnostics.js';
import { createRecordingHistory } from './history.js';
import { createRecordingReview } from './review.js';
import { recordingSizeEstimate } from './output-estimate.js';
import { createVisualEditor } from './visual-editor.js';
import { bindVideoOutput, videoExtension, videoOutput, videoOutputLabel, videoSaveFilters } from '../video-tools/video-output.js';
import './screen-recording.css';

const activePhases = new Set(['starting', 'recording', 'paused', 'saving']);
const outputPreferencesKey = 'toolknit.screenRecording.output.v1';

function clock(ms) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}

function defaultFilename(extension) {
  const now = new Date();
  const date = new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString().slice(0, 23).replace('T', '_').replace(/[:.]/g, '-');
  return `ToolKnit-${date}.${extension}`;
}

export function initScreenRecordingTool({ overlay, isTauri, t, getLang, onLangChange, refreshIcons, displayFilesystemPath, openOutputFolder, openLazyTool, openShortcutSettings, ensureFfmpegAvailable, showDependencyGate }) {
  const scope = createLifecycleScope();
  const find = name => overlay.querySelector(`[data-rec-${name}]`);
  const tr = (key, vars) => t(`home.screenRecording.${key}`, vars);
  const source = find('source');
  const systemSound = find('system-sound');
  const microphone = find('microphone');
  const phase = find('phase');
  const pauseToggle = find('pause-toggle');
  const markerList = find('marker-list');
  const container = find('container');
  const codec = find('codec');
  const quality = find('quality');
  const rate = find('frame-rate');
  let preferredRate = 30;
  let rateSignature = '';
  const tracks = find('tracks');
  const storage = overlay.ownerDocument.defaultView;
  const hasAudio = () => systemSound.checked || microphone.checked;
  const separateTracksSelected = () => systemSound.checked && microphone.checked && tracks.checked;
  let sources = [];
  let status = { phase: 'idle', elapsedMs: 0 };
  let path = '';
  let pathRevision = 0;
  let customPath = false;
  let sourceError = '';
  let actionError = '';
  let loading = false;
  let busy = false;
  let openScope = null;
  let polling = false;
  let followingRecording = false;
  let revision = 0;
  let countdownEnd = 0;
  let countdownTimer = 0;
  let devices = [];
  let levels = [];
  let metering = false;
  let audioRevision = 0;
  let diskLow = false;
  let recoveryActionError = '';
  const recoveryReads = {
    recoveries: { items: [], version: 0, loading: false, failed: false },
    interruptions: { items: [], version: 0, loading: false, failed: false }
  };
  let checks = [];
  let diagnosticId = null;
  let profiles = { items: [], selected: null };
  let profilesRevision = 0;
  let renderedMarkers = [];
  let markerLabel = '';

  const isCurrent = owner => Boolean(owner) && owner === openScope && !owner.disposed && !scope.disposed;

  async function call(action, fields = {}) {
    const { invoke } = await tauriCorePromise;
    return invoke('screen_recording', { request: { action, ...fields } });
  }

  // Keep close/reopen and button state updates ordered across asynchronous IPC.
  let toolbarQueue = Promise.resolve();
  let toolbarAvailability = '';
  const floatKey = 'toolknit.screenRecording.setupFloat.v1';
  const float = find('float');
  const tabs = [...overlay.querySelectorAll('[data-rec-tab]')];
  const kinds = [...overlay.querySelectorAll('[data-rec-kind]')];
  let tab = 'settings';
  function selectTab(key) {
    tab = key;
    for (const button of tabs) button.setAttribute('aria-pressed', String(button.dataset.recTab === key));
    for (const pane of overlay.querySelectorAll('[data-rec-pane]')) pane.hidden = pane.dataset.recPane !== key;
    find('scroll').scrollTop = 0;
  }
  for (const button of tabs) scope.event(button, 'click', () => selectTab(button.dataset.recTab));
  for (const button of kinds) scope.event(button, 'click', () => {
    const kind = button.dataset.recKind;
    const id = kind === 'region' ? 'region' : sources.find(item => item.kind === kind)?.id;
    if (id && id !== source.value) {
      source.value = id;
      source.dispatchEvent(new Event('change'));
    }
  });
  find('preference').hidden = !isTauri;
  try { float.checked = storage.localStorage.getItem(floatKey) !== 'off'; } catch { /* Session only */ }
  function syncSetup() {
    if (!isTauri || !openScope) return;
    toolbarAvailability = '';
    const appearance = getAppliedThemeConfig(overlay.ownerDocument.documentElement);
    const color = appearance.preset === 'custom' ? appearance.customColor
      : THEME_PRESETS.find(item => item.id === appearance.preset)?.color;
    sendToolbar('setupToolbar', {
      visible: float.checked && find('review-panel').hidden && !activePhases.has(status.phase),
      pageOpen: true, dark: appearance.mode === 'dark',
      themeColor: appearance.preset === 'neutral' ? null : color
    });
  }
  function setFloat(show) {
    float.checked = show;
    try { storage.localStorage.setItem(floatKey, show ? 'on' : 'off'); } catch { /* Session only */ }
    syncSetup();
    render();
  }
  scope.event(float, 'change', () => setFloat(float.checked));
  function sendToolbar(action, fields) {
    const owner = openScope;
    toolbarQueue = toolbarQueue.then(async () => {
      try { await call(action, fields); }
      catch (error) {
        if (action !== 'setupToolbar' || !fields.visible || !isCurrent(owner)) throw error;
        await call(action, fields);
      }
    }).catch(() => {
      // Setup remains usable from the main page if the auxiliary window fails.
      toolbarAvailability = '';
    });
  }

  function openToolbar(owner) {
    toolbarAvailability = '';
    syncSetup();
    owner.event(storage, 'toolknit-theme-change', () => { syncSetup(); render(); });
    void tauriEventPromise.then(({ listen }) => listen('recording-toolbar-dismiss', () => {
      if (isCurrent(owner) && !activePhases.has(status.phase)) setFloat(false);
    })).then(owner.use).catch(() => {});
    owner.use(() => sendToolbar('setupToolbar', { visible: false }));
    void tauriEventPromise.then(({ listen }) => listen('recording-toolbar-start', () => {
      if (isCurrent(owner) && float.checked && find('review-panel').hidden && !overlay.inert && !overlay.closest('[inert]')) {
        void startRecording();
      }
    })).then(owner.use).catch(() => {});
  }

  const outputFormat = () => videoOutput(container, codec);
  const needsEncoding = () => container.value !== 'mp4' || codec.value !== 'h264';

  function rateSource() {
    const id = source.value === 'region' ? status.regionDisplay : source.value;
    return sources.find(entry => entry.id === id);
  }

  let probing = null;
  async function refreshRates() {
    const owner = openScope, item = rateSource();
    const available = () => isCurrent(owner) && !loading && !busy && !countdownEnd
      && !activePhases.has(status.phase) && !overlay.ownerDocument.hidden;
    if (!isTauri || !item || !available() || probing === item) return;
    probing = item;
    try {
      const current = await call('sourceRates', { source: item.id });
      if (!available() || item !== rateSource() || !current?.frameRates?.length) return;
      if (item.refreshHz === current.refreshHz && item.displayName === current.displayName
        && item.frameRates?.join(',') === current.frameRates.join(',')) return;
      item.refreshHz = current.refreshHz;
      item.displayName = current.displayName;
      item.frameRates = current.frameRates;
      checks = [];
      render();
    } catch (error) {
      if (available() && item === rateSource() && error === 'sourceGone') {
        item.refreshHz = null;
        item.frameRates = [30];
        checks = [];
        render();
      }
    } finally {
      if (probing === item) probing = null;
    }
  }

  function renderRates() {
    const item = rateSource();
    const activeRate = activePhases.has(status.phase) && status.frameRate;
    const choices = activeRate ? [activeRate] : item?.frameRates?.length ? item.frameRates : [30];
    const signature = choices.join(',');
    if (rateSignature !== signature) {
      rate.replaceChildren(...choices.map(value => new Option(value + ' FPS', String(value))));
      rate.value = String(activeRate || (choices.includes(preferredRate) ? preferredRate : 30));
      rateSignature = signature;
    }
    const device = item?.displayName || (item?.kind === 'monitor' && item.title) || tr('unnamedMonitor');
    find('rate-hint').hidden = !item?.refreshHz;
    text(find('rate-info'), item?.refreshHz
      ? tr('refreshDetected', { display: device, hz: item.refreshHz, fps: rate.value })
      : tr(source.value === 'region' && !status.regionDisplay ? 'rateRegion' : 'refreshUnknown'));
  }

  function renderSizeEstimate() {
    const estimate = recordingSizeEstimate({
      codec: codec.value,
      quality: quality.value,
      frameRate: Number(rate.value),
      audio: hasAudio(),
      separateTracks: separateTracksSelected()
    });
    const mb = value => Math.round(value).toLocaleString(getLang());
    text(find('size-estimate'), tr(estimate.sampleBased ? 'sizeForDesktopSample' : 'sizeForTargetBitrate', {
      minute: mb(estimate.output),
      tenMinutes: mb(estimate.output * 10)
    }));
    const working = find('working-size');
    working.hidden = !needsEncoding() && !separateTracksSelected();
    text(working, working.hidden ? '' : tr('sizeWorkingFiles', { minute: mb(estimate.working) }));
  }

  async function refreshDefaultPath() {
    const token = ++pathRevision;
    try {
      const suggested = await call('defaultVideoPath', { name: defaultFilename(container.value) });
      if (token !== pathRevision || customPath || !openScope) return;
      if (typeof suggested !== 'string' || !suggested) return;
      path = suggested;
      diskLow = false;
      render();
      const disk = await call('diskSpace', { path: suggested });
      if (token === pathRevision && path === suggested) diskLow = Boolean(disk.low);
    } catch {
      if (token === pathRevision && !path) actionError = 'defaultVideoPathFailed';
    } finally {
      if (token === pathRevision && openScope) render();
    }
  }

  let cameraUpdate = Promise.resolve();
  const video = createVisualEditor({
    find, scope, tr,
    onChange: () => render(),
    cameraChanged(rect) {
      if (!status.cameraConfigured || !activePhases.has(status.phase)) return;
      cameraUpdate = cameraUpdate.catch(() => {}).then(() => call('cameraRect', { rect })).catch(() => {});
    }
  });

  const review = createRecordingReview({
    find, call, scope, tr, clock, openLazyTool, ensureFfmpegAvailable, showDependencyGate, isTauri,
    openOutputFolder,
    onEditor(editing) {
      find('setup').hidden = editing;
      overlay.setAttribute('aria-labelledby', editing ? 'screenRecordingReviewTitle' : 'screenRecordingTitle');
      const tag = overlay.querySelector('.tool-page-v2-tag');
      if (tag) tag.textContent = editing ? 'RECORDING STUDIO' : 'SCREEN RECORDER';
      syncSetup();
      if (!editing && openScope) render();
    },
    onSaved: () => history?.load()
  });
  const history = isTauri ? createRecordingHistory({
    element: find('history'), call, t, getLang, clock, displayFilesystemPath, scope,
    getSession: () => openScope, onReview: review.open
  }) : null;
  find('history').hidden = !history;
  const layout = initRecordingLayout({ overlay, scope, find, onChange: render });

  function renderHiddenSettings(active, validLimits) {
    const summary = [];
    if (!active) {
      if (!layout.visible('source') && source.value) summary.push(source.selectedOptions[0].textContent);
      if (!layout.visible('audio')) {
        if (systemSound.checked) summary.push(tr('systemSound'));
        if (microphone.checked) summary.push(tr('microphone'));
      }
      if (!layout.visible('camera') && find('camera').checked) summary.push(tr('cameraPip'));
      if (!layout.visible('limits') && validLimits) {
        for (const [key, field] of [['stopAfterMinutes', 'stop-minutes'], ['splitSizeMb', 'split-mb']]) {
          if (find(field).value) summary.push(tr(key) + ' ' + find(field).value);
        }
      }
    }
    const note = find('hidden-summary');
    note.hidden = !summary.length;
    text(note, summary.length ? tr('layoutActive', { settings: summary.join(' · ') }) : '');
    find('fix-limits').hidden = active || validLimits || layout.visible('limits');
  }

  function updateStatus(current, action) {
    // The first poll can return an old saved file when the page reopens.
    const completedHere = followingRecording || action === 'start' || action === 'startProfile' || action === 'retrySave';
    const finished = activePhases.has(status.phase) && !activePhases.has(current.phase);
    followingRecording = activePhases.has(current.phase);
    const justSaved = current.phase === 'saved' && (status.phase !== 'saved' || current.path !== status.path);
    const justFailed = current.phase === 'failed' && status.phase !== 'failed';
    const previousOperation = status.operationId;
    const previousError = status.error;
    status = current;
    const editing = !find('review-panel').hidden;
    const autoEdit = current.autoEdit ?? find('show-main').checked;
    const canReview = justSaved && completedHere && current.path && current.error !== 'savedTemporary';
    if (finished && !editing && !(canReview && autoEdit)) syncSetup();
    if (current.phase !== 'saved') review.clearSavedNotice();
    if (current.operationId !== previousOperation && activePhases.has(current.phase)) {
      diagnosticId = null;
    }
    if (current.error && validCaptureOperation(current.operationId)
      && (current.operationId !== previousOperation || current.error !== previousError)) {
      diagnosticId = current.operationId;
    }
    if (current.cameraRect) video.syncCamera(current.cameraRect);
    history?.showWriteFailure(Boolean(current.historyWriteFailed));
    if (justSaved) {
      path = '';
      customPath = false;
      diskLow = false;
      if (openScope) {
        void refreshDefaultPath();
        void history?.load();
        void loadRecoveries();
        if (canReview && (autoEdit || editing)) {
          const owner = openScope;
          // Let the status render finish before positioning the review panel.
          queueMicrotask(() => {
            if (isCurrent(owner) && status === current && !overlay.inert) {
              void review.onRecordingSaved();
            }
          });
        }
      }
    }
    if (justFailed && openScope) {
      void loadRecoveries();
    }
  }

  function text(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }

  function reportOperation() {
    const current = validCaptureOperation(status.operationId) ? status.operationId : null;
    if (activePhases.has(status.phase)) return current;
    return diagnosticId ?? (['saved', 'failed'].includes(status.phase) ? current : null);
  }

  function refreshOptions() {
    const selected = source.value;
    const groups = new Map();
    const options = source.ownerDocument.createDocumentFragment();
    if (!sources.length) {
      const placeholder = source.ownerDocument.createElement('option');
      placeholder.value = '';
      placeholder.textContent = tr(loading ? 'loading' : 'noSelection');
      options.append(placeholder);
    }
    for (const item of sources) {
      if (!groups.has(item.kind)) {
        const group = source.ownerDocument.createElement('optgroup');
        group.label = tr(item.kind);
        groups.set(item.kind, group);
        options.append(group);
      }
      const option = source.ownerDocument.createElement('option');
      option.value = item.id;
      const title = item.title || tr('unnamedMonitor');
      const dimensions = item.width && item.height ? ` · ${item.width} × ${item.height}` : '';
      option.textContent = title + dimensions;
      groups.get(item.kind).append(option);
    }
    if (groups.has('monitor')) {
      const region = source.ownerDocument.createElement('option');
      region.value = 'region';
      region.textContent = tr('region');
      options.append(region);
    }
    source.replaceChildren(options);
    if (sources.some(item => item.id === selected) || (selected === 'region' && groups.has('monitor'))) {
      source.value = selected;
    }
  }

  function showMessage(element, key) {
    element.hidden = !key;
    text(element, key ? tr(key) : '');
  }

  function renderMarkers(markers, recording) {
    find('mark').disabled = !recording;
    markerList.hidden = markers.length === 0;
    text(find('marker-count'), markers.length
      ? tr('markerCount').replace('{count}', String(markers.length))
      : tr(recording ? 'markerEmptyLive' : 'markerEmpty'));
    const label = tr('markerLabel');
    if (label === markerLabel && markers.length === renderedMarkers.length
      && markers.every((time, index) => time === renderedMarkers[index])) return;
    const document = markerList.ownerDocument;
    const rows = markers.map((time, index) => {
      const row = document.createElement('li');
      const name = document.createElement('span');
      const timestamp = document.createElement('time');
      name.textContent = label.replace('{number}', String(index + 1));
      timestamp.dateTime = `PT${time / 1000}S`;
      timestamp.textContent = `${clock(time)}.${String(time % 1000).padStart(3, '0')}`;
      row.append(name, timestamp);
      return row;
    });
    markerList.replaceChildren(...rows.reverse());
    markerList.scrollTop = 0;
    renderedMarkers = markers;
    markerLabel = label;
  }

  function render() {
    const active = activePhases.has(status.phase);
    const saving = status.phase === 'saving';
    const paused = status.phase === 'paused';
    const available = isTauri && !['unsupported', 'unavailable'].includes(sourceError);
    const selectingRegion = source.value === 'region';
    const configuring = available && !busy && !active && !countdownEnd;
    const hasSource = source.value && (!selectingRegion || status.region);
    source.disabled = !configuring || loading || !sources.length;
    find('refresh').disabled = !configuring || loading;
    find('choose').disabled = !configuring;
    find('audio').disabled = !configuring;
    find('options').disabled = !configuring;
    quality.disabled = rate.disabled = !configuring;
    find('cursor').disabled = !find('show-cursor').checked;
    const { hideMainOnStart, minimizeMainOnStart } = mainWindowOptions();
    showMessage(find('main-hint'), hideMainOnStart
      ? (minimizeMainOnStart ? 'mainHiddenBoth' : 'mainHidden')
      : (minimizeMainOnStart ? 'mainMinimized' : ''));
    const appAudioAvailable = source.value.startsWith('window:') && systemSound.checked;
    find('application-field').hidden = !appAudioAvailable;
    const applicationAudio = appAudioAvailable && find('application-audio').checked;
    find('profiles').disabled = !configuring;
    find('profile-start').disabled = find('profile-remove').disabled = !profiles.selected;
    const validLimits = limitInputs.every(input => input.validity.valid);
    renderHiddenSettings(active, validLimits);
    find('profile-save').disabled = !hasSource || !path || !find('profile-name').value.trim() || !validLimits;
    const annotate = find('annotate');
    annotate.hidden = status.phase !== 'recording';
    annotate.disabled = busy;
    annotate.setAttribute('aria-pressed', String(Boolean(status.annotation && status.annotation !== 'off')));
    text(annotate, tr('annotate'));
    showMessage(find('annotation-hint'), {
      arrow: 'annotationArrow', ellipse: 'annotationEllipse',
      rectangle: 'annotationRectangle', pointer: 'annotationPointerToolbar',
      move: 'annotationMoveHint', eraser: 'annotationEraserHint'
    }[status.annotation] || '');
    find('camera-control').hidden = active ? !status.cameraConfigured : !find('camera').checked;
    find('camera-toggle').hidden = !active || !status.cameraConfigured;
    find('camera-toggle').textContent = tr(status.cameraVisible ? 'cameraHide' : 'cameraShow');
    find('preview-source').disabled = !configuring || loading || !hasSource;
    find('region').hidden = !selectingRegion;
    find('pick-region').disabled = !configuring || loading;
    text(find('region-size'), status.region ? `${status.region.width} × ${status.region.height}` : tr('noRegion'));
    find('start').disabled = !configuring || loading || !hasSource || !path || !validLimits;
    find('start').hidden = active || Boolean(countdownEnd);
    find('preference').hidden = !isTauri || active || Boolean(countdownEnd);
    const historyTab = tabs.find(button => button.dataset.recTab === 'history');
    const kind = selectingRegion ? 'region' : sources.find(item => item.id === source.value)?.kind;
    for (const button of kinds) {
      const requested = button.dataset.recKind;
      button.disabled = source.disabled || !sources.some(item => item.kind === (requested === 'region' ? 'monitor' : requested));
      button.setAttribute('aria-pressed', String(requested === kind));
    }
    if (isTauri && openScope && float.checked && find('review-panel').hidden && !active) {
      const countdown = countdownEnd ? Math.max(1, Math.ceil((countdownEnd - Date.now()) / 1000)) : 0;
      const canStart = !find('start').disabled && !overlay.inert;
      const availability = `${canStart}:${countdown}`;
      if (toolbarAvailability !== availability) {
        toolbarAvailability = availability;
        sendToolbar('toolbarAvailability', { canStart, countdown });
      }
    }
    pauseToggle.disabled = busy;
    showMessage(pauseToggle, paused ? 'resume' : status.phase === 'recording' ? 'pause' : '');
    find('stop').disabled = busy || saving;
    showMessage(find('stop'), countdownEnd ? 'cancelCountdown' : active ? (saving ? 'saving' : 'stop') : '');
    find('tray-hint').hidden = !active || saving;
    const toolbarButton = find('show-toolbar');
    toolbarButton.hidden = !isTauri || (status.phase !== 'recording' && !paused);
    toolbarButton.disabled = busy;
    find('indicator').classList.toggle('is-recording', status.phase === 'recording');
    text(phase, tr(countdownEnd ? 'countdown' : status.phase));
    text(find('clock'), countdownEnd ? String(Math.max(1, Math.ceil((countdownEnd - Date.now()) / 1000))) : clock(status.elapsedMs));
    text(find('output'), path ? displayFilesystemPath(path) : tr('noPath'));
    find('output').title = path ? displayFilesystemPath(path) : '';
    renderRates();
    text(find('format'), videoOutputLabel(outputFormat(), hasAudio(), tr('outputNoAudio')) + ' · ' + rate.value + ' FPS');
    renderSizeEstimate();
    find('postprocess').hidden = !needsEncoding();
    showMessage(find('disk'), (active ? status.lowSpace : diskLow) ? 'lowSpace' : '');
    find('microphone-field').hidden = !microphone.checked;
    find('tracks-field').hidden = !(systemSound.checked && microphone.checked);
    for (const [index, name, enabled] of [[0, 'system-level', systemSound.checked && !applicationAudio], [1, 'microphone-level', microphone.checked]]) {
      const meter = find(name);
      meter.hidden = !enabled || active;
      meter.value = levels[index] ?? 0;
      meter.setAttribute('aria-label', tr(index ? 'microphoneLevel' : 'systemLevel'));
    }
    showMessage(find('audio-warning'), !active && levels.some((level, index) => level === null &&
      (index ? microphone.checked : systemSound.checked)) ? 'audioMeterUnavailable' : '');
    const saved = status.phase === 'saved' && Boolean(status.path);
    find('play').hidden = !saved;
    find('review').hidden = !saved;
    renderMarkers(!countdownEnd && (active || saved) ? status.markers ?? [] : [],
      status.phase === 'recording');
    const retryableRecoveryReads = recoveryReadsToRetry();
    const hasRecoveryError = retryableRecoveryReads.length > 0;
    find('recoveries').hidden = active || !(hasRecoveryError || Object.values(recoveryReads).some(read => read.items.length));
    for (const [action, key] of [['recoveries', 'recoveryListReadFailed'], ['interruptions', 'interruptionListReadFailed']]) {
      showMessage(find(`${action}-error`), recoveryReads[action].failed ? key : '');
    }
    showMessage(find('recovery-action-error'), recoveryActionError);
    const retryRecoveryRead = find('retry-recovery-read');
    if (!hasRecoveryError && retryRecoveryRead === overlay.ownerDocument.activeElement) {
      (find('recoveries').hidden ? find('start') : find('recovery-title')).focus();
    }
    const recoveryOnly = !layout.visible('history');
    historyTab.hidden = !isTauri || (recoveryOnly && find('recoveries').hidden);
    text(historyTab, tr(recoveryOnly ? 'recoveryTab' : 'history'));
    if (tab === 'history' && historyTab.hidden) selectTab('settings');
    retryRecoveryRead.hidden = !hasRecoveryError;
    retryRecoveryRead.setAttribute('aria-disabled', String(retryableRecoveryReads.every(action => recoveryReads[action].loading)));
    find('reveal').hidden = !saved;
    find('play').disabled = busy;
    find('reveal').disabled = busy;
    const savedPath = find('saved-path');
    savedPath.hidden = !saved;
    savedPath.title = saved ? displayFilesystemPath(status.path) : '';
    text(savedPath, savedPath.title.split(/[\\/]/).at(-1));
    showMessage(find('source-error'), isTauri ? sourceError : 'desktopOnly');
    const volumeCount = find('volume-count');
    volumeCount.hidden = !saved || (status.volumeCount ?? 0) <= 1;
    text(volumeCount, volumeCount.hidden ? '' : tr('volumesSaved').replace('{count}', status.volumeCount));
    const liveHealth = status.audioDisconnected || (status.videoStalled ? 'videoSamplesStalled' : '');
    showMessage(find('health'), active ? liveHealth : '');
    const failure = actionError || status.error || checks.find(check => check.blocking && check.error)?.error;
    const hiddenFailure = (!layout.visible('source') && sourceError)
      || (!layout.visible('history') && status.historyWriteFailed && 'historyWriteFailed');
    const previousMessage = find('message').textContent;
    showMessage(find('message'), actionError || status.error || (status.toolbarExclusionFailed ? 'toolbarExclusionFailed' : hiddenFailure));
    if (!find('message').hidden && previousMessage !== find('message').textContent && find('review-panel').hidden) {
      find('message').scrollIntoView({ block: 'nearest' });
    }
    const microphoneFailed = ['microphoneFailed', 'audioFailed', 'audioInterrupted'].includes(failure)
      && microphone.checked;
    find('fix-microphone').hidden = find('disable-microphone').hidden = !configuring || !microphoneFailed;
    const outputFailure = actionError || checks.find(check => check.key === 'directory' && check.blocking)?.error
      || (!saved ? status.error : null);
    find('fix-output').hidden = !configuring || !['invalidPath', 'fileExists', 'saveFailed', 'diskSpaceFailed', 'lowSpaceStopped'].includes(outputFailure);
    find('retry-save').hidden = !saved || status.error !== 'savedTemporary';
    find('retry-save').disabled = busy;
    find('preflight').disabled = find('start').disabled;
    find('diagnosis').hidden = !validCaptureOperation(reportOperation());
    renderCaptureChecks(find('checks'), checks, tr);
  }

  async function refreshSources() {
    if (!isTauri || loading || !openScope) return;
    const owner = openScope;
    clearPreview();
    loading = true;
    sourceError = '';
    refreshOptions();
    render();
    try {
      const result = await call('sources');
      if (!isCurrent(owner)) return;
      sources = result;
      if (!sources.length) sourceError = 'noSources';
    } catch (error) {
      if (!isCurrent(owner)) return;
      sources = [];
      sourceError = ['unsupported', 'unavailable'].includes(error) ? error : 'sourcesFailed';
    } finally {
      if (isCurrent(owner)) {
        loading = false;
        refreshOptions();
        render();
      }
    }
  }

  async function poll() {
    if (!isTauri || polling || busy || !openScope) return;
    const owner = openScope;
    polling = true;
    const token = revision;
    try {
      const current = await call('status');
      if (token === revision && isCurrent(owner)) {
        updateStatus(current);
        render();
      }
    } catch {
      // A later poll can recover from a transient IPC failure.
    } finally {
      if (isCurrent(owner)) polling = false;
    }
  }

  function renderDevices() {
    const select = find('microphone-device');
    const current = select.value;
    const options = [{ id: '', name: tr('defaultMicrophone') }, ...devices].map(({ id, name }) => {
      const option = overlay.ownerDocument.createElement('option');
      option.value = id;
      option.textContent = name;
      return option;
    });
    select.replaceChildren(...options);
    if (options.some(option => option.value === current)) select.value = current;
  }

  async function loadDevices() {
    const owner = openScope;
    try {
      const result = await call('audioDevices');
      if (isCurrent(owner)) devices = result;
    } catch { if (isCurrent(owner)) devices = []; }
    if (isCurrent(owner)) renderDevices();
  }

  async function pollLevels() {
    if (!openScope || metering || busy || countdownEnd || activePhases.has(status.phase) || (!systemSound.checked && !microphone.checked)) return;
    metering = true;
    const owner = openScope;
    const token = revision;
    const audioToken = audioRevision;
    const device = find('microphone-device').value;
    const current = () => isCurrent(owner) && token === revision && audioToken === audioRevision;
    try {
      const result = await call('audioLevels', { systemSound: systemSound.checked, microphone: microphone.checked, microphoneId: device || null });
      if (current()) levels = result;
    } catch {
      if (current()) levels = [null, null];
    } finally {
      if (isCurrent(owner)) {
        metering = false;
        render();
      }
    }
  }

  function clearPreview() {
    video.hide();
  }

  async function previewSource() {
    if (busy || find('preview-source').disabled) return;
    if (!find('source-image').hidden) {
      clearPreview();
      return;
    }
    busy = true;
    clearPreview();
    actionError = '';
    const owner = openScope;
    render();
    try {
      const preview = await call('previewSource', { source: source.value });
      if (!isCurrent(owner)) return;
      video.preview(preview);
      find('source-stage').scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (isCurrent(owner)) actionError = error === 'maskGeometryChanged' ? error : 'previewFailed';
    } finally { busy = false; if (openScope) render(); }
  }

  function renderProfiles() {
    const select = find('profile-list');
    const entries = [{ id: '', name: tr('noProfile') }, ...profiles.items];
    select.replaceChildren(...entries.map(({ id, name }) => {
      const option = overlay.ownerDocument.createElement('option');
      option.value = id;
      option.textContent = name;
      return option;
    }));
    select.value = profiles.selected || '';
    render();
  }

  async function profileAction(action, fields) {
    if (busy || !openScope) return;
    const owner = openScope;
    const token = ++profilesRevision;
    busy = true;
    actionError = '';
    render();
    try {
      const result = await call(action, fields);
      if (!isCurrent(owner) || token !== profilesRevision) return;
      profiles = result;
      if (action === 'saveProfile') find('profile-name').value = '';
    } catch (error) {
      if (isCurrent(owner) && token === profilesRevision) actionError = typeof error === 'string' ? error : 'profilesFailed';
    } finally {
      busy = false;
      if (isCurrent(owner) && token === profilesRevision) renderProfiles();
      else if (openScope) render();
    }
  }

  async function loadProfiles() {
    const owner = openScope;
    const token = ++profilesRevision;
    try {
      const result = await call('profiles');
      if (!isCurrent(owner) || token !== profilesRevision) return;
      profiles = result;
      renderProfiles();
    } catch { /* Existing profiles remain available when a refresh fails. */ }
  }

  function recoveryReadsToRetry() {
    return Object.keys(recoveryReads).filter(action =>
      recoveryReads[action].failed || (action === 'recoveries'
        && recoveryReads.recoveries.items.some(job => job.sourceUnavailable))
    );
  }

  async function loadRecoveries(actions = Object.keys(recoveryReads)) {
    const owner = openScope;
    if (!isTauri || !isCurrent(owner)) return;
    const reads = actions.map(async action => {
      const read = recoveryReads[action];
      const version = ++read.version;
      const current = () => isCurrent(owner) && version === read.version;
      read.loading = true;
      try {
        const items = await call(action);
        if (current()) {
          if (!Array.isArray(items)) throw new TypeError('Invalid recording recovery response');
          read.items = action === 'interruptions' ? items.filter(validCaptureOperation) : items;
          read.failed = false;
        }
      } catch {
        if (current()) read.failed = true;
      } finally {
        if (current()) {
          read.loading = false;
          renderRecoveries();
        }
      }
    });
    renderRecoveries();
    await Promise.all(reads);
  }

  function renderRecoveries() {
    const { recoveries, interruptions } = recoveryReads;
    const list = find('recovery-list');
    list.replaceChildren(...recoveries.items.map(job => {
      const row = overlay.ownerDocument.createElement('li');
      const name = overlay.ownerDocument.createElement('span');
      const recover = overlay.ownerDocument.createElement('button');
      const actions = overlay.ownerDocument.createElement('div');
      const pendingSave = job.kind === 'pending-save';
      name.className = 'screen-recording-history-file';
      name.textContent = job.name;
      if (pendingSave) {
        const label = overlay.ownerDocument.createElement('small');
        label.className = 'screen-recording-meta';
        label.textContent = tr('pendingSave');
        name.append(label);
      }
      recover.type = 'button';
      recover.disabled = Boolean(job.sourceUnavailable);
      recover.textContent = tr(pendingSave ? 'resaveRecording' : 'recover');
      recover.dataset.recoveryId = job.id;
      const saveAs = overlay.ownerDocument.createElement('button');
      saveAs.type = 'button';
      saveAs.disabled = Boolean(job.sourceUnavailable);
      saveAs.textContent = tr(pendingSave ? 'saveRecordingAs' : 'recoverTo');
      saveAs.dataset.recoveryId = job.id;
      saveAs.dataset.recoverySaveAs = 'true';
      actions.className = 'screen-recording-actions';
      actions.append(recover, saveAs);
      if (validCaptureOperation(job.operationId)) actions.append(diagnosticButton(job.operationId));
      if (job.sourceUnavailable) {
        const warning = overlay.ownerDocument.createElement('small');
        warning.className = 'screen-recording-meta';
        warning.setAttribute('role', 'status');
        warning.textContent = tr('recoverySourceUnavailable');
        name.append(warning);
      }
      row.append(name, actions);
      return row;
    }));
    const missing = interruptions.items.filter(id => !recoveries.items.some(job => job.operationId === id));
    find('interruption-list').replaceChildren(...missing.map(id => {
      const row = overlay.ownerDocument.createElement('li');
      const message = overlay.ownerDocument.createElement('span');
      message.textContent = recoveries.failed || recoveries.loading
        ? tr('interruptionPartsUnknown') : t('captureDiagnostics.noParts');
      const dismiss = overlay.ownerDocument.createElement('button');
      dismiss.type = 'button';
      dismiss.textContent = t('captureDiagnostics.dismiss');
      dismiss.addEventListener('click', async () => {
        const owner = openScope;
        dismiss.disabled = true;
        recoveryActionError = '';
        render();
        try {
          await call('acknowledgeInterruption', { operationId: id });
          if (isCurrent(owner)) {
            interruptions.items = interruptions.items.filter(item => item !== id);
            await loadRecoveries();
          }
        } catch {
          if (isCurrent(owner)) { recoveryActionError = 'interruptionDismissFailed'; render(); }
        }
        finally { dismiss.disabled = false; }
      });
      row.append(message, diagnosticButton(id), dismiss);
      return row;
    }));
    render();
  }

  function diagnosticButton(id) {
    const button = overlay.ownerDocument.createElement('button');
    button.type = 'button';
    button.textContent = t('captureDiagnostics.open');
    button.addEventListener('click', () => void showCaptureReport(id, { recording: true }));
    return button;
  }

  async function run(action, fields) {
    if (busy || !openScope) return;
    const owner = openScope;
    busy = true;
    revision += 1;
    actionError = '';
    render();
    try {
      const current = await call(action, fields);
      if (isCurrent(owner)) updateStatus(current, action);
    } catch (error) {
      if (isCurrent(owner)) {
        if (validCaptureOperation(fields?.operationId)) diagnosticId = fields.operationId;
        actionError = typeof error === 'string' && /^[a-zA-Z]+$/.test(error) ? error : 'captureFailed';
      }
    } finally {
      busy = false;
      if (openScope) {
        render();
        if (!isCurrent(owner)) void poll();
      }
    }
  }

  async function choose() {
    if (busy || !openScope) return;
    const owner = openScope;
    busy = true;
    actionError = '';
    render();
    try {
      const dialog = await loadTauriDialog();
      if (!isCurrent(owner)) return;
      const extension = container.value;
      const name = defaultFilename(extension);
      const defaultPath = path || await call('defaultVideoPath', { name }).catch(() => name) || name;
      if (!isCurrent(owner)) return;
      const selected = await dialog.save({ defaultPath, filters: videoSaveFilters(extension) });
      if (!isCurrent(owner)) return;
      if (selected) {
        const selectedExtension = videoExtension(selected);
        if (selectedExtension && selectedExtension !== extension) {
          actionError = 'invalidVideoOutput';
          return;
        }
        pathRevision++;
        customPath = true;
        path = selectedExtension ? selected : `${selected}.${extension}`;
        diskLow = false;
        try {
          const disk = await call('diskSpace', { path });
          if (isCurrent(owner)) diskLow = Boolean(disk.low);
          if (isCurrent(owner)) {
            checks = [];
            return true;
          }
        } catch (error) {
          if (isCurrent(owner)) actionError = typeof error === 'string' ? error : 'diskSpaceFailed';
        }
      }
    } catch {
      if (isCurrent(owner)) actionError = 'saveFailed';
    } finally {
      busy = false;
      if (openScope) render();
    }
  }

  async function alternateSavePath(owner, original, suggested) {
    const extension = videoExtension(original);
    if (!extension) throw 'invalidVideoOutput';
    const dialog = await loadTauriDialog();
    if (!isCurrent(owner)) return null;
    const name = suggested ?? defaultFilename(extension);
    const defaultPath = await call('defaultVideoPath', { name }).catch(() => name) || name;
    if (!isCurrent(owner)) return null;
    const selected = await dialog.save({ defaultPath, filters: videoSaveFilters(extension) });
    if (!selected) return null;
    const selectedExtension = videoExtension(selected);
    if (selectedExtension && selectedExtension !== extension) throw 'invalidVideoOutput';
    return selectedExtension ? selected : `${selected}.${extension}`;
  }

  async function saveCompletedRecording() {
    if (busy || !openScope || status.error !== 'savedTemporary') return;
    const owner = openScope;
    const operationId = status.operationId;
    busy = true;
    revision++;
    render();
    try {
      const destination = await alternateSavePath(owner, status.path);
      if (!destination || !isCurrent(owner)) return;
      actionError = '';
      const current = await call('retrySave', { path: destination });
      if (isCurrent(owner)) updateStatus(current, 'retrySave');
    } catch (error) {
      if (isCurrent(owner)) {
        diagnosticId = operationId;
        actionError = typeof error === 'string' && /^[a-zA-Z]+$/.test(error) ? error : 'saveFailed';
      }
    } finally {
      busy = false;
      if (openScope) render();
    }
  }

  function cancelCountdown() {
    clearInterval(countdownTimer);
    countdownEnd = 0;
    render();
  }

  async function runPreflight(fields, showResults) {
    const owner = openScope;
    busy = true;
    checks = [];
    diagnosticId = null;
    actionError = '';
    render();
    try {
      const result = await call('preflight', { ...fields, testEncoder: true });
      if (!isCurrent(owner)) return false;
      const items = Array.isArray(result?.checks) ? result.checks : [];
      const failed = items.find(item => item.error && item.blocking);
      if (showResults || items.some(item => item.error)) {
        checks = items;
        diagnosticId = result?.operationId ?? fields.operationId;
      }
      if (failed && !showResults) actionError = failed.error;
      return !failed;
    } catch {
      if (isCurrent(owner)) {
        actionError = 'captureFailed';
        diagnosticId = fields.operationId;
      }
      return false;
    } finally {
      busy = false;
      if (openScope) render();
    }
  }

  async function startRecording() {
    if (!openScope || find('start').disabled) return;
    const owner = openScope;
    const separateTracks = separateTracksSelected();
    const recoverable = find('recovery').checked;
    const splitting = Number(find('split-mb').value) > 0;
    if ((separateTracks || recoverable || splitting || needsEncoding()) && ensureFfmpegAvailable) {
      busy = true;
      render();
      let available;
      try { available = await ensureFfmpegAvailable(); }
      catch { available = false; }
      finally { busy = false; if (openScope) render(); }
      if (!isCurrent(owner)) return;
      if (!available) {
        if (showDependencyGate) showDependencyGate({
          openFn: () => { if (isCurrent(owner)) return startRecording(); }, needsFfmpeg: true
        });
        else { actionError = 'needsFfmpeg'; render(); }
        return;
      }
    }
    const fields = { ...settings(), operationId: newCaptureOperation() };
    if (!await runPreflight(fields, false) || !isCurrent(owner)) return;
    clearPreview();
    const delay = Number(find('countdown').value);
    if (!delay) return run('start', fields);
    actionError = '';
    countdownEnd = Date.now() + delay * 1000;
    render();
    find('stop').focus();
    countdownTimer = setInterval(() => {
      if (Date.now() < countdownEnd) { render(); return; }
      cancelCountdown();
      void run('start', fields);
    }, 100);
  }

  const limitInputs = [find('stop-minutes'), find('split-mb')];

  function mainWindowOptions() {
    return {
      hideMainOnStart: find('hide-main').checked,
      minimizeMainOnStart: find('minimize-main').checked,
      showMainOnFinish: find('show-main').checked
    };
  }

  function settings() {
    const visuals = video.options();
    return {
      source: source.value,
      path,
      audio: { systemSound: systemSound.checked, microphone: microphone.checked },
      options: {
        microphoneId: find('microphone-device').value || null,
        quality: quality.value,
        frameRate: Number(rate.value),
        output: outputFormat(),
        cursor: find('show-cursor').checked ? find('cursor').value : 'hide',
        separateTracks: separateTracksSelected(),
        recoverable: find('recovery').checked,
        ...mainWindowOptions(),
        includeToolbar: find('include-toolbar').checked,
        stopAfterSeconds: Number(find('stop-minutes').value) * 60,
        splitSizeMb: Number(find('split-mb').value),
        applicationAudio: source.value.startsWith('window:') && find('application-audio').checked,
        masks: visuals.masks,
        maskSize: visuals.maskSize,
        camera: find('camera').checked ? visuals.camera : null
      }
    };
  }

  function saveOutputPreferences() {
    try {
      storage.localStorage.setItem(outputPreferencesKey, JSON.stringify({
        ...outputFormat(), quality: quality.value, frameRate: preferredRate,
        ...mainWindowOptions(),
        includeToolbar: find('include-toolbar').checked,
        showCursor: find('show-cursor').checked, cursorStyle: find('cursor').value
      }));
    } catch {
      // Recording remains available when preference storage is inaccessible.
    }
  }

  let savedOutput;
  try { savedOutput = JSON.parse(storage.localStorage.getItem(outputPreferencesKey)); } catch {}
  if (Array.from(container.options).some(option => option.value === savedOutput?.container)) {
    container.value = savedOutput.container;
  }
  if (Array.from(quality.options).some(option => option.value === savedOutput?.quality)) {
    quality.value = savedOutput.quality;
  }
  if (Number.isInteger(savedOutput?.frameRate)) preferredRate = savedOutput.frameRate;
  scope.event(rate, 'change', () => {
    preferredRate = Number(rate.value);
    checks = [];
    actionError = '';
    saveOutputPreferences();
    render();
  });
  find('hide-main').checked = savedOutput?.hideMainOnStart !== false;
  find('minimize-main').checked = savedOutput?.minimizeMainOnStart !== false;
  find('show-main').checked = savedOutput?.showMainOnFinish !== false;
  find('include-toolbar').checked = savedOutput?.includeToolbar !== false;
  find('show-cursor').checked = savedOutput?.showCursor !== false;
  if (['highlight', 'ring'].includes(savedOutput?.cursorStyle)) find('cursor').value = savedOutput.cursorStyle;
  for (const key of ['hide-main', 'minimize-main', 'show-main', 'include-toolbar', 'show-cursor', 'cursor']) {
    scope.event(find(key), 'change', () => { saveOutputPreferences(); render(); });
  }
  let lastContainer = container.value;
  scope.use(bindVideoOutput(container, codec, () => {
    saveOutputPreferences();
    if (lastContainer === container.value) {
      render();
      return;
    }
    lastContainer = container.value;
    if (customPath && path) {
      const suffix = videoExtension(path);
      path = suffix ? path.slice(0, -suffix.length) + container.value : path + '.' + container.value;
    } else {
      path = '';
      void refreshDefaultPath();
    }
    render();
  }));
  if (Array.from(codec.options).some(option => option.value === savedOutput?.codec)) {
    codec.value = savedOutput.codec;
  }
  scope.event(quality, 'change', () => { saveOutputPreferences(); render(); });
  scope.event(tracks, 'change', render);
  for (const input of limitInputs) scope.event(input, 'input', render);
  scope.event(find('refresh'), 'click', refreshSources);
  scope.event(source, 'change', () => { checks = []; video.reset(); render(); void refreshRates(); });
  scope.event(find('preview-source'), 'click', previewSource);
  for (const input of [systemSound, microphone, find('microphone-device')]) {
    scope.event(input, 'change', () => { audioRevision++; levels = []; render(); void pollLevels(); });
  }
  scope.event(find('choose'), 'click', choose);
  scope.event(find('pick-region'), 'click', () => { video.reset(); void run('pickRegion').then(refreshRates); });
  scope.event(find('start'), 'click', startRecording);
  scope.event(overlay.querySelector('[data-open-recording-shortcuts]'), 'click', event => {
    void openShortcutSettings?.('recording', event.currentTarget);
  });
  scope.event(find('stop'), 'click', () => countdownEnd ? cancelCountdown() : run('stop'));
  scope.event(find('mark'), 'click', () => run('mark'));
  scope.event(find('annotate'), 'click', () => run('cycleAnnotation'));
  scope.event(find('show-toolbar'), 'click', () => run('showToolbar'));
  scope.event(find('camera-toggle'), 'click', () => run('toggleCamera'));
  scope.event(find('camera'), 'change', render);
  scope.event(find('application-audio'), 'change', render);
  scope.event(find('profile-name'), 'input', render);
  scope.event(find('profile-list'), 'change', event => profileAction('selectProfile', { id: event.target.value }));
  scope.event(find('profile-save'), 'click', () => profileAction('saveProfile', { ...settings(), name: find('profile-name').value }));
  scope.event(find('profile-remove'), 'click', () => profileAction('deleteProfile', { id: profiles.selected }));
  scope.event(find('profile-start'), 'click', () => run('startProfile', { id: profiles.selected }));
  scope.event(find('preflight'), 'click', () => void runPreflight({ ...settings(), operationId: newCaptureOperation() }, true));
  scope.event(find('diagnosis'), 'click', () => void showCaptureReport(reportOperation(), { recording: true }));
  scope.event(find('fix-microphone'), 'click', async () => {
    const owner = openScope;
    await loadDevices();
    if (isCurrent(owner)) {
      selectTab('settings');
      layout.reveal('audio');
      find('microphone-device').focus();
    }
  });
  scope.event(find('fix-limits'), 'click', () => {
    selectTab('advanced');
    layout.reveal('limits');
    limitInputs.find(input => !input.validity.valid)?.focus();
  });
  scope.event(find('disable-microphone'), 'click', () => {
    microphone.checked = false;
    audioRevision++;
    levels = [];
    render();
    void startRecording();
  });
  scope.event(find('fix-output'), 'click', async () => { if (await choose()) void startRecording(); });
  scope.event(find('retry-save'), 'click', saveCompletedRecording);
  scope.event(pauseToggle, 'click', () => run(status.phase === 'paused' ? 'resume' : 'pause'));
  scope.event(find('play'), 'click', () => run('play'));
  scope.event(find('review'), 'click', event => { void review.open(null, event.currentTarget); });
  scope.event(find('reveal'), 'click', () => openOutputFolder(status.path));
  scope.event(find('retry-recovery-read'), 'click', () => {
    const actions = recoveryReadsToRetry().filter(action => !recoveryReads[action].loading);
    if (actions.length) void loadRecoveries(actions);
  });
  scope.event(find('recovery-list'), 'click', async event => {
    const button = event.target.closest('[data-recovery-id]');
    if (!button || busy || !openScope) return;
    const job = recoveryReads.recoveries.items.find(job => job.id === button.dataset.recoveryId);
    if (!job || job.sourceUnavailable) return;
    const owner = openScope;
    busy = true;
    button.disabled = true;
    recoveryActionError = '';
    render();
    try {
      const destination = button.dataset.recoverySaveAs ? await alternateSavePath(owner, job.name, job.name) : null;
      if (!isCurrent(owner) || (button.dataset.recoverySaveAs && !destination)) return;
      const recovered = await call('recover', {
        id: job.id,
        ...(destination ? { path: destination } : {}),
        ...(job.operationId ? { operationId: job.operationId } : {}),
      });
      if (!isCurrent(owner)) return;
      if (recovered?.partial) {
        recoveryActionError = 'recoveryPartial';
      } else {
        recoveryReads.recoveries.items = recoveryReads.recoveries.items.filter(item => item.id !== job.id);
        if (job.operationId) recoveryReads.interruptions.items = recoveryReads.interruptions.items.filter(id => id !== job.operationId);
      }
      await Promise.all([loadRecoveries(), history?.load()]);
    } catch (error) {
      if (isCurrent(owner)) {
        diagnosticId = job.operationId ?? null;
        const fallback = job.kind === 'pending-save' ? 'saveFailed' : 'recoveryFailed';
        recoveryActionError = typeof error === 'string' && /^[a-zA-Z]+$/.test(error) ? error : fallback;
        if (recoveryActionError === 'recoverySourceUnavailable') {
          recoveryReads.recoveries.items = recoveryReads.recoveries.items.map(item =>
            item.id === job.id ? { ...item, sourceUnavailable: true } : item
          );
          recoveryActionError = '';
          renderRecoveries();
          find('retry-recovery-read').focus();
        }
      }
    } finally { button.disabled = false; busy = false; if (openScope) render(); }
  });
  scope.use(onLangChange(() => {
    refreshOptions(); renderDevices(); renderRecoveries(); renderProfiles(); history?.render(); review.render();
  }));

  function leaveReview(event) {
    if (!openScope || overlay.inert || find('review-panel').hidden || find('player').classList.contains('rec-fullscreen')) return;
    if (event.key === 'Escape' && find('discard').open) {
      event.preventDefault();
      event.stopImmediatePropagation();
      find('discard').close('stay');
      return;
    }
    if (event.type === 'click' ? !overlay.contains(event.target.closest?.('[data-tool-close]') ?? null)
      : event.key !== 'Escape' || event.defaultPrevented || overlay.ownerDocument.querySelector('dialog[open]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    review.requestClose();
  }

  function open() {
    if (openScope || scope.disposed) return;
    openScope = createLifecycleScope();
    openScope.event(storage, 'click', leaveReview, true);
    openScope.event(storage, 'keydown', leaveReview, true);
    selectTab('settings');
    recoveryActionError = '';
    overlay.classList.add('visible');
    overlay.inert = false;
    overlay.setAttribute('aria-hidden', 'false');
    overlay.ownerDocument.dispatchEvent(new CustomEvent('toolknit:recording-opened'));
    applyTranslations();
    refreshIcons();
    if (isTauri) openToolbar(openScope);
    refreshOptions();
    render();
    void refreshSources();
    void poll();
    void history?.load();
    if (isTauri) {
      if (!customPath && !activePhases.has(status.phase)) void refreshDefaultPath();
      void loadDevices();
      void loadRecoveries();
      void loadProfiles();
      openScope.interval(poll, 400);
      openScope.interval(refreshRates, 2500);
      openScope.event(storage, 'focus', refreshRates);
      openScope.event(overlay.ownerDocument, 'visibilitychange', refreshRates);
      openScope.interval(pollLevels, 170);
    }
  }

  async function openRecovery() {
    const owner = openScope;
    await loadRecoveries();
    const section = find('recoveries');
    if (isCurrent(owner) && !section.hidden) {
      selectTab('history');
      section.scrollIntoView({ block: 'nearest' });
      section.querySelector('button:not([hidden])')?.focus({ preventScroll: true });
    }
  }

  function close() {
    layout.close();
    openScope?.dispose();
    openScope = null;
    followingRecording = false;
    probing = null;
    loading = polling = metering = false;
    levels = [];
    history?.close();
    pathRevision++;
    cancelCountdown();
    clearPreview();
    review.close();
    revision += 1;
    moveFocusOutOfHiddenRegion(overlay);
    overlay.inert = true;
    overlay.setAttribute('aria-hidden', 'true');
    overlay.classList.remove('visible');
  }

  return { open, openRecovery, close, dispose() { close(); scope.dispose(); } };
}
