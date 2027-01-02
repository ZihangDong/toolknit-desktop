// SPDX-License-Identifier: MIT
// Copyright 2026 Zihang Dong.
// Licensed under the MIT License; see LICENSE and NOTICE.
import { preparePdfCapacity, reportPdfCapacityOutcome } from '../../app/pdf-capacity-runtime.js';
import { readLimitedBinaryFile } from '../../platform/binary-input.js';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { createModalSession, setModalInteractivity } from '../../app/modal-runtime.js';
import { moveFocusOutOfHiddenRegion } from '../../shared/tool-page-shell.js';
import { pdfjsDocumentOptions, destroyPdfDocument } from '../../shared/pdfjs-options.js';
import { startScanAnimation } from '../../shared/curve-loading.js';
import { tauriCorePromise, loadTauriWebview } from '../../platform/tauri-runtime.js';
import { reportFeatureFailure } from '../../platform/feature-diagnostics.js';
import { createLocalOcrRuntime } from '../../platform/local-ocr-runtime.js';
import { t, onLangChange, applyTranslations } from '../../i18n.js';
import { LIMITS, wordError, validateInput, outputName } from './core/input.js';
import { analyzeWordDocument, publishWord } from './processor.js';
import { createWordPageSelector } from './page-selector.js';
import { downloadWord, wordErrorKey } from './output.js';
import { createConversionDeadline } from './deadline.js';

export function createPdfWordController({ overlay, isTauri = false, getOutputDir, displayFilesystemPath = value => value,
  refreshIcons = () => {}, openDocumentEditor, recognizePage: recognizeOverride } = {}) {
  const scope = createLifecycleScope(), byId = suffix => document.getElementById('pdfWord' + suffix);
  const tr = (key, params) => t('home.pdfWord.' + key, params);
  let owner = null, disposed = false, pdf = null, pdfjs = null, file = null, active = null, analysis = null;
  let result = null, status = null, progress = null, passwordUpdate = null, stopAnimation = null, pendingHandoff = null;
  let pickerOpen = false, fileInput = byId('FileInput');
  const pickButton = byId('EmptyPick');
  const editFirst = byId('EditFirst');
  editFirst.parentElement.hidden = !openDocumentEditor;
  byId('Empty').querySelector('small').before(editFirst.parentElement);
  const alive = session => Boolean(session && owner === session && !session.disposed);
  const current = op => active === op && alive(op.owner) && !op.cancelled;
  const processModal = createModalSession({ root: byId('ProgressOverlay'), background: overlay, initialFocus: byId('Cancel'), onClose: cancel, canClose: () => !active?.committing });
  const passwordModal = createModalSession({ root: byId('PasswordOverlay'), background: overlay, initialFocus: byId('Password'), onClose: cancel });
  const pagesModal = createModalSession({ root: byId('PagesOverlay'), background: overlay, initialFocus: byId('AllPages'), onClose: reset });
  const successModal = createModalSession({ root: byId('SuccessOverlay'), background: overlay, initialFocus: byId('EditDocument'), onClose: reset });
  const selector = createWordPageSelector({ root: byId('Selector'), tr, confirm: pages => { hideSelector(); void convert(pages); }, back: reset, refreshIcons });
  function setStatus(code, params = {}, error = false) { status = { code, params, error }; renderStatus(); }
  function renderStatus() { byId('Status').textContent = status ? tr(status.code, status.params) : ''; byId('Status').classList.toggle('is-error', Boolean(status?.error)); }
  function report(error) { const key = wordErrorKey(error); setStatus(key, {}, key !== 'cancelled'); }
  function setProgress(value) { progress = value; byId('ProgressTitle').textContent = tr(value.key, value); }
  function syncPickButton() {
    pickButton.disabled = Boolean(pickerOpen || active || pdf || result || pendingHandoff);
  }
  function canImport() {
    return owner && !disposed && !overlay.inert && !pickButton.disabled;
  }
  function begin(kind) {
    const op = { owner, cancelled: false, committing: false, abort: new AbortController(), worker: null, renderTask: null, loadingTask: null, nativeCancel: null };
    op.check = () => { if (!current(op)) throw wordError('cancelled'); }; active = op;
    op.deadline = createConversionDeadline({ baseMs: LIMITS.timeoutMs, onTimeout: () => { if (current(op) && !op.committing) { cancel(); setStatus('error.timeout', {}, true); } } });
    op.addOcrBudget = () => op.deadline.addOcrPage();
    syncPickButton(); setProgress({ key: kind === 'load' ? 'loading' : 'preparing' });
    processModal.open(); stopAnimation?.(); stopAnimation = startScanAnimation(byId('ProgressCanvas'), byId('ProgressQuote'), tr); return op;
  }
  function end(op) {
    op.deadline.dispose(); if (active !== op) return;
    active = null; passwordUpdate = null; byId('Password').value = '';
    passwordModal.close({ restore: false }); processModal.close(); stopAnimation?.(); stopAnimation = null; syncPickButton();
  }
  function cancel() {
    const op = active; if (!op || op.committing) return;
    op.cancelled = true; op.abort.abort(); op.nativeCancel?.(); op.worker?.dispose();
    try { op.renderTask?.cancel(); } catch {} destroyLoadingTask(op);
    end(op); reset(); setStatus('cancelled');
  }
  function destroyLoadingTask(op) {
    const task = op.loadingTask;
    op.loadingTask = null;
    if (task) void task.destroy().catch(() => {});
  }
  function releasePdf() { const old = pdf; pdf = null; file = null; if (old) void destroyPdfDocument(old).catch(() => {}); }
  function hideSelector() { moveFocusOutOfHiddenRegion(byId('Selector')); byId('Selector').classList.remove('visible'); setModalInteractivity(byId('Selector'), false); selector.clear(); if (owner) setModalInteractivity(overlay, true); }
  function reset() {
    if (active) return;
    pagesModal.close({ restore: false }); successModal.close({ restore: false }); hideSelector();
    analysis?.worker?.dispose(); analysis = null; releasePdf(); result = null; status = null; pendingHandoff = null; syncPickButton(); renderStatus();
    if (owner && !overlay.inert) byId('EmptyPick').focus({ preventScroll: true });
  }
  async function loadFile(candidate) {
    if (!canImport()) return;
    const op = begin('load'); let adopted = false;
    try {
      // Give the processing mask a paint before PDF parsing or file decoding.
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0))); op.check();
      let bytes;
      if (candidate.path) {
        const { invoke } = await tauriCorePromise; op.check();
        candidate = { ...candidate, size: Number(await invoke('get_file_size', { path: candidate.path })) }; op.check(); validateInput(candidate);
        bytes = await readLimitedBinaryFile(invoke, { path: candidate.path, maxBytes: LIMITS.inputBytes });
      } else { validateInput(candidate); bytes = new Uint8Array(await candidate.arrayBuffer()); }
      op.check(); validateInput({ name: candidate.name, size: bytes.length });
      pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs'); op.check(); pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
      const task = pdfjs.getDocument(pdfjsDocumentOptions({ data: bytes, isEvalSupported: false, enableXfa: false, fontExtraProperties: true, useSystemFonts: false })); op.loadingTask = task;
      task.onPassword = (callback, reason) => {
        if (!current(op)) return;
        passwordUpdate = callback; byId('Password').value = ''; byId('PasswordHint').textContent = tr(reason === 2 ? 'passwordWrong' : 'passwordHint');
        processModal.close({ restore: false }); stopAnimation?.(); stopAnimation = null; passwordModal.open();
      };
      const loaded = await task.promise; op.check();
      const decision = await preparePdfCapacity({ tool: 'pdf-to-word', workload: 'heavy', stage: 'import', pages: loaded.numPages });
      op.check();
      if (!decision.allowed) throw wordError('pages');
      if (loaded.numPages > LIMITS.documentPages) throw wordError('pages');
      const permissions = await loaded.getPermissions(); op.check();
      if (permissions && !permissions.includes(pdfjs.PermissionFlag.COPY)) throw wordError('permission');
      pdf = loaded; file = candidate; adopted = true; op.loadingTask = null;
    } catch (error) { if (current(op)) report(error); }
    finally { destroyLoadingTask(op); end(op); }
    if (!adopted || !alive(op.owner)) return;
    if (pdf.numPages === 1) await convert([1]);
    else { byId('PagesMessage').textContent = tr('choosePagesHint', { count: pdf.numPages }) + (pdf.numPages > LIMITS.selectedPages ? ' ' + tr('choosePagesLimit') : ''); byId('AllPages').disabled = pdf.numPages > LIMITS.selectedPages; pagesModal.open(); }
  }
  function finishPicker() {
    if (!pickerOpen) return;
    pickerOpen = false;
    syncPickButton();
    if (canImport()) pickButton.focus({ preventScroll: true });
  }
  function pick() {
    if (!canImport()) return;
    pickerOpen = true;
    syncPickButton();
    status = null;
    renderStatus();
    try {
      // Open WebView2's picker directly in the click handler, before user activation expires.
      if (typeof fileInput.showPicker === 'function') fileInput.showPicker();
      else fileInput.click();
    } catch (error) {
      finishPicker();
      reportFeatureFailure('pdf-to-word', 'file-picker', error);
      setStatus('error.picker', {}, true);
    }
  }
  async function convert(pages) {
    if (!pdf || !file || active || !owner || !pages.length) return;
    pagesModal.close({ restore: false }); const op = begin('convert'); const session = owner, name = outputName(file.name);
    let prepared;
    try {
      const decision = await preparePdfCapacity({ tool: 'pdf-to-word', workload: 'heavy', stage: 'convert', pages: pages.length });
      op.check();
      if (!decision.allowed) return;
      op.capacity = decision.capacity;
      const localOcr = createLocalOcrRuntime({ isTauri });
      prepared = await analyzeWordDocument({ pdf, pages, ops: pdfjs.OPS, operation: op, preserveGeometry: true,
        preserveScanFigures: true, refineScanText: true,
        recognizePage: recognizeOverride || (isTauri ? async (canvas, signal) => {
          const resume = op.deadline.pause();
          try { await localOcr.ensure(signal); } finally { resume(); }
          op.check(); return localOcr.recognize(canvas.toDataURL('image/png'), signal);
        } : null),
        onProgress: value => { if (current(op)) setProgress(value); } }); op.check();
      if (editFirst.checked && openDocumentEditor) {
        analysis = prepared; op.worker = null; result = { name, path: '', pendingExport: true };
        releasePdf(); end(op);
        await editDocument();
        return;
      }
      setProgress({ key: 'assembling' });
      const output = await prepared.worker.request('finish', { document: prepared.document, options: { preserveGeometry: true, editableMath: true, strictMathGeometry: true } }); op.check();
      setProgress({ key: 'saving' });
      const path = await publishWord({ bytes: output.bytes, name, isTauri, getOutputDir, operation: op }); op.check();
      if (!isTauri) downloadWord(output.bytes, name, session);
      analysis = prepared; op.worker = null; result = { name: path ? path.split(/[\\/]/).pop() : name, path, quality: output.quality };
      releasePdf(); end(op); renderResult(); setStatus('success'); successModal.open();
    } catch (error) {
      if (current(op)) {
        reportPdfCapacityOutcome(op.capacity, { tool: 'pdf-to-word', stage: 'convert', pages: pages.length,
          limit: op.capacity?.heavy, result: error?.code === 'timeout' ? 'timeout' : 'render_failed' });
        prepared?.worker?.dispose(); end(op); reset(); report(error);
      }
    }
    finally { end(op); }
  }
  function renderResult() {
    if (!result) return;
    byId('ResultName').textContent = result.name; byId('ResultPath').textContent = result.path ? displayFilesystemPath(result.path) : tr('browserDownload');
    byId('OpenFolder').disabled = !result.path; byId('EditDocument').disabled = !openDocumentEditor;
    byId('ResultStatus').textContent = result.quality.imageCharacters ? tr('imageNotice') : '';
  }
  async function editDocument() {
    if (!owner || !analysis || !result || !openDocumentEditor) return;
    const saved = result, converted = analysis, sourceOwner = owner; analysis = null; result = null;
    const ticket = pendingHandoff = Symbol('word-document'); syncPickButton();
    let released = false;
    successModal.close({ restore: false });
    // Detach before navigation closes this tool. The target editor owns release.
    const canTransfer = () => !released && alive(sourceOwner) && pendingHandoff === ticket;
    const session = { document: converted.document, worker: converted.worker, name: saved.name, path: saved.path, canTransfer,
      restore() {
        if (!canTransfer()) return false;
        pendingHandoff = null;
        if (saved.pendingExport) { session.release(); reset(); setStatus('error.failed', {}, true); return true; }
        analysis = converted; result = saved; syncPickButton(); renderResult(); successModal.open(); return true;
      },
      release() { if (!released) { released = true; converted.worker.dispose(); } } };
    try { await openDocumentEditor(session); }
    catch (error) { if (alive(sourceOwner) && analysis === converted) byId('ResultStatus').textContent = tr(wordErrorKey(error)); else if (!session.restore()) session.release(); }
  }
  scope.event(byId('EditDocument'), 'click', editDocument);
  scope.event(byId('OpenFolder'), 'click', async () => { if (!result?.path || !owner) return;
    const session = owner, saved = result;
    try { const { invoke } = await tauriCorePromise; if (alive(session) && result === saved) await invoke('open_path', { path: saved.path }); }
    catch (error) { if (alive(session) && result === saved) byId('ResultStatus').textContent = tr(wordErrorKey(error)); }
  });
  scope.event(pickButton, 'click', pick);
  scope.event(byId('Cancel'), 'click', cancel); scope.event(byId('PasswordCancel'), 'click', cancel);
  scope.event(byId('SuccessOk'), 'click', reset);
  scope.event(byId('AllPages'), 'click', () => { if (pdf) void convert(Array.from({ length: pdf.numPages }, (_, i) => i + 1)); });
  scope.event(byId('SelectPages'), 'click', () => {
    if (!pdf || active) return; pagesModal.close({ restore: false }); moveFocusOutOfHiddenRegion(overlay); setModalInteractivity(overlay, false);
    byId('Selector').classList.add('visible'); setModalInteractivity(byId('Selector'), true); selector.open(pdf, file.name);
    byId('Selector').querySelector('button')?.focus({ preventScroll: true }); refreshIcons();
  });
  scope.event(byId('PasswordForm'), 'submit', event => { event.preventDefault(); const callback = passwordUpdate; passwordUpdate = null;
    const value = byId('Password').value; byId('Password').value = '';
    if (callback && active && !active.cancelled) { passwordModal.close({ restore: false }); processModal.open(); stopAnimation = startScanAnimation(byId('ProgressCanvas'), byId('ProgressQuote'), tr); callback(value); }
  });
  scope.event(overlay, 'click', event => { if (event.target.closest('[data-pdf-word-close]')) close(); });
  scope.event(overlay, 'dragover', event => { if (!isTauri) event.preventDefault(); });
  scope.event(overlay, 'drop', event => {
    if (isTauri) return;
    event.preventDefault();
    if (!canImport()) return;
    const files = event.dataTransfer?.files;
    if (files?.length === 1) void loadFile(files[0]); else setStatus('error.single', {}, true);
  });
  scope.event(document, 'keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !owner) return;
    if (byId('Selector').classList.contains('visible')) { event.preventDefault(); reset(); }
    else if (!overlay.inert) { event.preventDefault(); close(); }
  });
  function translate() { for (const id of ['', 'ProgressOverlay', 'PasswordOverlay', 'PagesOverlay', 'SuccessOverlay']) applyTranslations(id ? byId(id) : overlay); renderStatus(); renderResult(); if (progress) setProgress(progress); }
  scope.use(onLangChange(translate)); scope.event(window, 'pagehide', () => close(true));
  async function nativeDrop(session) {
    try { const { getCurrentWebview } = await loadTauriWebview(); if (!alive(session)) return;
      session.use(await getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (!alive(session) || !canImport() || payload.type !== 'drop') return;
        if (payload.paths.length !== 1) { setStatus('error.single', {}, true); return; }
        const path = payload.paths[0]; void loadFile({ path, name: path.split(/[\\/]/).pop() });
      }));
    } catch { if (alive(session)) setStatus('dropUnavailable'); }
  }
  function open() {
    if (disposed || close() === false) return false;
    const session = owner = createLifecycleScope();
    const input = fileInput;
    session.event(input, 'cancel', finishPicker);
    session.event(input, 'change', () => {
      const candidate = input.files?.[0];
      input.value = '';
      finishPicker();
      if (candidate && alive(session)) void loadFile(candidate);
    });
    status = null;
    overlay.classList.add('visible'); setModalInteractivity(overlay, true); translate(); refreshIcons(); byId('EmptyPick').focus({ preventScroll: true }); if (isTauri) void nativeDrop(owner);
  }
  function close(force = false) {
    if (active?.committing && !force) return false;
    const session = owner; owner = null;
    if (active) { active.cancelled = true; active.abort.abort(); active.worker?.dispose(); active.nativeCancel?.(); active.deadline.dispose();
      try { active.renderTask?.cancel(); } catch {} destroyLoadingTask(active); }
    active = null; passwordUpdate = null; byId('Password').value = ''; session?.dispose(); stopAnimation?.(); stopAnimation = null;
    if (pickerOpen) {
      // Late native cancel/change events stay attached to the retired input.
      const retired = fileInput;
      fileInput = retired.cloneNode();
      fileInput.value = '';
      retired.replaceWith(fileInput);
      pickerOpen = false;
    }
    processModal.close({ restore: false }); passwordModal.close({ restore: false }); reset();
    moveFocusOutOfHiddenRegion(overlay); overlay.classList.remove('visible'); setModalInteractivity(overlay, false);
  }
  translate();
  return { open, close, dispose() { if (disposed) return; close(true); disposed = true; selector.dispose(); scope.dispose(); for (const modal of [processModal, passwordModal, pagesModal, successModal]) modal.dispose(); } };
}
