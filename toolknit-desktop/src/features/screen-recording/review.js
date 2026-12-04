import { loadTauriDialog, tauriCorePromise } from '../../platform/tauri-runtime.js';
import { videoExtension, videoStem, videoSaveFilters } from '../video-tools/video-output.js';

export function createRecordingReview({ find, call, scope, tr, clock, openLazyTool, ensureFfmpegAvailable, showDependencyGate, onSaved }) {
  const panel = find('review-panel');
  const media = find('video');
  const start = find('trim-start');
  const end = find('trim-end');
  const message = find('review-message');
  let recording = null;
  let revision = 0;
  let returnFocus = null;
  let busy = false;
  let cuts = [];
  let previewUnavailable = false;
  const targetInput = find('target-mb');
  const targetResult = find('target-result');
  let targetPlan = null;
  let targetNotice = null;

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
    if (busy || !recording || !targetInput.value || !targetInput.validity.valid) return;
    const targetMb = Number(targetInput.value);
    if (exportVideo && targetPlan?.targetMb !== targetMb) return;
    const current = recording;
    busy = true;
    targetNotice = null;
    render();
    try {
      if (ensureFfmpegAvailable && !await ensureFfmpegAvailable()) {
        if (showDependencyGate) showDependencyGate({ openFn: () => targetSize(exportVideo), needsFfmpeg: true });
        else if (current === recording) targetNotice = { key: 'needsFfmpeg' };
        return;
      }
      if (current !== recording) return;
      const fields = { id: current.id, inputPath: current.path, targetMb };
      if (!exportVideo) {
        targetNotice = { key: 'targetEstimating' };
        renderTarget();
        const plan = await call('estimateTargetSize', fields);
        if (current === recording) {
          targetPlan = { ...plan, targetMb };
          targetNotice = null;
        }
        return;
      }
      const dialog = await loadTauriDialog();
      const name = videoStem(current.path) + '-' + targetMb + 'MB.mp4';
      const defaultPath = await call('defaultVideoPath', { name });
      const path = await dialog.save({ defaultPath, filters: videoSaveFilters('mp4') });
      if (!path || current !== recording) return;
      targetNotice = { key: 'targetExporting' };
      renderTarget();
      const exported = await call('exportTargetSize', { ...fields, path });
      if (current === recording) {
        targetNotice = { key: exported.warning || 'targetExported', bytes: exported.bytes };
      }
      void onSaved();
    } catch (error) {
      if (current === recording) {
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
    renderTarget();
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
    if (restore && returnFocus?.isConnected) returnFocus.focus();
    returnFocus = null;
    media.pause();
    media.removeAttribute('src');
    media.load();
    recording = null;
    targetPlan = targetNotice = null;
    cuts = [];
    panel.hidden = true;
  }

  async function open(id, trigger) {
    const token = ++revision;
    returnFocus = trigger;
    recording = null;
    targetPlan = targetNotice = null;
    previewUnavailable = false;
    cuts = [];
    renderCuts();
    media.pause();
    media.removeAttribute('src');
    media.load();
    panel.hidden = false;
    find('review-close').focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'nearest' });
    announce('loading');
    render();
    renderMarkers();
    try {
      const details = await call(id == null ? 'previewSaved' : 'previewHistory', id == null ? {} : { id });
      const { convertFileSrc } = await tauriCorePromise;
      if (token !== revision) return;
      recording = {
        ...details,
        id: details.id ?? id,
        titles: new Map((details.chapters ?? []).map(chapter => [chapter.positionMs, chapter.title]))
      };
      media.src = convertFileSrc(details.path);
      announce('');
      render();
      renderMarkers();
    } catch {
      if (token === revision) announce('previewFailed');
    }
  }

  async function saveChapters(exportVideo) {
    if (busy || !recording?.markers?.length || (!exportVideo && recording.id == null)) return;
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
        if (current === recording) announce('chapterTitlesSaved');
        return;
      }
      if (ensureFfmpegAvailable && !await ensureFfmpegAvailable()) {
        if (showDependencyGate) showDependencyGate({ openFn: () => saveChapters(true), needsFfmpeg: true });
        else announce('needsFfmpeg');
        return;
      }
      const dialog = await loadTauriDialog();
      const extension = videoExtension(current.path) || 'mp4';
      const name = videoStem(current.path) + '-chapters.' + extension;
      const defaultPath = await call('defaultVideoPath', { name });
      const path = await dialog.save({ defaultPath, filters: videoSaveFilters(extension) });
      if (!path || current !== recording) return;
      announce('saving');
      await call('exportChapters', { id: current.id, inputPath: current.path, path, chapters, openingTitle: tr('chapterOpening') });
      if (current === recording) announce('chapterExported');
      void onSaved();
    } catch (error) {
      if (current === recording) {
        const known = ['fileExists', 'invalidChapters', 'needsFfmpeg', 'historyUnavailable'];
        announce(known.includes(error) ? error : 'chapterExportFailed');
      }
    } finally {
      busy = false;
      render();
    }
  }

  async function exportTrim() {
    if (!recording || busy || find('trim').disabled) return;
    const current = recording;
    const [from, to] = selection();
    const removed = cuts.filter(([left, right]) => right > from && left < to)
      .map(([left, right]) => [Math.max(left, from), Math.min(right, to)]);
    busy = true;
    render();
    try {
      if (ensureFfmpegAvailable && !await ensureFfmpegAvailable()) {
        showDependencyGate?.({ openFn: exportTrim, needsFfmpeg: true });
        return;
      }
      const dialog = await loadTauriDialog();
      const name = videoStem(current.path) + '-trim.mp4';
      const defaultPath = await call('defaultVideoPath', { name });
      const path = await dialog.save({ defaultPath, filters: videoSaveFilters('mp4') });
      if (!path || current !== recording) return;
      announce('saving');
      await call('trim', { id: current.id, path, startMs: from, endMs: to, cuts: removed });
      if (current === recording) announce('trimSaved');
      void onSaved();
    } catch (error) {
      if (current === recording) announce(['fileExists', 'invalidTrim', 'needsFfmpeg'].includes(error) ? error : 'trimFailed');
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
    render();
  });
  scope.event(media, 'error', () => {
    if (!recording) return;
    previewUnavailable = true;
    announce('previewFailed');
    render();
  });
  scope.event(find('open-player'), 'click', async () => {
    if (!recording) return;
    try {
      const id = recording.id;
      await call(id == null ? 'play' : 'playHistory', id == null ? {} : { id });
    } catch { announce('playFailed'); }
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
  scope.event(find('review-close'), 'click', () => close(true));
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
    try {
      const workbench = await openLazyTool('subtitle-workbench');
      if (!workbench?.raw?.openRecording) throw new Error('subtitleOpenFailed');
      await workbench.raw.openRecording(current.path, current.id);
    } catch {
      announce('subtitleOpenFailed');
    }
  });
  return { open, close, render() { render(); renderMarkers(); renderCuts(); } };
}
