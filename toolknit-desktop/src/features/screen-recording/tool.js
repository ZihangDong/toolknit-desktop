import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { applyTranslations } from '../../i18n.js';
import { loadTauriDialog, tauriCorePromise } from '../../platform/tauri-runtime.js';
import { moveFocusOutOfHiddenRegion } from '../../shared/tool-page-shell.js';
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
  let revision = 0;
  let countdownEnd = 0;
  let countdownTimer = 0;
  let devices = [];
  let levels = [];
  let metering = false;
  let diskLow = false;
  let recoveries = [];
  let profiles = { items: [], selected: null };
  let renderedMarkers = [];
  let markerLabel = '';

  async function call(action, fields = {}) {
    const { invoke } = await tauriCorePromise;
    return invoke('screen_recording', { request: { action, ...fields } });
  }

  const outputFormat = () => videoOutput(container, codec);
  const needsEncoding = () => container.value !== 'mp4' || codec.value !== 'h264';

  function renderSizeEstimate() {
    const estimate = recordingSizeEstimate({
      codec: codec.value,
      quality: quality.value,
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
    find, call, scope, tr, clock, openLazyTool, ensureFfmpegAvailable, showDependencyGate,
    onSaved: () => history?.load()
  });
  const history = isTauri ? createRecordingHistory({
    element: find('history'), call, t, getLang, clock, displayFilesystemPath, scope, onReview: review.open
  }) : null;
  find('history').hidden = !history;

  function updateStatus(current) {
    const justSaved = current.phase === 'saved' && (status.phase !== 'saved' || current.path !== status.path);
    const justFailed = current.phase === 'failed' && status.phase !== 'failed';
    status = current;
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
      }
    }
    if (justFailed && openScope) {
      void loadRecoveries();
    }
  }

  function text(element, value) {
    if (element.textContent !== value) element.textContent = value;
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
    const appAudioAvailable = source.value.startsWith('window:') && systemSound.checked;
    find('application-field').hidden = !appAudioAvailable;
    const applicationAudio = appAudioAvailable && find('application-audio').checked;
    find('profiles').disabled = !configuring;
    find('profile-start').disabled = find('profile-remove').disabled = !profiles.selected;
    const validLimits = limitInputs.every(input => input.validity.valid);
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
    text(find('format'), videoOutputLabel(outputFormat(), hasAudio(), tr('outputNoAudio')));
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
    find('recoveries').hidden = active || !recoveries.length;
    find('reveal').hidden = !saved;
    find('play').disabled = busy;
    find('reveal').disabled = busy;
    const savedPath = find('saved-path');
    savedPath.hidden = !saved;
    text(savedPath, saved ? displayFilesystemPath(status.path) : '');
    showMessage(find('source-error'), isTauri ? sourceError : 'desktopOnly');
    const volumeCount = find('volume-count');
    volumeCount.hidden = !saved || (status.volumeCount ?? 0) <= 1;
    text(volumeCount, volumeCount.hidden ? '' : tr('volumesSaved').replace('{count}', status.volumeCount));
    showMessage(find('message'), actionError || status.error || (status.toolbarExclusionFailed ? 'toolbarExclusionFailed' : ''));
  }

  async function refreshSources() {
    if (!isTauri || loading) return;
    clearPreview();
    loading = true;
    sourceError = '';
    refreshOptions();
    render();
    try {
      sources = await call('sources');
      if (!sources.length) sourceError = 'noSources';
    } catch (error) {
      sources = [];
      sourceError = ['unsupported', 'unavailable'].includes(error) ? error : 'sourcesFailed';
    } finally {
      loading = false;
      refreshOptions();
      render();
    }
  }

  async function poll() {
    if (!isTauri || polling || busy) return;
    polling = true;
    const token = revision;
    try {
      const current = await call('status');
      if (token === revision && openScope) {
        updateStatus(current);
        render();
      }
    } catch {
      // A later poll can recover from a transient IPC failure.
    } finally {
      polling = false;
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
    try { devices = await call('audioDevices'); } catch { devices = []; }
    renderDevices();
  }

  async function pollLevels() {
    if (!openScope || metering || busy || countdownEnd || activePhases.has(status.phase) || (!systemSound.checked && !microphone.checked)) return;
    metering = true;
    const token = revision;
    const device = find('microphone-device').value;
    try {
      const result = await call('audioLevels', { systemSound: systemSound.checked, microphone: microphone.checked, microphoneId: device || null });
      if (token === revision && openScope && device === find('microphone-device').value) levels = result;
    } catch {
      if (token === revision) levels = [null, null];
    } finally {
      metering = false;
      if (openScope) render();
    }
  }

  function clearPreview() {
    video.hide();
  }

  async function previewSource() {
    if (busy || find('preview-source').disabled) return;
    busy = true;
    clearPreview();
    actionError = '';
    const owner = openScope;
    render();
    try {
      const preview = await call('previewSource', { source: source.value });
      if (owner !== openScope) return;
      video.preview(preview);
    } catch (error) { actionError = error === 'maskGeometryChanged' ? error : 'previewFailed'; }
    finally { busy = false; render(); }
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
    if (busy) return;
    busy = true;
    actionError = '';
    render();
    try {
      profiles = await call(action, fields);
      if (action === 'saveProfile') find('profile-name').value = '';
    } catch (error) {
      actionError = typeof error === 'string' ? error : 'profilesFailed';
    } finally {
      busy = false;
      renderProfiles();
    }
  }

  async function loadRecoveries() {
    try { recoveries = await call('recoveries'); } catch { recoveries = []; }
    renderRecoveries();
  }

  function renderRecoveries() {
    const list = find('recovery-list');
    list.replaceChildren(...recoveries.map(job => {
      const row = overlay.ownerDocument.createElement('li');
      const name = overlay.ownerDocument.createElement('span');
      const recover = overlay.ownerDocument.createElement('button');
      name.textContent = job.name;
      recover.type = 'button';
      recover.textContent = tr('recover');
      recover.dataset.recoveryId = job.id;
      row.append(name, recover);
      return row;
    }));
    render();
  }

  async function run(action, fields) {
    if (busy) return;
    busy = true;
    revision += 1;
    actionError = '';
    render();
    try {
      updateStatus(await call(action, fields));
    } catch (error) {
      actionError = typeof error === 'string' && /^[a-zA-Z]+$/.test(error) ? error : 'captureFailed';
    } finally {
      busy = false;
      render();
    }
  }

  async function choose() {
    if (busy) return;
    busy = true;
    actionError = '';
    render();
    try {
      const dialog = await loadTauriDialog();
      const extension = container.value;
      const name = defaultFilename(extension);
      const defaultPath = path || await call('defaultVideoPath', { name }).catch(() => name) || name;
      const selected = await dialog.save({ defaultPath, filters: videoSaveFilters(extension) });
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
        try { diskLow = (await call('diskSpace', { path })).low; }
        catch (error) { actionError = typeof error === 'string' ? error : 'diskSpaceFailed'; }
      }
    } catch {
      actionError = 'saveFailed';
    } finally {
      busy = false;
      render();
    }
  }

  function cancelCountdown() {
    clearInterval(countdownTimer);
    countdownEnd = 0;
    render();
  }

  async function startRecording() {
    if (find('start').disabled) return;
    const separateTracks = separateTracksSelected();
    const recoverable = find('recovery').checked;
    const splitting = Number(find('split-mb').value) > 0;
    if ((separateTracks || recoverable || splitting || needsEncoding()) && ensureFfmpegAvailable) {
      const owner = openScope;
      busy = true;
      render();
      let available;
      try { available = await ensureFfmpegAvailable(); }
      catch { available = false; }
      finally { busy = false; render(); }
      if (owner !== openScope) return;
      if (!available) {
        if (showDependencyGate) showDependencyGate({ openFn: startRecording, needsFfmpeg: true });
        else { actionError = 'needsFfmpeg'; render(); }
        return;
      }
    }
    const fields = settings();
    clearPreview();
    review.close();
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

  function settings() {
    const visuals = video.options();
    return {
      source: source.value,
      path,
      audio: { systemSound: systemSound.checked, microphone: microphone.checked },
      options: {
        microphoneId: find('microphone-device').value || null,
        quality: quality.value,
        output: outputFormat(),
        cursor: find('cursor').value,
        separateTracks: separateTracksSelected(),
        recoverable: find('recovery').checked,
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
      storage.localStorage.setItem(outputPreferencesKey, JSON.stringify({ ...outputFormat(), quality: quality.value }));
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
  scope.event(source, 'change', () => { video.reset(); render(); });
  scope.event(find('preview-source'), 'click', previewSource);
  for (const input of [systemSound, microphone, find('microphone-device')]) {
    scope.event(input, 'change', () => { levels = []; render(); void pollLevels(); });
  }
  scope.event(find('choose'), 'click', choose);
  scope.event(find('pick-region'), 'click', () => { video.reset(); void run('pickRegion'); });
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
  scope.event(pauseToggle, 'click', () => run(status.phase === 'paused' ? 'resume' : 'pause'));
  scope.event(find('play'), 'click', () => run('play'));
  scope.event(find('review'), 'click', event => { void review.open(null, event.currentTarget); });
  scope.event(find('reveal'), 'click', () => openOutputFolder(status.path));
  scope.event(find('recovery-list'), 'click', async event => {
    const button = event.target.closest('[data-recovery-id]');
    if (!button || busy) return;
    busy = true;
    button.disabled = true;
    actionError = '';
    render();
    try {
      await call('recover', { id: button.dataset.recoveryId });
      await Promise.all([loadRecoveries(), history?.load()]);
    } catch (error) { actionError = error === 'needsFfmpeg' ? error : 'recoveryFailed'; }
    finally { button.disabled = false; busy = false; render(); }
  });
  scope.use(onLangChange(() => {
    refreshOptions(); renderDevices(); renderRecoveries(); renderProfiles(); history?.render(); review.render();
  }));

  function open() {
    if (openScope) return;
    openScope = createLifecycleScope();
    overlay.classList.add('visible');
    overlay.inert = false;
    overlay.setAttribute('aria-hidden', 'false');
    applyTranslations();
    refreshIcons();
    refreshOptions();
    render();
    void refreshSources();
    void poll();
    void history?.load();
    if (isTauri) {
      if (!customPath && !activePhases.has(status.phase)) void refreshDefaultPath();
      void loadDevices();
      void loadRecoveries();
      void call('profiles').then(result => { profiles = result; renderProfiles(); }).catch(() => {});
      openScope.interval(poll, 400);
      openScope.interval(pollLevels, 170);
    }
  }

  function close() {
    openScope?.dispose();
    openScope = null;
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

  return { open, close, dispose() { close(); scope.dispose(); } };
}
