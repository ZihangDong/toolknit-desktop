import { t } from '../i18n.js';
import { showCaptureReport, validCaptureOperation } from '../platform/capture-diagnostics.js';
import { tauriCorePromise, tauriEventPromise } from '../platform/tauri-runtime.js';

export function bindCaptureRecovery({ openRecording, showToast }) {
  const label = key => t(`captureDiagnostics.${key}`);
  const addButton = (group, key, onClick) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label(key);
    button.addEventListener('click', onClick);
    group.append(button);
    return button;
  };

  void tauriEventPromise.then(({ listen }) => listen('screenshot-operation-failed', ({ payload }) => {
    if (!validCaptureOperation(payload?.operationId) || document.getElementById('quickScreenshotOverlay')?.classList.contains('visible')) return;
    const toast = showToast(t('home.quickScreenshot.failed'), { kind: 'error' });
    if (!toast) return;
    toast.el.querySelector('.capture-diagnostic-actions')?.remove();
    const group = document.createElement('div');
    group.className = 'capture-diagnostic-actions';
    addButton(group, 'open', () => void showCaptureReport(payload.operationId));
    toast.el.querySelector('.app-toast-message')?.append(group);
  })).catch(() => {});

  void tauriCorePromise.then(async ({ invoke }) => {
    const read = action => invoke('screen_recording', { request: { action } });
    const [files, interruptions] = await Promise.allSettled([read('recoveries'), read('interruptions')]);
    const filesReadable = files.status === 'fulfilled' && Array.isArray(files.value);
    const recoveries = filesReadable ? files.value : [];
    const ids = interruptions.status === 'fulfilled' && Array.isArray(interruptions.value)
      ? interruptions.value.filter(validCaptureOperation) : [];
    if (!recoveries.length && !ids.length) return;

    const notice = document.createElement('aside');
    notice.className = 'capture-startup-notice';
    notice.setAttribute('aria-label', label('openRecovery'));
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    const hints = [];
    if (ids.length) hints.push(label('interrupted'));
    if (recoveries.some(job => !job.sourceUnavailable && job.kind === 'pending-save')) hints.push(label('pendingSaveFound'));
    if (recoveries.some(job => !job.sourceUnavailable && job.kind !== 'pending-save')) hints.push(label('recoverable'));
    if (recoveries.some(job => job.sourceUnavailable)) hints.push(label('recoverySourceUnavailable'));
    if (ids.length && !recoveries.length) {
      hints.push(label(filesReadable ? 'noParts' : 'segmentsUnavailable'));
    }
    message.textContent = hints.join(' ');
    const actions = document.createElement('div');
    actions.className = 'capture-diagnostic-actions';
    addButton(actions, 'openRecovery', async () => {
      notice.remove();
      const tool = await openRecording();
      await tool?.raw?.openRecovery?.();
    });
    const id = ids[0] ?? recoveries[0]?.operationId;
    if (validCaptureOperation(id)) addButton(actions, 'open', () => void showCaptureReport(id));
    addButton(actions, 'later', () => notice.remove());
    notice.append(message, actions);
    document.body.append(notice);
  }).catch(() => {});
}
