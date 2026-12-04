import { loadTauriDialog } from '../../platform/tauri-runtime.js';

export function createRecordingHistory({ element, call, t, getLang, clock, displayFilesystemPath, scope, onReview }) {
  const list = element.querySelector('[data-history-list]');
  const message = element.querySelector('[data-history-message]');
  const refresh = element.querySelector('[data-history-refresh]');
  const tr = (key, vars) => t(`home.screenRecording.${key}`, vars);
  const doc = element.ownerDocument;
  let entries = [];
  let error = '';
  let loading = false;
  let busy = false;
  let writeFailed = false;
  let request = 0;

  function showMessage() {
    const key = error || (writeFailed ? 'historyWriteFailed' : loading ? 'historyLoading' : entries.length ? '' : 'historyEmpty');
    message.hidden = !key;
    message.textContent = key ? tr(key) : '';
  }

  function render() {
    const dateFormat = new Intl.DateTimeFormat(getLang(), { dateStyle: 'medium', timeStyle: 'short' });
    const rows = entries.map(entry => {
      const path = displayFilesystemPath(entry.path);
      const name = path.split(/[\\/]/).at(-1);
      const row = doc.createElement('li');
      const label = doc.createElement('div');
      label.className = 'screen-recording-history-file';
      const filename = doc.createElement('strong');
      filename.textContent = name;
      filename.title = path;
      const detail = doc.createElement('span');
      detail.className = 'screen-recording-meta';
      detail.textContent = `${dateFormat.format(entry.savedAtMs)} · ${clock(entry.durationMs)}`;
      label.append(filename, detail);
      const actions = doc.createElement('div');
      actions.className = 'screen-recording-actions';
      for (const [action, key] of [
        ['review', 'review'],
        ['playHistory', 'play'],
        ['revealHistory', 'reveal'],
        ['removeHistory', 'historyRemove'],
        ['deleteHistory', 'historyDelete']
      ]) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.dataset.historyAction = action;
        button.dataset.historyId = entry.id;
        button.textContent = tr(key);
        button.setAttribute('aria-label', `${tr(key)} · ${name}`);
        actions.append(button);
      }
      row.append(label, actions);
      return row;
    });
    list.replaceChildren(...rows);
    showMessage();
  }

  async function deleteRecording(entry, button) {
    const { confirm } = await loadTauriDialog();
    const confirmed = await confirm(tr('historyDeleteConfirm', { path: displayFilesystemPath(entry.path) }), {
      title: tr('historyDelete'),
      kind: 'warning',
      okLabel: tr('historyDelete'),
      cancelLabel: t('common.cancel')
    });
    if (!confirmed || scope.disposed || element.closest('[inert]')) return;

    button.setAttribute('aria-disabled', 'true');
    const { fileDeleted } = await call('deleteHistory', { id: entry.id });
    entries = entries.filter(row => row.id !== entry.id);
    if (doc.activeElement === button) refresh.focus();
    render();
    doc.defaultView?.showToast?.(tr(fileDeleted ? 'historyDeleted' : 'historyMissingRemoved'), {
      kind: fileDeleted ? 'success' : 'info'
    });
    await load();
  }

  async function load() {
    const token = ++request;
    refresh.disabled = true;
    loading = true;
    error = '';
    showMessage();
    try {
      const rows = await call('history');
      if (token === request) entries = rows;
    } catch {
      if (token === request) error = 'historyUnavailable';
    } finally {
      if (token === request) {
        refresh.disabled = false;
        loading = false;
        render();
      }
    }
  }

  scope.event(refresh, 'click', load);
  scope.event(list, 'click', async event => {
    const button = event.target.closest('[data-history-action]');
    if (!button || busy) return;
    const { historyAction, historyId } = button.dataset;
    if (historyAction === 'review') {
      await onReview(Number(historyId), button);
      return;
    }
    busy = true;
    error = '';
    showMessage();
    try {
      if (historyAction === 'deleteHistory') {
        const entry = entries.find(row => String(row.id) === historyId);
        if (entry) await deleteRecording(entry, button);
        return;
      }
      await call(historyAction, { id: Number(historyId) });
      if (historyAction === 'removeHistory') {
        if (doc.activeElement === button) refresh.focus();
        await load();
      }
    } catch (reason) {
      if (historyAction === 'deleteHistory') {
        const key = reason === 'historyUnavailable' || reason === 'historyFileUnavailable'
          ? reason : 'historyDeleteFailed';
        doc.defaultView?.showToast?.(tr(key), { kind: 'error' });
        return;
      }
      const errors = ['historyFileUnavailable', 'historyRevealFailed', 'playFailed'];
      error = errors.includes(reason) ? reason : 'historyUnavailable';
      showMessage();
    } finally {
      busy = false;
      button.removeAttribute('aria-disabled');
    }
  });
  scope.use(() => { request += 1; });

  return {
    load,
    render,
    showWriteFailure(failed) {
      if (writeFailed === failed) return;
      writeFailed = failed;
      showMessage();
    }
  };
}
