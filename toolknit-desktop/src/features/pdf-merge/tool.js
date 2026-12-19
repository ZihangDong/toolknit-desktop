import { createPdfFilePicker } from '../../shared/pdf-file-picker.js';
import { readLimitedBinaryFile } from '../../platform/binary-input.js';
import { reportFeatureFailure } from '../../platform/feature-diagnostics.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { createModalSession, setModalInteractivity } from '../../app/modal-runtime.js';
import { PDF_MERGE_LIMITS, assertPdfMergeSelection } from '../../pdf-merge-core.js';
import { tauriCorePromise } from '../../platform/tauri-runtime.js';
import { bindPointerSortableFileList } from '../../shared/sortable-file-list.js';
import { onLangChange, t } from '../../i18n.js';
import { createPdfMergeExporter } from './exporter.js';
import { createPdfMergePreview } from './preview.js';
import './pdf-merge.css';

function fileNameFromPath(path) {
  return String(path || '').split(/[/\\]/).pop() || String(path || '');
}

function normalizeBytes(bytes, fileName) {
  if (Array.isArray(bytes)) return Uint8Array.from(bytes);
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes && typeof bytes.length === 'number') return Uint8Array.from(bytes);
  throw new Error(`Invalid file data for ${fileName}`);
}

export function initPdfMergeTool({
  overlay,
  isTauri = false,
  displayFilesystemPath,
  getOutputDir,
  notify = () => {},
  refreshIcons = () => {},
  initStandardToolPlasma = () => null,
  disposeStandardToolPlasma = instance => instance,
  showError = message => window.alert(message)
} = {}) {
  if (!overlay) throw new Error('pdf-merge:missing-overlay');
  if (typeof displayFilesystemPath !== 'function') throw new Error('pdf-merge:missing-path-display');
  if (typeof getOutputDir !== 'function') throw new Error('pdf-merge:missing-output-directory');

  const lifecycle = createLifecycleScope();
  const byId = id => document.getElementById(id);
  const background = byId('pdfMergePlasmaBg');
  const back = byId('pdfMergeBack');
  const dropZone = byId('pdfMergeDropZone');
  const fileList = byId('pdfMergeFiles');
  const cta = byId('pdfMergeCta');
  const processButton = byId('pdfMergeProcessBtn');
  const processMask = byId('pdfMergeProcessMask');
  const progressFill = byId('pdfMergeProcessBarFill');
  const progressText = byId('pdfMergeProcessText');
  const processCancel = byId('pdfMergeProcessCancel');
  let session = null;
  let fileScope = null;
  let plasma = null;
  let files = [];
  let processing = false;
  let runRevision = 0;
  let activeRunId = 0;
  let nativeDropGuardUntil = 0;
  let exporter = null;
  let cancelProcessing = () => {};
  const processModal = createModalSession({
    root: processMask,
    background: overlay,
    initialFocus: processCancel,
    onClose: () => cancelProcessing()
  });
  const isDemo = import.meta.env.DEV
    && new URLSearchParams(window.location.search).get('pdf-merge-demo') === '1';

  const isOpenSession = owner => owner && owner === session && !owner.disposed
    && overlay.classList.contains('visible');
  const isCurrentRun = (owner, runId) => isOpenSession(owner) && runId === runRevision;

  function setProgress(percent, message) {
    if (progressFill) progressFill.style.width = `${percent}%`;
    if (message && progressText) progressText.textContent = message;
  }

  const preview = createPdfMergePreview({
    overlay,
    workspace: byId('pdfMergeWorkspace'),
    workspaceClose: byId('pdfMergeWorkspaceClose'),
    workspaceStatus: byId('pdfMergeWorkspaceStatus'),
    workspaceHint: byId('pdfMergeWorkspaceHint'),
    inputCount: byId('pdfMergeInputCount'),
    totalCount: byId('pdfMergeTotalCount'),
    outputCount: byId('pdfMergeOutputCount'),
    selectedCount: byId('pdfMergeSelectedCount'),
    selectionMeta: byId('pdfMergeSelectionMeta'),
    selectAllButton: byId('pdfMergeSelectAllBtn'),
    moveUpButton: byId('pdfMergeMoveUpBtn'),
    moveDownButton: byId('pdfMergeMoveDownBtn'),
    deleteButton: byId('pdfMergeDeleteBtn'),
    commitButton: byId('pdfMergeCommitBtn'),
    isSaving: () => Boolean(exporter?.busy),
    onCommit: () => exporter?.commit(),
    refreshIcons
  });

  exporter = createPdfMergeExporter({
    isTauri,
    preview,
    workspace: byId('pdfMergeWorkspace'),
    processMask,
    setProgress,
    progressFill,
    successOverlay: byId('pdfMergeSuccessOverlay'),
    successPath: byId('pdfMergeSuccessPath'),
    successMeta: byId('pdfMergeSuccessMeta'),
    successCount: byId('pdfMergeSuccessCount'),
    successOpenFolder: byId('pdfMergeSuccessOpenFolder'),
    successOk: byId('pdfMergeSuccessOk'),
    getOutputDir,
    displayFilesystemPath,
    getInputCount: () => files.length,
    onSuccess: () => { processing = false; },
    onFailure: ({ restored }) => { if (!restored) processing = false; },
    onAcknowledge: () => {
      files = [];
      renderFiles();
    },
    showError
  });

  function toggleProcessButton() {
    if (!processButton) return;
    if (files.length >= 2) {
      processButton.style.display = '';
      window.requestAnimationFrame(() => processButton.classList.add('visible'));
      return;
    }
    processButton.classList.remove('visible');
  }

  function renderFiles() {
    if (!fileList) return;
    fileScope?.dispose();
    fileScope = createLifecycleScope();
    fileList.replaceChildren();
    fileList.classList.toggle('has-files', files.length > 0);

    files.forEach((file, index) => {
      const item = document.createElement('div');
      item.className = 'audio-convert-file-item';
      item.dataset.index = String(index);
      item.title = t('home.pdfMerge.info2');
      const grip = document.createElement('span');
      grip.className = 'pdf-merge-file-grip';
      grip.setAttribute('aria-hidden', 'true');
      const gripIcon = document.createElement('i');
      gripIcon.dataset.lucide = 'grip-vertical';
      grip.appendChild(gripIcon);
      const number = document.createElement('span');
      number.className = 'audio-convert-file-index';
      const numberText = document.createElement('span');
      numberText.textContent = String(index + 1);
      number.appendChild(numberText);
      const name = document.createElement('span');
      name.className = 'audio-convert-file-name';
      name.textContent = file.name;
      const remove = document.createElement('button');
      remove.className = 'audio-convert-file-remove';
      remove.type = 'button';
      remove.setAttribute('aria-label', 'remove');
      const removeIcon = document.createElement('i');
      removeIcon.dataset.lucide = 'x';
      remove.appendChild(removeIcon);
      fileScope.event(remove, 'click', event => {
        event.stopPropagation();
        if (processing || exporter.busy) return;
        files.splice(index, 1);
        renderFiles();
      });
      item.append(grip, number, name, remove);
      fileList.appendChild(item);
    });

    bindPointerSortableFileList({
      scope: fileScope,
      container: fileList,
      items: files,
      render: renderFiles,
      isLocked: () => processing || exporter.busy,
      guardNativeDrop: duration => {
        nativeDropGuardUntil = performance.now() + duration;
      }
    });
    toggleProcessButton();
    refreshIcons();
  }

  function addFiles(selected) {
    if (!selected || processing || exporter.busy) return;
    for (const file of Array.from(selected)) {
      const duplicate = file.path
        ? files.some(candidate => candidate.path === file.path)
        : files.some(candidate => candidate === file);
      if (!duplicate) files.push(file);
    }
    renderFiles();
  }

  function showDropZone() {
    dropZone?.classList.add('visible');
    overlay.classList.add('drag-over');
  }

  function hideDropZone() {
    dropZone?.classList.remove('visible');
    overlay.classList.remove('drag-over');
  }

  async function registerNativeDrop(owner) {
    if (!isTauri) return;
    try {
      const { getCurrentWebview } = await import('@tauri-apps/api/webview');
      if (!isOpenSession(owner)) return;
      const unlisten = await getCurrentWebview().onDragDropEvent(event => {
        if (!isOpenSession(owner) || processing || exporter.busy) return;
        const payload = event.payload;
        if (fileList?.classList.contains('is-reordering') || performance.now() < nativeDropGuardUntil) {
          hideDropZone();
          return;
        }
        if (payload.type === 'enter' || payload.type === 'over') showDropZone();
        else if (payload.type === 'leave') hideDropZone();
        else if (payload.type === 'drop') {
          hideDropZone();
          addFiles((payload.paths || [])
            .filter(path => path.toLowerCase().endsWith('.pdf'))
            .map(path => ({ name: fileNameFromPath(path), path, size: 0 })));
        }
      });
      owner.use(unlisten);
    } catch (error) {
      if (isOpenSession(owner)) reportFeatureFailure('pdf-merge', 'drag-register', error);
    }
  }

  const picker = createPdfFilePicker({
    isTauri, multiple: true, onFiles: addFiles,
    onError: error => reportFeatureFailure('pdf-merge', 'file-open', error)
  });
  lifecycle.use(picker.dispose);

  function chooseFiles() {
    const owner = session;
    if (!isOpenSession(owner) || processing || exporter.busy) return;
    return picker.choose(() => isOpenSession(owner));
  }

  async function loadDemoFiles(owner) {
    const { PDFDocument } = await import('pdf-lib');
    const first = await PDFDocument.create();
    first.addPage([612, 792]);
    first.addPage([420, 595]);
    const second = await PDFDocument.create();
    second.addPage([842, 595]);
    const [firstBytes, secondBytes] = await Promise.all([first.save(), second.save()]);
    if (!isOpenSession(owner)) return;
    addFiles([
      {
        name: 'toolknit-pdf-merge-demo-a.pdf',
        size: firstBytes.length,
        arrayBuffer: async () => firstBytes.slice().buffer
      },
      {
        name: 'toolknit-pdf-merge-demo-b.pdf',
        size: secondBytes.length,
        arrayBuffer: async () => secondBytes.slice().buffer
      }
    ]);
  }

  function assertCurrent(owner, runId) {
    if (!isCurrentRun(owner, runId)) throw new Error('PDF merge operation cancelled');
  }

  async function getFileSize(file, owner, runId) {
    assertCurrent(owner, runId);
    if (isTauri && file.path) {
      const { invoke } = await tauriCorePromise;
      const size = Number(await invoke('get_file_size', { path: file.path }));
      assertCurrent(owner, runId);
      if (!Number.isSafeInteger(size) || size < 0) throw new Error(`Invalid file size for ${file.name}`);
      file.size = size;
      return size;
    }
    if (!Number.isSafeInteger(file.size) || file.size < 0) {
      throw new Error(`Invalid file size for ${file.name}`);
    }
    return file.size;
  }

  async function preflight(owner, runId, snapshot) {
    const sizes = await Promise.all(snapshot.map(file => getFileSize(file, owner, runId)));
    const totalBytes = sizes.reduce((total, size) => total + size, 0);
    if (!Number.isSafeInteger(totalBytes)) throw new Error('PDF inputs are too large to merge safely');
    assertPdfMergeSelection(snapshot, totalBytes, PDF_MERGE_LIMITS);
  }

  async function readFileData(file) {
    if (isTauri && file.path) {
      const { invoke } = await tauriCorePromise;
      return normalizeBytes(await readLimitedBinaryFile(invoke, { path: file.path, maxBytes: PDF_MERGE_LIMITS.maxTotalBytes }), file.name);
    }
    return new Uint8Array(await file.arrayBuffer());
  }

  async function processSelection() {
    if (files.length < 2 || processing || exporter.busy) return;
    const owner = session;
    if (!isOpenSession(owner)) return;
    const runId = ++runRevision;
    activeRunId = runId;
    processing = true;
    processModal.open();
    setProgress(30, t('home.pdfMerge.loadingPreview'));
    const snapshot = [...files];

    try {
      const multiPageFiles = await preview.loadSources({
        files: snapshot,
        readFileData,
        preflight: () => preflight(owner, runId, snapshot),
        isCurrent: () => isCurrentRun(owner, runId),
        onProgress: () => setProgress(30, t('home.pdfMerge.loadingPreview'))
      });
      assertCurrent(owner, runId);
      if (multiPageFiles.length) {
        processModal.close();
        setProgress(0);
        processing = false;
        preview.openWorkspace();
      } else {
        processModal.close();
        processing = false;
        setProgress(0);
        await exporter.commit();
      }
    } catch (error) {
      if (isCurrentRun(owner, runId)) {
        preview.close();
        processing = false;
        processModal.close();
        setProgress(0);
        if (!/cancelled/i.test(String(error?.message || error))) {
          reportFeatureFailure('pdf-merge', 'source-load', error);
          showError(t('common.errorOccurred', { error: String(error?.message || error) }));
        }
      }
    } finally {
      if (activeRunId === runId) activeRunId = 0;
    }
  }

  function returnToEditor() {
    if (exporter.busy) return;
    runRevision += 1;
    processing = false;
    preview.closeWorkspace();
    processModal.close();
    setProgress(0);
    renderFiles();
  }

  function close() {
    if (exporter.publishing) return false;
    runRevision += 1;
    activeRunId = 0;
    processing = false;
    processModal.close({ restore: false });
    session?.dispose();
    session = null;
    picker.reset();
    preview.close();
    exporter.close();
    files = [];
    fileScope?.dispose();
    fileScope = null;
    fileList?.replaceChildren();
    fileList?.classList.remove('has-files', 'is-reordering');
    toggleProcessButton();
    hideDropZone();
    setProgress(0);
    setModalInteractivity(overlay, false);
    overlay.classList.remove('visible', 'is-selection-flow');
    plasma = disposeStandardToolPlasma(plasma);
  }

  const api = {
    open() {
      if (close() === false) return false;
      session = createLifecycleScope();
      exporter.open();
      overlay.classList.add('visible');
      setModalInteractivity(overlay, true);
      plasma = initStandardToolPlasma(background);
      void registerNativeDrop(session);
      if (isDemo) void loadDemoFiles(session);
    },
    close,
    dispose() {
      if (close() === false) return;
      preview.dispose();
      exporter.dispose();
      lifecycle.dispose();
    }
  };

  lifecycle.event(back, 'click', () => {
    if (exporter.busy) {
      notify(t('home.pdfMerge.processing'));
      return;
    }
    if (preview.visible) {
      returnToEditor();
      return;
    }
    api.close();
  });
  cancelProcessing = () => {
    if (exporter.busy) {
      exporter.cancel();
      return;
    }
    runRevision += 1;
    activeRunId = 0;
    processing = false;
    preview.releaseResources();
    processModal.close();
    setProgress(0);
    processButton?.focus({ preventScroll: true });
  };
  lifecycle.event(processCancel, 'click', () => cancelProcessing());
  lifecycle.event(cta, 'click', () => { void chooseFiles(); });
  lifecycle.event(processButton, 'click', () => { void processSelection(); });
  lifecycle.event(processButton, 'transitionend', event => {
    if (event.propertyName === 'opacity' && !processButton.classList.contains('visible')) {
      processButton.style.display = 'none';
    }
  });
  lifecycle.use(onLangChange(() => {
    if (overlay.classList.contains('visible') && !processing) renderFiles();
  }));

  return api;
}
