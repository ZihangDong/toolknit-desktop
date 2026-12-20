import { createZoomTrack } from './zoom-track.js';
import { loadTauriDialog, tauriCorePromise } from '../../platform/tauri-runtime.js';
import { videoExtension, videoStem, videoSaveFilters } from '../video-tools/video-output.js';

export function createRecordingReview({ find, call, scope, tr, clock, isTauri, onViewing, onEditor, openOutputFolder, openLazyTool, ensureFfmpegAvailable, showDependencyGate, onSaved }) {
  const panel = find('review-panel');
  const savedNotice = find('review-notice');
  const media = find('video');
  const start = find('trim-start');
  const end = find('trim-end');
  const message = find('review-message');
  let recording = null;
  let revision = 0;
  let returnFocus = null;
  let busy = false;
  let cuts = [];
  const zoom = createZoomTrack({ find, media, tr, clock, scope, isTauri, onViewing, selection, getCuts: () => cuts });
  let previewUnavailable = false;
  const targetInput = find('target-mb');
  const targetResult = find('target-result');
  let targetPlan = null;
  let targetNotice = null;
  const discard = find('discard');
  let savedEdit = '', savedTitles = '', afterDiscard = null;
  const editState = () => JSON.stringify([start.value, end.value, cuts, zoom.snapshot()]);
  const titleState = () => JSON.stringify([...(recording?.titles ?? [])]);
  const hasDraft = () => recording && ((savedEdit && savedEdit !== editState()) || savedTitles !== titleState());
  scope.event(panel.ownerDocument.defaultView, 'toolknit:uninstall-local-work', event => {
    if (hasDraft()) event.detail.push({ label: tr('studioEdit') });
  });
  function leave(action) {
    if (discard.open) return;
    if (!hasDraft()) return action();
    media.pause();
    afterDiscard = action;
    discard.returnValue = 'stay';
    discard.showModal();
  }
  scope.event(discard, 'close', () => {
    const proceed = afterDiscard;
    afterDiscard = null;
    if (discard.returnValue === 'leave') proceed?.();
  });
  const requestClose = () => leave(() => close(true));
  scope.event(find('location'), 'click', () => {
    if (recording?.path) openOutputFolder?.(recording.path);
  });

  function isCurrent(current) {
    return current === recording && !scope.disposed;
  }

  async function chooseExportPath(current, name, extension) {
    const dialog = await loadTauriDialog();
    if (!isCurrent(current)) return null;
    const defaultPath = await call('defaultVideoPath', { name });
    if (!isCurrent(current)) return null;
    const path = await dialog.save({ defaultPath, filters: videoSaveFilters(extension) });
    return isCurrent(current) ? path : null;
  }

  function formatMb(bytes) {
    return (bytes / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  function renderTarget() {
    targetInput.disabled = !recording || busy;
    find('estimate-target').disabled = !recording || busy || !targetInput.value || !targetInput.validity.valid;
    find('export-target').disabled = !recording || busy || targetPlan?.targetMb !== Number(targetInput.value);
    const detail = targetNotice
      ? tr(targetNotice.key).replace('{size}', formatMb(targetNotice.bytes ?? 0))
      : targetPlan
        ? tr('targetEstimate').replace('{size}', formatMb(targetPlan.estimatedBytes))
          .replace('{quality}', tr(targetPlan.quality))
        : '';
    const caution = targetPlan && ['targetQualityVeryLow', 'targetQualityLow'].includes(targetPlan.quality)
      && !targetNotice ? tr('targetLowQualityHint') : '';
    const summary = [detail, caution].filter(Boolean).join(' ');
    if (targetResult.textContent !== summary) targetResult.textContent = summary;
    targetResult.hidden = !summary;
  }

  async function targetSize(exportVideo) {
    if (scope.disposed || busy || !recording || !targetInput.value || !targetInput.validity.valid) return;
    const targetMb = Number(targetInput.value);
    if (exportVideo && targetPlan?.targetMb !== targetMb) return;
    const current = recording;
    busy = true;
    targetNotice = null;
    render();
    try {
      const available = !ensureFfmpegAvailable || await ensureFfmpegAvailable();
      if (!isCurrent(current)) return;
      if (!available) {
        if (showDependencyGate) showDependencyGate({ openFn: () => isCurrent(current) && targetSize(exportVideo), needsFfmpeg: true });
        else targetNotice = { key: 'needsFfmpeg' };
        return;
      }
      const fields = { id: current.id, inputPath: current.path, targetMb };
      if (!exportVideo) {
        targetNotice = { key: 'targetEstimating' };
        renderTarget();
        const plan = await call('estimateTargetSize', fields);
        if (isCurrent(current)) {
          targetPlan = { ...plan, targetMb };
          targetNotice = null;
        }
        return;
      }
      const name = videoStem(current.path) + '-' + targetMb + 'MB.mp4';
      const path = await chooseExportPath(current, name, 'mp4');
      if (!path || !isCurrent(current)) return;
      targetNotice = { key: 'targetExporting' };
      renderTarget();
      const exported = await call('exportTargetSize', { ...fields, path });
      if (isCurrent(current)) {
        targetNotice = { key: exported.warning || 'targetExported', bytes: exported.bytes };
      }
      void onSaved();
    } catch (error) {
      if (isCurrent(current)) {
        if (!exportVideo) targetPlan = null;
        targetNotice = { key: typeof error === 'string' ? error : 'sizeExportFailed' };
      }
    } finally {
      busy = false;
      render();
    }
  }

  function selection() {
    return [Math.round(Number(start.value) * 1000), Math.floor(Number(end.value) * 1000)];
  }

  function announce(key) {
    message.textContent = key ? tr(key) : '';
    message.hidden = !key;
  }

  function render() {
    if (scope.disposed) return;
    find('review-latest').disabled = busy;
    find('location').disabled = !recording;
    find('volume').setAttribute('aria-label', tr('volumeLevel'));
    renderTarget();
    zoom.render(busy);
    const ready = recording && Number.isFinite(media.duration) && media.duration > 0;
    start.disabled = end.disabled = !ready || busy;
    const [from, to] = selection();
    const removedMs = cuts.reduce((sum, [left, right]) => sum + Math.max(0, Math.min(to, right) - Math.max(from, left)), 0);
    find('trim').disabled = !ready || busy || to - from - removedMs < 100;
    find('cut').disabled = !ready || busy || cuts.length >= 20 || to - from < 100 || to - from >= media.duration * 1000 - 100;
    find('subtitles').disabled = !recording || busy;
    find('external-preview').hidden = !recording || !previewUnavailable;
    find('chapter-actions').hidden = !recording?.markers?.length;
    find('chapter-save').hidden = recording?.id == null;
    find('chapter-save').disabled = busy;
    find('chapter-export').disabled = busy;
    for (const input of find('review-marks').querySelectorAll('input')) input.disabled = busy;
    const timestamp = input => {
      const ms = Math.round(Number(input.value) * 1000);
      return clock(ms) + '.' + String(ms % 1000).padStart(3, '0');
    };
    find('trim-start-time').textContent = timestamp(start);
    find('trim-end-time').textContent = timestamp(end);
  }

  function renderCuts() {
    const list = find('cuts');
    const formatted = ms => clock(ms) + '.' + String(ms % 1000).padStart(3, '0');
    list.replaceChildren(...cuts.map(([from, to], index) => {
      const button = panel.ownerDocument.createElement('button');
      button.type = 'button';
      button.textContent = tr('undoCut').replace('{range}', formatted(from) + '–' + formatted(to));
      button.addEventListener('click', () => {
        if (busy) return;
        cuts.splice(index, 1);
        renderCuts();
        render();
      });
      return button;
    }));
    list.hidden = !cuts.length;
  }

  function renderMarkers() {
    const marks = find('review-marks');
    marks.replaceChildren(...(recording?.markers ?? []).map((time, index) => {
      const doc = panel.ownerDocument;
      const row = doc.createElement('div');
      row.className = 'screen-recording-chapter';
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = clock(time);
      button.setAttribute('aria-label', tr('markerAt').replace('{number}', String(index + 1)).replace('{time}', clock(time)));
      button.addEventListener('click', () => {
        if (Number.isFinite(media.duration)) media.currentTime = time / 1000;
      });
      const title = doc.createElement('input');
      title.type = 'text';
      title.maxLength = 120;
      title.disabled = busy;
      title.setAttribute('aria-label', tr('chapterTitle').replace('{time}', clock(time)));
      title.placeholder = tr('chapterDefault').replace('{number}', String(index + 1));
      title.value = recording.titles.get(time) ?? '';
      title.addEventListener('input', () => recording?.titles.set(time, title.value));
      row.append(button, title);
      return row;
    }));
    marks.hidden = !marks.childElementCount;
  }

  function close(restore = false) {
    revision++;
    afterDiscard = null;
    if (discard.open) discard.close('stay');
    zoom.reset();
    media.pause();
    media.removeAttribute('src');
    media.load();
    recording = null;
    targetPlan = targetNotice = null;
    cuts = [];
    savedNotice.hidden = true;
    panel.hidden = true;
    onEditor?.(false);
    if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }

  async function open(id, trigger) {
    if (scope.disposed) return;
    savedNotice.hidden = true;
    const token = ++revision;
    savedEdit = savedTitles = '';
    find('filename').textContent = '';
    find('extras').open = false;
    returnFocus = trigger;
    recording = null;
    targetPlan = targetNotice = null;
    previewUnavailable = false;
    cuts = [];
    start.value = end.value = start.max = end.max = '0';
    renderCuts();
    zoom.reset();
    media.pause();
    media.removeAttribute('src');
    media.load();
    panel.hidden = false;
    onEditor?.(true);
    find('edit-scroll').scrollTop = 0;
    find('player').focus({ preventScroll: true });
    announce('loading');
    render();
    renderMarkers();
    try {
      const details = await call(id == null ? 'previewSaved' : 'previewHistory', id == null ? {} : { id });
      const { convertFileSrc } = await tauriCorePromise;
      if (token !== revision || scope.disposed) return;
      recording = {
        ...details,
        id: details.id ?? id,
        titles: new Map((details.chapters ?? []).map(chapter => [chapter.positionMs, chapter.title]))
      };
      savedTitles = titleState();
      find('filename').textContent = details.path.split(/[\\/]/).pop();
      find('extras').open = Boolean(details.markers?.length);
      media.src = convertFileSrc(details.path);
      announce('');
      render();
      renderMarkers();
    } catch {
      if (token === revision && !scope.disposed) announce('previewFailed');
    }
  }

  async function saveChapters(exportVideo) {
    if (scope.disposed || busy || !recording?.markers?.length || (!exportVideo && recording.id == null)) return;
    const current = recording;
    const chapters = current.markers.map((positionMs, index) => ({
      positionMs,
      title: (current.titles.get(positionMs) ?? '').trim() ||
        (exportVideo ? tr('chapterDefault').replace('{number}', String(index + 1)) : '')
    })).filter(chapter => chapter.title);
    busy = true;
    render();
    try {
      if (!exportVideo) {
        await call('saveChapterTitles', { id: current.id, chapters });
        if (isCurrent(current)) {
          savedTitles = titleState();
          announce('chapterTitlesSaved');
        }
        return;
      }
      const available = !ensureFfmpegAvailable || await ensureFfmpegAvailable();
      if (!isCurrent(current)) return;
      if (!available) {
        if (showDependencyGate) showDependencyGate({ openFn: () => isCurrent(current) && saveChapters(true), needsFfmpeg: true });
        else announce('needsFfmpeg');
        return;
      }
      const extension = videoExtension(current.path) || 'mp4';
      const name = videoStem(current.path) + '-chapters.' + extension;
      const path = await chooseExportPath(current, name, extension);
      if (!path || !isCurrent(current)) return;
      announce('saving');
      await call('exportChapters', { id: current.id, inputPath: current.path, path, chapters, openingTitle: tr('chapterOpening') });
      if (isCurrent(current)) announce('chapterExported');
      void onSaved();
    } catch (error) {
      if (isCurrent(current)) {
        const known = ['fileExists', 'invalidChapters', 'needsFfmpeg', 'historyUnavailable'];
        announce(known.includes(error) ? error : 'chapterExportFailed');
      }
    } finally {
      busy = false;
      render();
    }
  }

  async function exportTrim() {
    if (scope.disposed || !recording || busy || find('trim').disabled) return;
    const current = recording;
    const [from, to] = selection();
    const edits = zoom.edits();
    const snapshot = editState();
    const removed = cuts.filter(([left, right]) => right > from && left < to)
      .map(([left, right]) => [Math.max(left, from), Math.min(right, to)]);
    busy = true;
    render();
    try {
      const available = !ensureFfmpegAvailable || await ensureFfmpegAvailable();
      if (!isCurrent(current)) return;
      if (!available) {
        if (showDependencyGate) showDependencyGate({ openFn: () => isCurrent(current) && exportTrim(), needsFfmpeg: true });
        else announce('needsFfmpeg');
        return;
      }
      const name = videoStem(current.path) + (edits.length ? '-zoom.mp4' : '-trim.mp4');
      const path = await chooseExportPath(current, name, 'mp4');
      if (!path || !isCurrent(current)) return;
      announce('saving');
      await call('trim', { id: current.id, inputPath: current.path, path, startMs: from, endMs: to, cuts: removed, ...(edits.length ? { zoom: edits, zoomFrameRate: zoom.exportRate() } : {}) });
      if (isCurrent(current)) {
        savedEdit = snapshot;
        announce('trimSaved');
      }
      void onSaved();
    } catch (error) {
      if (isCurrent(current)) announce(['fileExists', 'invalidTrim', 'needsFfmpeg'].includes(error) ? error : 'trimFailed');
    } finally {
      busy = false;
      render();
    }
  }

  scope.event(media, 'loadedmetadata', () => {
    if (!recording || !Number.isFinite(media.duration)) return;
    start.max = end.max = String(media.duration);
    start.value = '0';
    end.value = end.max;
    zoom.load(recording.cursorTrail);
    savedEdit = editState();
    render();
  });
  scope.event(media, 'error', () => {
    if (!recording) return;
    previewUnavailable = true;
    zoom.reset();
    announce('previewFailed');
    render();
  });
  scope.event(find('open-player'), 'click', async () => {
    const current = recording;
    if (!current) return;
    try {
      const id = current.id;
      await call(id == null ? 'play' : 'playHistory', id == null ? {} : { id });
    } catch { if (isCurrent(current)) announce('playFailed'); }
  });
  for (const input of [start, end]) {
    scope.event(input, 'input', () => {
      if (input === start && Number(start.value) > Number(end.value)) start.value = end.value;
      if (input === end && Number(end.value) < Number(start.value)) end.value = start.value;
      media.currentTime = Number(input.value);
      render();
    });
  }
  scope.event(targetInput, 'input', () => {
    targetPlan = targetNotice = null;
    renderTarget();
  });
  scope.event(find('estimate-target'), 'click', () => targetSize(false));
  scope.event(find('export-target'), 'click', () => targetSize(true));
  scope.event(find('review-close'), 'click', requestClose);
  scope.event(find('review-latest'), 'click', () => {
    if (!savedNotice.hidden && !busy) leave(() => open(null, find('review')));
  });
  scope.event(find('trim'), 'click', exportTrim);
  scope.event(find('chapter-save'), 'click', () => saveChapters(false));
  scope.event(find('chapter-export'), 'click', () => saveChapters(true));
  scope.event(find('cut'), 'click', () => {
    if (find('cut').disabled) return;
    const ordered = [...cuts, selection()].sort(([a], [b]) => a - b);
    cuts = [];
    for (const [left, right] of ordered) {
      const last = cuts.at(-1);
      if (last && last[1] >= left) last[1] = Math.max(last[1], right);
      else cuts.push([left, right]);
    }
    start.value = '0';
    end.value = end.max;
    renderCuts();
    render();
  });
  scope.event(find('subtitles'), 'click', async () => {
    const current = recording;
    if (!current) return;
    leave(async () => {
      try {
        const workbench = await openLazyTool('subtitle-workbench');
        if (!workbench?.raw?.openRecording) throw new Error('subtitleOpenFailed');
        await workbench.raw.openRecording(current.path, current.id);
      } catch {
        if (isCurrent(current)) announce('subtitleOpenFailed');
      }
    });
  });
  scope.use(close);
  return {
    open, close, requestClose,
    onRecordingSaved() {
      // The panel also owns a pending history load before metadata arrives.
      if (panel.hidden) return open(null, find('review'));
      savedNotice.hidden = false;
    },
    clearSavedNotice() { savedNotice.hidden = true; },
    render() { render(); renderMarkers(); renderCuts(); }
  };
}
