import { applyTranslations, t, onLangChange } from '../../i18n.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { createModalSession } from '../../app/modal-runtime.js';
import { taskCenter } from '../../app/task-center.js';
import { tauriCorePromise, loadTauriDialog } from '../../platform/tauri-runtime.js';
import { writeUniqueBinaryFile } from '../../platform/binary-output.js';
import { createLocalOcrRuntime } from '../../platform/local-ocr-runtime.js';
import { captureError, capturePage, inputLimit, normalizedBox, openCapture, paintCanvas, releaseCanvas } from './media.js';

export function positionBox(element, box) {
  Object.assign(element.style, {
    left: box.x * 100 + '%', top: box.y * 100 + '%', width: box.width * 100 + '%', height: box.height * 100 + '%'
  });
}

export function appendBox(parent, box, style = '') {
  const element = document.createElement('div');
  element.className = 'capture-box ' + style;
  positionBox(element, box);
  parent.append(element);
}

export function createCaptureWorkspace(
  {
    overlay,
    isTauri,
    chooseFile,
    invokeNative,
    getOutputDir,
    ocrRuntime = createLocalOcrRuntime({ isTauri }),
    notify = message => globalThis.window?.showToast?.(message, { kind: 'error' }),
    center = taskCenter
  },
  toolId,
  setup,
  { maxPdfBytes = inputLimit, pdfSizeErrorCode = 'size' } = {}
) {
  const scope = createLifecycleScope();
  const q = part => overlay.querySelector('[data-part="' + part + '"]');
  const tr = (key, params) => t('home.capture.' + key, params);
  const event = (part, name, handler) => scope.event(q(part), name, handler);
  const invoke = async (...args) => (invokeNative || (await tauriCorePromise).invoke)(...args);
  const state = { page: 0, source: null, view: null, busy: false };
  let session;
  let current;
  let status;
  let output = '';
  let name = '';
  let zoomed = false;
  let drag;
  let picking = false;

  const modal = createModalSession({ root: overlay, background: document.querySelector('.app'), initialFocus: q('pick'), onClose: close });
  scope.use(modal.dispose);

  function notice(key, params = {}, error = false) {
    status = { key, params, error };
    renderNotice();
  }
  function renderNotice() {
    q('status').textContent = status ? tr(status.key, status.params) : '';
    q('status').classList.toggle('is-error', Boolean(status?.error));
  }
  function report(error) {
    const code = /(?:capture|ocr|ocr-edit):([a-z-]+)/.exec(String(error?.message || error))?.[1];
    const key = error?.name === 'AbortError' || code === 'cancelled' ? 'cancelled' : 'error.' + (code || 'failed');
    const resolvedKey = tr(key) === 'home.capture.' + key ? 'error.failed' : key;
    notice(resolvedKey, {}, resolvedKey !== 'cancelled');
    if (code === 'pdf-excel-size') notify(tr(resolvedKey), { kind: 'error' });
  }
  function clearOutput() {
    output = '';
    q('output').textContent = '';
    q('output').hidden = q('reveal').hidden = true;
  }
  function annotations() {
    const layer = q('annotations');
    layer.replaceChildren();
    if (state.view) feature.draw(layer);
  }
  function repaint() {
    if (state.view) {
      paintCanvas(state.view.canvas, q('canvas'));
      feature.paint?.(q('canvas'));
    }
    annotations();
  }
  function fit() {
    if (!state.view || !q('stage').clientWidth) return;
    const { canvas } = state.view;
    const stage = q('stage');
    const scale = zoomed ? 1 : Math.min(1, (stage.clientWidth - 24) / canvas.width, (stage.clientHeight - 24) / canvas.height);
    q('paper').style.width = Math.max(1, canvas.width * scale) + 'px';
  }
  function sync() {
    const loaded = Boolean(state.view);
    const { busy } = state;
    const drawing = loaded && !busy && (feature.canDraw?.() ?? true);
    if (!drawing) {
      drag = null;
      q('drag').hidden = true;
    }
    q('paper').dataset.drawing = String(drawing);
    q('paper').hidden = !loaded;
    q('empty').hidden = loaded;
    q('page').disabled = busy || !loaded || state.source.count < 2;
    q('pick').disabled = busy || picking;
    q('fit').disabled = q('zoom').disabled = !loaded;
    q('fit').setAttribute('aria-pressed', String(!zoomed));
    q('zoom').setAttribute('aria-pressed', String(zoomed));
    q('cancel').hidden = !busy;
    q('cancel').disabled = !!current?.committing || !!current?.abort.signal.aborted;
    q('reveal').disabled = busy;
    feature.sync();
  }
  function pages() {
    q('page').replaceChildren(...Array.from({ length: state.source?.count || 0 }, (_, index) =>
      new Option(tr('pageNumber', { page: index + 1, count: state.source.count }), String(index))));
    q('page').value = String(state.page);
  }
  function refreshPage() {
    pages();
    sync();
    repaint();
    fit();
    feature.show?.();
  }
  function cancel(operation = current) {
    if (!operation || operation.committing || operation.abort.signal.aborted) return;
    operation.abort.abort();
    operation.renderTask?.cancel();
    void operation.loadingTask?.destroy().catch(() => {});
    sync();
  }
  async function run(label, action, tracked = true) {
    if (!session || current) return;
    const token = session;
    const abort = new AbortController();
    const operation = { abort, check: () => {
      if (token !== session || abort.signal.aborted) throw captureError('cancelled');
    } };
    current = operation;
    state.busy = true;
    const task = tracked ? center.begin({ label: tr(label), tool: toolId, cancel: () => cancel(operation) }) : null;
    q('progress').hidden = !tracked;
    q('progress').removeAttribute('value');
    const progress = value => {
      if (session !== token) return;
      task?.progress(value);
      if (tracked) q('progress').value = value;
    };
    sync();
    notice(label);
    try {
      const path = await action(operation, progress, () => {
        operation.check();
        operation.committing = true;
        task?.disableCancellation();
        sync();
      });
      task?.finish({ outputs: path ? [path] : [] });
    } catch (error) {
      const actual = abort.signal.aborted ? captureError('cancelled') : error;
      task?.fail(captureError(abort.signal.aborted ? 'cancelled' : 'failed'));
      if (token === session) report(actual);
    } finally {
      current = null;
      state.busy = false;
      q('progress').hidden = true;
      if (session) sync();
    }
  }

  function closeSource(source) {
    void Promise.resolve(source?.close()).catch(() => {});
  }
  async function importFile(file) {
    if (!file) return;
    await run('opening', async operation => {
      const source = await openCapture(file, invoke, operation, { maxPdfBytes, pdfSizeErrorCode });
      let view;
      try {
        view = await capturePage(source, 0, operation);
        operation.check();
      } catch (error) {
        releaseCanvas(view?.canvas);
        closeSource(source);
        throw error;
      }
      closeSource(state.source);
      releaseCanvas(state.view?.canvas);
      Object.assign(state, { source, view, page: 0 });
      name = file.name;
      zoomed = false;
      q('fileName').textContent = name;
      q('fileName').hidden = false;
      feature.reset();
      clearOutput();
      refreshPage();
      notice('opened');
    });
  }
  async function pick() {
    if (!session || picking || current) return;
    if (!isTauri) {
      q('file').click();
      return;
    }
    const token = session;
    picking = true;
    sync();
    try {
      const choose = chooseFile || (async options => (await loadTauriDialog()).open(options));
      const path = await choose({ multiple: false, filters: [{ name: 'PDF / Image', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp'] }] });
      if (path && session === token) await importFile({ path, name: path.split(/[\\/]/).pop() });
    } catch (error) {
      if (session === token) report(error);
    } finally {
      picking = false;
      if (session) sync();
    }
  }
  async function changePage(index) {
    if (!state.source || index === state.page) return;
    await run('openingPage', async operation => {
      const view = await capturePage(state.source, index, operation);
      try {
        operation.check();
        releaseCanvas(state.view.canvas);
        Object.assign(state, { view, page: index });
        refreshPage();
        notice('opened');
      } catch (error) {
        if (state.view !== view) releaseCanvas(view.canvas);
        throw error;
      }
    }, false);
    q('page').value = String(state.page);
  }
  function save({ label, folder, suffix, extension, mime, build, done }) {
    if (!state.source) return;
    return run(label, async (operation, progress, commit) => {
      const bytes = await build(operation, progress);
      operation.check();
      const stem = name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 96)
        .replace(/[. ]+$/, '') || 'document';
      const fileName = stem + suffix + '.' + extension;
      if (isTauri) {
        const directory = await getOutputDir(folder);
        commit();
        output = await writeUniqueBinaryFile(invoke, { directory, fileName, bytes });
      } else {
        const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
      q('output').textContent = output;
      q('output').hidden = q('reveal').hidden = !output;
      notice(done);
      return output;
    });
  }
  function pointerBox(event) {
    const rect = q('paper').getBoundingClientRect();
    return normalizedBox(drag.x, drag.y, event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height);
  }

  const feature = setup({ q, tr, event, state, sync, notice, run, save, changePage, annotations, repaint, clearOutput,
    ocr: ocrRuntime, hasOcr: Boolean(isTauri || ocrRuntime.browserAvailable) });

  event('pick', 'click', pick);
  event('file', 'change', () => {
    const file = q('file').files[0];
    q('file').value = '';
    void importFile(file);
  });
  event('page', 'change', () => { void changePage(Number(q('page').value)); });
  event('cancel', 'click', () => cancel());
  event('fit', 'click', () => { zoomed = false; sync(); fit(); });
  event('zoom', 'click', () => { zoomed = true; sync(); fit(); });
  event('reveal', 'click', () => { if (output) void invoke('open_path', { path: output }).catch(report); });
  event('paper', 'pointerdown', e => {
    if (!e.isPrimary || e.button !== 0 || q('paper').dataset.drawing !== 'true') return;
    const rect = q('paper').getBoundingClientRect();
    drag = { x: e.clientX - rect.left, y: e.clientY - rect.top, pointer: e.pointerId };
    q('paper').setPointerCapture(e.pointerId);
  });
  event('paper', 'pointermove', e => {
    if (e.pointerId !== drag?.pointer) return;
    const box = pointerBox(e);
    q('drag').hidden = !box;
    if (box) positionBox(q('drag'), box);
  });
  event('paper', 'pointerup', e => {
    if (e.pointerId !== drag?.pointer) return;
    const box = pointerBox(e);
    drag = null;
    q('drag').hidden = true;
    if (box && box.width * state.view.canvas.width >= 3 && box.height * state.view.canvas.height >= 3) feature.mark(box);
  });
  event('paper', 'lostpointercapture', () => { drag = null; q('drag').hidden = true; });
  scope.use(onLangChange(() => {
    applyTranslations(overlay);
    pages();
    renderNotice();
    sync();
    feature.show?.();
  }));
  const resize = new ResizeObserver(fit);
  resize.observe(q('stage'));
  scope.use(() => resize.disconnect());
  overlay.querySelectorAll('[data-capture-close]').forEach(button => scope.event(button, 'click', close));

  function close() {
    if (current?.committing) return false;
    if (!session) return true;
    cancel();
    session = null;
    modal.close();
    closeSource(state.source);
    releaseCanvas(state.view?.canvas);
    releaseCanvas(q('canvas'));
    Object.assign(state, { source: null, view: null, page: 0 });
    feature.reset();
    feature.show?.();
    status = null;
    output = '';
    q('fileName').textContent = '';
    q('fileName').hidden = true;
    return true;
  }
  return {
    open() {
      if (!session) session = {};
      applyTranslations(overlay);
      clearOutput();
      renderNotice();
      sync();
      modal.open();
    },
    close,
    dispose() { close(); scope.dispose(); },
    importFile,
    get busy() { return state.busy; }
  };
}
