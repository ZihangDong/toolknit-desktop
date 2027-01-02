import { currentMonitor, cursorPosition, PhysicalPosition } from '../platform/tauri-runtime.js';
import { reportFeatureFailure } from '../platform/feature-diagnostics.js';

const headers = [
  '.main-header-drag-region', '.tk-tool-nav', '.settings-header', '.settings-v2-topbar',
  '.home-v2-topbar', '.api-key-header', '.feedback-header', '.audio-convert-header',
  '.audio-clip-header', '.help-v2-topbar', '.pdf-merge-v2-topbar', '.help-sidebar-header',
  '.help-content-header', '.transcription-model-header', '.pdf-merge-page-picker-header',
  '.pdf-page-workspace-header', '.pdf-preview-drawer-header'
].join(',');
const interactive = 'button, a, input, select, textarea, label, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [data-no-window-drag]';

export function bindWindowDrag({ scope, appWindow, documentRef, windowRef, toggleMaximize, syncFrame }) {
  let press = null;
  const eligible = event => event.button === 0 && !event.defaultPrevented
    && event.target.closest?.(headers) && !event.target.closest(interactive);
  const cancel = event => {
    // WebView2 can drop pointer capture as the HWND leaves maximized mode.
    // A real pointerup, pointercancel or blur still cancels the native handoff.
    if (event.type === 'lostpointercapture' && press?.restoring) return;
    if (event.pointerId == null || event.pointerId === press?.id) press = null;
  };
  async function drag(start) {
    const active = () => press === start && !scope.disposed;
    try {
      const [maximized, fullscreen] = await Promise.all([appWindow.isMaximized(), appWindow.isFullscreen()]);
      if (!active() || fullscreen) return;
      if (maximized) {
        start.restoring = true;
        await appWindow.unmaximize();
        syncFrame();
        if (!active()) return;
        // Keep the grabbed part of the title bar under the pointer. Both native
        // coordinates are physical pixels, including on negative-origin displays.
        const [cursor, size, monitor] = await Promise.all([
          cursorPosition(), appWindow.outerSize(), currentMonitor().catch(() => null)
        ]);
        if (!active()) return;
        let x = cursor.x - size.width * start.fraction, y = cursor.y - start.top;
        // Keep a draggable part of the header clear of the taskbar. The pointer
        // may already be on a different display from the restored window.
        if (monitor && cursor.x >= monitor.position.x && cursor.x < monitor.position.x + monitor.size.width
          && cursor.y >= monitor.position.y && cursor.y < monitor.position.y + monitor.size.height) {
          const { position, size: work } = monitor.workArea;
          const grip = Math.ceil(48 * monitor.scaleFactor);
          x = Math.max(position.x + grip - size.width, Math.min(x, position.x + work.width - grip));
          y = Math.max(position.y, Math.min(y, position.y + work.height - grip));
        }
        await appWindow.setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
      }
      if (active()) await appWindow.startDragging();
    } catch (error) {
      if (active()) reportFeatureFailure('application', 'window-drag', error);
    } finally {
      if (active()) press = null;
    }
  }
  // Starting the native move loop on the first press swallows double-clicks.
  scope.event(documentRef, 'pointerdown', event => {
    if (!event.isPrimary) return;
    press = null;
    if (!eligible(event)) return;
    event.preventDefault();
    // Keep receiving moves when the pointer crosses the top edge of the WebView.
    event.target.setPointerCapture(event.pointerId);
    press = { id: event.pointerId, x: event.clientX, y: event.clientY,
      fraction: event.clientX / windowRef.innerWidth, top: event.clientY * windowRef.devicePixelRatio };
  });
  scope.event(documentRef, 'pointermove', event => {
    if (!press || event.pointerId !== press.id) return;
    if (!(event.buttons & 1)) return cancel(event);
    if (press.moving || Math.hypot(event.clientX - press.x, event.clientY - press.y) < 5) return;
    press.moving = true;
    void drag(press);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) scope.event(documentRef, type, cancel, true);
  scope.event(windowRef, 'blur', cancel);
  scope.event(documentRef, 'dblclick', event => {
    if (!eligible(event)) return;
    event.preventDefault();
    void toggleMaximize();
  });
  return () => {
    for (const header of documentRef.querySelectorAll(headers)) {
      header.removeAttribute('data-tauri-drag-region');
      header.style.setProperty('-webkit-app-region', 'no-drag');
    }
  };
}
