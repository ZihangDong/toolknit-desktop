import './update-dialog.css';
import { t, onLangChange } from './i18n.js';
import { createLifecycleScope } from './app/tool-lifecycle.js';
import { setModalInteractivity } from './app/modal-runtime.js';
import { formatFileSize } from './shared/file-size.js';
import { compareVersions, normalizeVersion, stableTagVersion, UPDATE_DOWNLOAD_PAGE } from './update-service.js';

const UPDATE_ERRORS = new Map([
  ['update:active-tasks', 'activeTasks'],
  ['update:busy', 'updateBusy'],
  ['update:integrity', 'integrityFailed'],
  ['update:network', 'networkFailed'],
  ['update:save-work', 'saveWorkFailed'],
  ['update:unavailable', 'updateUnavailable'],
  ['update:unsupported', 'updateUnavailable']
]);

const updateErrorCode = error => typeof error === 'string' ? error : error?.message;

export function initUpdateDialog({ nativeUpdater, openExternalUrl, refreshBackgroundRendering, refreshIcons } = {}) {
  const dialog = document.getElementById('updateDialog');
  if (!dialog) return null;
  const scope = createLifecycleScope();
  const button = dialog.querySelector('[data-update-download]');
  const closeButton = dialog.querySelector('[data-update-close]');
  const websiteButton = dialog.querySelector('[data-update-website]');
  const statusElement = dialog.querySelector('.update-dialog-status');
  const websiteStatusElement = dialog.querySelector('.update-dialog-website-status');
  const progress = dialog.querySelector('[data-update-progress]');
  const meter = dialog.querySelector('[data-update-meter]');
  const progressDetail = dialog.querySelector('[data-update-progress-detail]');
  let release = null;
  let phase = 'manual';
  let transfer = null;
  let updateError = '';
  let websiteStatus = '';
  let returnFocus = null;

  function setStatus(element, key, failed) {
    const message = key ? t(`updateDialog.${key}`) : '';
    if (element.textContent !== message) element.textContent = message;
    element.dataset.error = String(failed);
  }

  function render() {
    closeButton.setAttribute('aria-label', t('common.close'));
    if (!release) return;
    dialog.querySelector('[data-update-current]').textContent = `v${release.currentVersion}`;
    dialog.querySelector('[data-update-latest]').textContent = `v${release.version}`;
    const quip = [...release.version].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 3;
    dialog.querySelector('#updateDialogCopy').textContent = t(`updateDialog.quip${quip}`);

    const manual = phase === 'manual';
    const transferring = phase === 'downloading' || phase === 'verifying';
    const websiteLabel = websiteStatus === 'opening' ? 'opening' : websiteStatus === 'failed' ? 'retry' : 'download';
    const actionLabel = {
      checking: 'checkingInstaller',
      checkFailed: 'retryCheck',
      available: updateError ? 'retryUpdate' : 'updateNow',
      downloading: 'updateNow',
      verifying: 'updateNow',
      ready: 'installNow',
      applying: 'installNow',
      manual: websiteLabel
    }[phase];
    button.querySelector('span').textContent = t(`updateDialog.${actionLabel}`);
    button.disabled = phase === 'checking' || transferring || phase === 'applying' || (manual && websiteStatus === 'opening');
    closeButton.disabled = phase === 'applying';
    websiteButton.hidden = manual;
    websiteButton.disabled = websiteStatus === 'opening';
    websiteButton.querySelector('span').textContent = t(`updateDialog.${websiteLabel}`);
    dialog.querySelector('.update-dialog-note').textContent = t(`updateDialog.${manual ? 'note' : 'inAppNote'}`);

    progress.hidden = !transferring && phase !== 'ready' && phase !== 'applying';
    if (transfer) {
      const { downloadedBytes, totalBytes } = transfer;
      const percent = Math.floor(downloadedBytes / totalBytes * 100);
      const detail = t('updateDialog.progressDetail', { percent, downloaded: formatFileSize(downloadedBytes), total: formatFileSize(totalBytes) });
      meter.value = percent;
      meter.setAttribute('aria-valuetext', detail);
      progressDetail.textContent = detail;
    } else {
      meter.removeAttribute('value');
      meter.removeAttribute('aria-valuetext');
      progressDetail.textContent = '';
    }

    const phaseStatus = {
      downloading: 'downloading',
      verifying: 'verifying',
      ready: 'downloaded',
      applying: 'applying'
    }[phase];
    const status = updateError || phaseStatus || (manual && websiteStatus !== 'opening' ? websiteStatus : '');
    setStatus(statusElement, status, Boolean(updateError) || status === 'failed');
    setStatus(websiteStatusElement, manual || websiteStatus === 'opening' ? '' : websiteStatus, !manual && websiteStatus === 'failed');
  }

  function close() {
    if (dialog.open) dialog.close();
    dialog.classList.remove('visible');
    setModalInteractivity(dialog, false);
    document.body.classList.remove('update-dialog-open');
    refreshBackgroundRendering?.();
    if (returnFocus?.isConnected && !returnFocus.closest('[inert], [aria-hidden="true"]')) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }

  function open(value) {
    const version = stableTagVersion(value?.version);
    const currentVersion = normalizeVersion(value?.currentVersion)?.raw;
    if (scope.disposed || !version || !currentVersion || compareVersions(version, currentVersion) <= 0) return false;
    if (release && compareVersions(version, release.version) < 0) return false;
    if (release?.version !== version) {
      if (phase === 'applying' || (dialog.open && ['downloading', 'verifying'].includes(phase))) return false;
      // A newer manual result can replace a hidden background transfer.
      // Its late progress, error or completion must not affect this dialog.
      scope.invalidate();
      release = { version, currentVersion };
      phase = nativeUpdater ? 'checking' : 'manual';
      transfer = null;
      updateError = '';
      websiteStatus = '';
      if (nativeUpdater) void checkInstaller();
    } else if (!dialog.open && nativeUpdater && (phase === 'manual' || phase === 'checkFailed')) {
      void checkInstaller();
    }
    render();
    if (!dialog.open) {
      returnFocus = document.activeElement;
      setModalInteractivity(dialog, true);
      dialog.showModal();
      dialog.classList.add('visible');
      document.body.classList.add('update-dialog-open');
      refreshBackgroundRendering?.();
      (button.disabled ? websiteButton : button).focus({ preventScroll: true });
    }
    return true;
  }

  async function checkInstaller() {
    const checkedRelease = release;
    const token = scope.token();
    phase = 'checking';
    updateError = '';
    render();
    try {
      const available = await nativeUpdater.check(checkedRelease.version);
      if (!scope.isCurrent(token) || release !== checkedRelease) return;
      phase = available ? 'available' : 'manual';
    } catch (error) {
      if (!scope.isCurrent(token) || release !== checkedRelease) return;
      const code = updateErrorCode(error);
      phase = code === 'update:unsupported' || code === 'update:unavailable' ? 'manual' : 'checkFailed';
      if (phase === 'checkFailed') updateError = UPDATE_ERRORS.get(code) || 'checkInstallerFailed';
    }
    const focusedWebsite = document.activeElement === websiteButton;
    render();
    if (dialog.open && focusedWebsite && websiteStatus !== 'opening') button.focus({ preventScroll: true });
    return phase === 'available';
  }

  async function openWebsite() {
    if (websiteStatus === 'opening' || !release || scope.disposed) return;
    const openedRelease = release;
    websiteStatus = 'opening';
    render();
    const token = scope.token();
    const trigger = phase === 'manual' ? button : websiteButton;
    const focused = document.activeElement === trigger;
    try {
      const opened = await openExternalUrl?.(UPDATE_DOWNLOAD_PAGE);
      if (scope.isCurrent(token) && release === openedRelease) websiteStatus = opened === true ? 'opened' : 'failed';
    } catch {
      if (scope.isCurrent(token) && release === openedRelease) websiteStatus = 'failed';
    } finally {
      if (scope.isCurrent(token) && release === openedRelease) {
        render();
        if (dialog.open && focused && document.activeElement === document.body && !trigger.hidden) trigger.focus({ preventScroll: true });
      }
    }
  }

  async function applyUpdate() {
    phase = 'applying';
    updateError = '';
    render();
    const token = scope.token();
    try {
      await nativeUpdater.apply(release.version);
      // The native installer takes over after the current app closes.
    } catch (error) {
      if (!scope.isCurrent(token)) return;
      const code = updateErrorCode(error);
      phase = code === 'update:integrity' || code === 'update:unavailable' ? 'available' : 'ready';
      updateError = UPDATE_ERRORS.get(code) || 'installFailed';
      render();
    }
  }

  async function downloadUpdate({ applyAfterDownload = true } = {}) {
    phase = 'downloading';
    transfer = null;
    updateError = '';
    render();
    const token = scope.token();
    try {
      await nativeUpdater.download(release.version, value => {
        if (!scope.isCurrent(token) || (phase !== 'downloading' && phase !== 'verifying')) return;
        const { downloadedBytes, totalBytes } = value ?? {};
        if (!Number.isSafeInteger(downloadedBytes) || !Number.isSafeInteger(totalBytes)
          || totalBytes <= 0 || downloadedBytes < 0 || downloadedBytes > totalBytes) return;
        transfer = { downloadedBytes, totalBytes };
        if (downloadedBytes === totalBytes) phase = 'verifying';
        render();
      });
    } catch (error) {
      if (!scope.isCurrent(token)) return;
      phase = 'available';
      updateError = UPDATE_ERRORS.get(updateErrorCode(error)) || 'downloadFailed';
      render();
      return;
    }
    if (!scope.isCurrent(token)) return;
    if (transfer) transfer.downloadedBytes = transfer.totalBytes;
    phase = 'ready';
    render();
    // Dismissing the dialog during a download leaves the verified package ready
    // for a later install without unexpectedly closing an active workspace.
    if (applyAfterDownload && dialog.open) await applyUpdate();
  }

  async function downloadInBackground(value) {
    const version = stableTagVersion(value?.version);
    const currentVersion = normalizeVersion(value?.currentVersion)?.raw;
    if (scope.disposed || dialog.open || !nativeUpdater || !version || !currentVersion
      || compareVersions(version, currentVersion) <= 0
      || (release && compareVersions(version, release.version) < 0)
      || (release && ['downloading', 'verifying', 'applying'].includes(phase))) return false;
    const token = scope.invalidate();
    release = { version, currentVersion };
    transfer = null;
    updateError = '';
    phase = 'checking';
    await checkInstaller();
    if (!scope.isCurrent(token) || phase !== 'available') return false;
    await downloadUpdate({ applyAfterDownload: false });
    return scope.isCurrent(token) && phase === 'ready';
  }

  function requestClose() {
    if (phase !== 'applying') close();
  }

  scope.event(button, 'click', () => {
    if (phase === 'available') void downloadUpdate();
    else if (phase === 'ready') void applyUpdate();
    else if (phase === 'checkFailed') void checkInstaller();
    else if (phase === 'manual') void openWebsite();
  });
  scope.event(websiteButton, 'click', () => void openWebsite());
  scope.event(closeButton, 'click', requestClose);
  scope.event(dialog, 'cancel', event => {
    event.preventDefault();
    requestClose();
  });
  scope.event(document, 'keydown', event => {
    if (!dialog.open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      requestClose();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      event.stopImmediatePropagation();
      const items = [closeButton, button, websiteButton].filter(item => !item.disabled && !item.hidden);
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      const next = index < 0 ? (event.shiftKey ? items.length - 1 : 0)
        : (index + (event.shiftKey ? -1 : 1) + items.length) % items.length;
      items[next].focus({ preventScroll: true });
    }
  }, true);
  scope.use(onLangChange(render));
  const dispose = () => {
    if (scope.disposed) return;
    scope.dispose();
    close();
  };
  scope.event(window, 'pagehide', dispose);
  refreshIcons?.();
  return { open, downloadInBackground, dispose };
}
