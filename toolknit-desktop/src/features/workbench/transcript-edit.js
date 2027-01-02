import { loadTauriDialog } from '../../platform/tauri-runtime.js';
import { taskCenter } from '../../app/task-center.js';
import { action } from './ui.js';
import { videoStem, videoSaveFilters } from '../video-tools/video-output.js';

function merge(ranges) {
  const result = [];
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const previous = result.at(-1);
    if (previous && start - previous[1] < 35) previous[1] = Math.max(previous[1], end);
    else result.push([start, end]);
  }
  return result;
}

export function createTranscriptEdit({ q, media, tr, format, invoke, signal, message, getSource, getCues, isTranscribing, ensureFfmpegAvailable, showDependencyGate, onBusyChange }) {
  const panel = q('[data-transcript-edit]');
  const selected = new Set();
  let anchor = null;
  let removed = [];
  let playback = [];
  let frame = 0;
  let busy = false;

  function duration() {
    return Number.isFinite(media.duration) ? Math.floor(media.duration * 1000) : 0;
  }

  function range(cue) {
    if (!Number.isSafeInteger(cue.start) || !Number.isSafeInteger(cue.end)) return null;
    const start = Math.max(0, cue.start);
    const end = Math.min(cue.end, duration());
    return end - start >= 35 ? [start, end] : null;
  }

  function selection() {
    return merge(getCues().filter(cue => selected.has(cue.id)).map(range).filter(Boolean));
  }

  function visible() {
    return Boolean(getSource() && duration() > 0 && getCues().some(range));
  }

  function cutRanges(ranges) {
    return merge(ranges.map(([start, end]) => [
      start < 35 ? 0 : start,
      duration() - end < 35 ? duration() : end
    ]));
  }

  function render() {
    panel.hidden = !visible();
    panel.setAttribute('aria-label', tr('transcriptEdit'));
    const ranges = selection();
    const combined = cutRanges([...removed, ...ranges]);
    const left = duration() - combined.reduce((total, [start, end]) => total + end - start, 0);
    const unavailable = panel.hidden || busy || isTranscribing();
    q('[data-wb-action="preview-text-cut"]').disabled = unavailable || !ranges.length;
    q('[data-wb-action="queue-text-cut"]').disabled = unavailable || !ranges.length || combined.length > 20 || left < 100;
    q('[data-wb-action="export-text-cut"]').disabled = unavailable || !removed.length;
    const list = q('[data-transcript-cuts]');
    list.replaceChildren(...removed.map(([start, end], index) => action(
      tr('undoTextCut').replace('{range}', format(start) + '–' + format(end)),
      () => { removed.splice(index, 1); onBusyChange(); }, { disabled: unavailable }
    )));
    list.hidden = !removed.length;
  }

  function isRemoved(cue) {
    const bounds = range(cue);
    return Boolean(bounds && removed.some(([start, end]) => start <= bounds[0] && end >= bounds[1]));
  }

  function checkbox(cue, index) {
    if (!visible()) return null;
    const control = document.createElement('input');
    control.type = 'checkbox';
    control.checked = selected.has(cue.id);
    control.disabled = !range(cue) || busy || isTranscribing();
    control.setAttribute('aria-label', tr('selectTextCue').replace('{number}', String(index + 1)));
    control.addEventListener('click', event => {
      const cues = getCues();
      const prior = cues.findIndex(candidate => candidate.id === anchor);
      const rows = event.shiftKey && prior >= 0
        ? cues.slice(Math.min(prior, index), Math.max(prior, index) + 1)
        : [cue];
      for (const row of rows.filter(range)) {
        if (control.checked) selected.add(row.id);
        else selected.delete(row.id);
      }
      anchor = cue.id;
      for (const checkbox of q('[data-cue-list]').querySelectorAll('[data-transcript-cue]')) {
        checkbox.checked = selected.has(checkbox.dataset.transcriptCue);
      }
      render();
    });
    control.dataset.transcriptCue = cue.id;
    return control;
  }

  function stopPreview() {
    if (!playback.length && !frame) return;
    playback = [];
    cancelAnimationFrame(frame);
    frame = 0;
    media.pause();
  }

  function step() {
    frame = 0;
    if (!playback.length) return;
    if (media.currentTime * 1000 >= playback[0][1] || media.ended) {
      playback.shift();
      if (playback.length) {
        media.currentTime = playback[0][0] / 1000;
        if (media.paused) void media.play().catch(stopPreview);
      } else {
        media.pause();
        return;
      }
    }
    frame = requestAnimationFrame(step);
  }

  function reset() {
    stopPreview();
    selected.clear();
    removed = [];
    anchor = null;
    render();
  }

  async function exportVideo() {
    const source = getSource();
    if (!source || !removed.length || busy || isTranscribing()) return;
    const cuts = cutRanges(removed);
    busy = true;
    onBusyChange();
    let task;
    try {
      if (ensureFfmpegAvailable && !await ensureFfmpegAvailable()) {
        if (signal.aborted || source !== getSource()) return;
        if (showDependencyGate) showDependencyGate({ openFn: () => {
          if (!signal.aborted && source === getSource()) return exportVideo();
        }, needsFfmpeg: true });
        else message(tr('textCutDependency'), true);
        return;
      }
      const dialog = await loadTauriDialog();
      const name = videoStem(source.name) + '-edited.mp4';
      const defaultPath = await invoke('screen_recording', { request: { action: 'defaultVideoPath', name } });
      const path = await dialog.save({ defaultPath, filters: videoSaveFilters('mp4') });
      if (!path || source !== getSource() || signal.aborted) return;
      message(tr('textCutSaving'));
      task = taskCenter.begin({ label: tr('exportTextCut'), tool: 'subtitle-workbench' });
      const output = await invoke('screen_recording', { request: {
        action: 'cutTranscript', id: source.recordingId ?? null, inputPath: source.path, path, cuts
      } });
      task.finish({ outputs: [output] });
      message(tr('textCutSaved').replace('{path}', output));
    } catch (error) {
      task?.fail(error);
      message(tr(error === 'invalidTrim' ? 'invalidTextCut' : error === 'fileExists' ? 'textCutFileExists' : 'textCutFailed'), true);
    } finally {
      busy = false;
      if (!signal.aborted) onBusyChange();
    }
  }

  return {
    checkbox, isRemoved, render, reset, stopPreview, get busy() { return busy; },
    actions: {
      'preview-text-cut': async () => {
        stopPreview();
        playback = selection();
        if (!playback.length) return;
        media.currentTime = playback[0][0] / 1000;
        try {
          await media.play();
          if (playback.length && !frame) frame = requestAnimationFrame(step);
        } catch {
          stopPreview();
          message(tr('textCutPreviewFailed'), true);
        }
      },
      'queue-text-cut': () => {
        stopPreview();
        removed = cutRanges([...removed, ...selection()]);
        selected.clear();
        anchor = null;
        onBusyChange();
      },
      'export-text-cut': exportVideo
    }
  };
}
