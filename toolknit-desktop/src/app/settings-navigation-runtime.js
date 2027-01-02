import { reportFeatureFailure } from '../platform/feature-diagnostics.js';
import { createLifecycleScope } from './tool-lifecycle.js';
import { keepTabInModal } from './modal-runtime.js';

/** Route Settings shortcuts and keep Escape ahead of suspended tool listeners. */
export function createSettingsNavigationRuntime({
  root = globalThis.document,
  windowRef = root?.defaultView,
  settingsOverlay,
  getActivePage = () => null,
  onClose = () => {},
  onError = error => reportFeatureFailure('settings-navigation', 'navigate', error)
} = {}) {
  const scope = createLifecycleScope({ onError });
  const shortcuts = settingsOverlay?.querySelector('.settings-v2-poster-list');
  if (shortcuts?.addEventListener) scope.event(shortcuts, 'click', event => {
    const button = event.target.closest?.('button[aria-controls]');
    if (!button) return;
    const heading = root.getElementById(button.getAttribute('aria-controls'));
    if (!heading || !settingsOverlay.contains(heading)) return;
    const reduceMotion = windowRef?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start', inline: 'nearest', behavior: reduceMotion ? 'instant' : 'smooth' });
  });
  if (root?.addEventListener) scope.event(root, 'keydown', event => {
    if ((event.key !== 'Escape' && event.key !== 'Tab') || event.defaultPrevented || !settingsOverlay?.classList.contains('visible')
      || settingsOverlay.inert || getActivePage() !== settingsOverlay) return;
    const child = settingsOverlay.querySelector('[id$="Overlay"].visible, [id$="Dialog"].visible, [role="dialog"].visible');
    if ((child && !child.inert) || root.querySelector?.('dialog:modal')) return;
    if (event.key === 'Tab') {
      keepTabInModal(event, settingsOverlay, root.activeElement);
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    Promise.resolve().then(onClose).catch(onError);
  });
  if (windowRef?.addEventListener) scope.event(windowRef, 'pagehide', scope.dispose, { once: true });
  return { dispose: scope.dispose };
}
