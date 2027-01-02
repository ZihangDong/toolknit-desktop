import { t } from '../i18n.js';
import { showCaptureReport, validCaptureOperation } from '../platform/capture-diagnostics.js';
import { tauriCorePromise, tauriEventPromise } from '../platform/tauri-runtime.js';
import { safeStorage } from '../platform/safe-storage.js';

const seenKey = 'toolknit.screenRecording.notifiedInterruptions.v1';

function seenInterruptions() {
  try {
    const ids = JSON.parse(safeStorage.getItem(seenKey));
    if (Array.isArray(ids)) return new Set(ids.filter(validCaptureOperation));
  } catch { /* A damaged preference must not hide a new interruption. */ }
  return new Set();
}

export function bindCaptureRecovery({ openRecording, showToast, homeReady }) {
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
    // Do not spend the entire notice lifetime behind the release dialog.
    if (homeReady) await homeReady;
    const read = action => invoke('screen_recording', { request: { action } });
    const [files, interruptions] = await Promise.allSettled([read('recoveries'), read('interruptions')]);
    const filesReadable = files.status === 'fulfilled' && Array.isArray(files.value);
    const recoveries = filesReadable ? files.value : [];
    const pending = interruptions.status === 'fulfilled' && Array.isArray(interruptions.value)
      ? interruptions.value.filter(validCaptureOperation) : [];
    // Only deduplicate informational notices. Real files, disconnected drives
    // and failed reads always keep their recovery path available.
    const empty = filesReadable && !recoveries.length;
    const seen = seenInterruptions();
    const ids = pending.filter(id => !filesReadable || !seen.has(id) || recoveries.some(job => job.operationId === id));
    if ((!recoveries.length && !ids.length) || document.querySelector('.capture-startup-notice')) return;
    if (document.getElementById('screenRecordingOverlay')?.classList.contains('visible')) return;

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
    const lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    let timer, dismiss;
    const pause = () => clearTimeout(timer);
    const close = () => {
      pause();
      lifetime.abort();
      notice.remove();
    };
    // Opening the tool through the library must clear the same notification
    // as using its shortcut here. The tool loads the current recovery list.
    document.addEventListener('toolknit:recording-opened', close, options);
    addButton(actions, 'openRecovery', async () => {
      const tool = await openRecording();
      if (!tool) return;
      close();
      await tool?.raw?.openRecovery?.();
    });
    const id = ids[0] ?? recoveries[0]?.operationId;
    if (validCaptureOperation(id)) addButton(actions, 'open', () => {
      if (empty) close();
      void showCaptureReport(id, { recording: true });
    });
    if (empty) {
      dismiss = addButton(actions, ids.length === 1 ? 'dismiss' : 'dismissAll', async () => {
        dismiss.disabled = true;
        pause();
        try {
          await Promise.all(ids.map(operationId => invoke('screen_recording', {
            request: { action: 'acknowledgeInterruption', operationId }
          })));
          close();
        } catch {
          dismiss.disabled = false;
          message.textContent = t('home.screenRecording.interruptionDismissFailed');
        }
      });
    } else addButton(actions, 'later', close);
    notice.append(message, actions);
    document.body.append(notice);
    if (empty) {
      // Store opaque operation IDs only. Keep the native diagnostic entries
      // until the user explicitly clears them in this notice or in History.
      const schedule = () => {
        pause();
        if (document.hidden || dismiss.disabled || notice.matches(':hover, :focus-within')) return;
        timer = setTimeout(close, 10000);
      };
      const visible = () => {
        if (!document.hidden) safeStorage.setItem(seenKey, JSON.stringify(pending));
        schedule();
      };
      document.addEventListener('visibilitychange', visible, options);
      notice.addEventListener('mouseenter', pause, options);
      notice.addEventListener('mouseleave', schedule, options);
      notice.addEventListener('focusin', pause, options);
      notice.addEventListener('focusout', schedule, options);
      visible();
    }
  }).catch(() => {});
}
