import { createLifecycleScope } from './tool-lifecycle.js';
import { createModalSession } from './modal-runtime.js';
import { prepareWebButton } from '../shared/tool-page-chrome.js';
import { copySensitiveText } from '../platform/clipboard-runtime.js';
import { mountTrustedTemplate } from './trusted-template-runtime.js';
import { reportFeatureFailure } from '../platform/feature-diagnostics.js';
import customToolsTemplateUrl from './templates/custom-tools.html?url&no-inline';

async function loadCustomToolsTemplate() {
  // A failed fetch can be retried in this session; failed module imports can
  // remain cached by the browser. This asset belongs to the installed bundle.
  const response = await fetch(customToolsTemplateUrl);
  if (!response.ok) throw new Error('Could not load Custom Tools dialog');
  return response.text();
}

export function createHomeCustomToolsRuntime({ root = document, isTauri = false, tauriCorePromise, translate = key => key,
  prepareOverlay = () => {}, loadTemplate = loadCustomToolsTemplate, notify = () => {} } = {}) {
  const scope = createLifecycleScope();
  const trigger = root.getElementById('homeCustomTools');
  let session, loading, revision = 0;
  function close() { revision += 1; session?.close(); }
  async function ensureSession() {
    if (session || scope.disposed) return session;
    loading ||= Promise.resolve().then(async () => {
      let overlay = root.getElementById('customToolsOverlay');
      if (!overlay) {
        const template = await loadTemplate();
        if (scope.disposed) return null;
        mountTrustedTemplate(template.default ?? template, { root });
        overlay = root.getElementById('customToolsOverlay');
      }
      if (!overlay) throw new Error('Missing Custom Tools dialog');
      prepareOverlay(overlay);
      const closeButton = root.getElementById('customToolsClose');
      const copyButton = root.getElementById('customToolsCopy');
      session = createModalSession({ root: overlay, background: root.querySelector('.app'), initialFocus: closeButton, onClose: close });
      if (closeButton) scope.event(closeButton, 'click', close);
      scope.event(overlay, 'click', event => { if (event.target === overlay) close(); });
      if (copyButton) scope.event(copyButton, 'click', async () => {
        copyButton.disabled = true;
        try {
          await copySensitiveText('wunanvip6', { isTauri, tauri: tauriCorePromise, clipboard: root.defaultView?.navigator?.clipboard });
          if (!scope.disposed) notify(translate('home.wechatCopied'));
        } catch {
          if (!scope.disposed) notify(translate('home.wechatCopyFailed'));
        } finally { copyButton.disabled = false; }
      });
      return session;
    }).finally(() => { loading = null; });
    return loading;
  }
  async function open() {
    const request = ++revision;
    try {
      const modal = await ensureSession();
      if (!scope.disposed && request === revision && !root.querySelector('[id$="Overlay"].visible')) modal?.open();
    } catch (error) {
      if (scope.disposed || request !== revision) return;
      reportFeatureFailure('custom-tools', 'load-template', error);
      notify(root.documentElement?.lang?.startsWith('en') ? 'Could not open this dialog. Please try again.' : '打开失败，请重试。');
    }
  }
  scope.use(() => session?.dispose());
  scope.event(root, 'keydown', event => {
    if (loading && (event.key === 'Escape' || event.ctrlKey || event.metaKey)) revision += 1;
  });
  scope.event(root, 'click', event => {
    if (loading && !trigger?.contains(event.target)) revision += 1;
  });
  root.querySelectorAll('.hero-actions [data-home-link="website"], .home-weaving-link').forEach(prepareWebButton);
  if (trigger) scope.event(trigger, 'click', () => { void open(); });
  if (root.defaultView) scope.event(root.defaultView, 'pagehide', scope.dispose, { once: true });
  return { open, close, dispose: scope.dispose };
}
