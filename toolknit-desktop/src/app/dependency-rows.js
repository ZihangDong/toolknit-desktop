import { dependencyProgressPercent, downloadAmount } from './dependency-helpers.js';

/** Keep the same cancel button even if progress changes between pointerdown
 * and pointerup. An action is replaced only when the transfer ends. */
export function createDownloadRows({ translate, dependencyStatusText, dependencyInstallingDetail, dependencyErrorMessage }) {
  const active = new Map(), issues = new Map();
  function update(key, progress) {
    const view = active.get(key);
    if (!view || !progress) return;
    const { component, name, status, meta, bar, fill, cancel } = view;
    const amount = downloadAmount(progress.downloaded_bytes, progress.total_bytes);
    const phase = progress.phase;
    status.textContent = cancel.disabled ? translate('home.dependencies.cancelling')
      : phase === 'complete' ? translate('home.dependencies.finishing')
        : dependencyStatusText(component, progress, false);
    meta.textContent = phase === 'installing' ? dependencyInstallingDetail(name, progress) : amount;
    const value = dependencyProgressPercent(progress);
    fill.style.width = (amount && phase !== 'installing' && phase !== 'verifying'
      ? Math.max(0, Math.min(100, (progress.downloaded_bytes || 0) / progress.total_bytes * 100)) : value) + '%';
    if (amount) bar.setAttribute('aria-valuenow', String(value));
    else bar.removeAttribute('aria-valuenow');
    bar.setAttribute('aria-valuetext', status.textContent + ' ' + meta.textContent);
  }
  function attach(key, component, row, actions, progress, cancel) {
    const name = row.querySelector('.transcription-model-name').textContent;
    const meta = row.querySelector('.transcription-model-meta');
    const status = document.createElement('span');
    status.className = 'transcription-model-current';
    actions.append(status, cancel);
    const bar = document.createElement('div'), fill = document.createElement('span');
    bar.className = 'transcription-model-progress';
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', name);
    bar.append(fill);
    const hint = document.createElement('div');
    hint.className = 'dependency-background-hint';
    hint.textContent = translate('home.dependencies.background');
    row.append(bar, hint);
    active.set(key, { component, name, meta, status, bar, fill, cancel });
    update(key, progress);
  }
  function finish(key, error) {
    active.delete(key);
    if (error && !String(error?.message || error).includes('dependency-download:cancelled')) issues.set(key, error);
    else issues.delete(key);
  }
  function showIssue(key, row, install) {
    if (!issues.has(key)) return;
    const message = document.createElement('div');
    message.className = 'dependency-download-error';
    message.setAttribute('role', 'alert');
    message.textContent = dependencyErrorMessage(issues.get(key));
    install.textContent = translate('home.dependencies.retry');
    row.append(message);
  }
  return { attach, update, finish, showIssue };
}
