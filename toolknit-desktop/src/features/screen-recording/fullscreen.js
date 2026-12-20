import { getCurrentWindow } from '../../platform/tauri-runtime.js';

// Keep the same video, transform and media clock while the viewing surface expands.
export function createFullscreen({ find, media, scope, isTauri, onViewing, toggle, seekTo, tr }) {
  const player = find('player'), enter = find('fullscreen'), exit = find('exit-fullscreen');
  const bar = find('viewer-controls'), slider = find('viewer-seek');
  const play = find('viewer-play'), mute = find('viewer-mute'), timer = find('viewer-time');
  const doc = player.ownerDocument, view = doc.defaultView;
  const review = find('review-panel');
  const workbench = review.closest('.screen-recording-workbench');
  let active = false, idleTimer, clickTimer, scrollTop = 0;
  let queue = Promise.resolve(), restoreWindow = false;

  function sync(time, label) {
    if (!active) return;
    slider.max = find('seek').max;
    slider.value = String(time);
    timer.textContent = label;
    const sound = tr(media.muted ? 'unmuteEdit' : 'muteEdit');
    if (mute.textContent !== sound) mute.textContent = sound;
  }

  function showControls() {
    if (!active) return;
    clearTimeout(idleTimer);
    player.classList.remove('rec-idle');
    if (!media.paused) idleTimer = setTimeout(() => {
      if (!bar.matches(':active') && !bar.querySelector(':focus-visible')) player.classList.add('rec-idle');
    }, 2200);
  }

  // Serialize window changes so an immediate Escape or a new clip can undo a pending entry.
  function setWindow(expand) {
    queue = queue.then(async () => {
      if (expand) {
        if (!active) return;
        const win = getCurrentWindow();
        if (await win.isFullscreen() || !active) return;
        await win.setFullscreen(true);
        restoreWindow = true;
      } else if (restoreWindow) {
        await getCurrentWindow().setFullscreen(false);
        restoreWindow = false;
      }
    }).catch(() => {
      if (expand && active) leave();
      if (!scope.disposed) {
        const message = find('review-message');
        message.textContent = tr('fullscreenFailed');
        message.hidden = false;
      }
    });
  }

  function leave(restoreFocus = true) {
    clearTimeout(clickTimer);
    if (!active) return;
    active = false;
    clearTimeout(idleTimer);
    if (isTauri) {
      setWindow(false);
      if (player.hasAttribute('popover')) {
        player.hidePopover();
        player.removeAttribute('popover');
      }
    } else if (doc.fullscreenElement === player) {
      void doc.exitFullscreen().catch(() => {});
    }
    player.classList.remove('rec-fullscreen', 'rec-idle');
    bar.hidden = true;
    onViewing?.(false);
    if (restoreFocus && enter.isConnected) {
      player.focus({ preventScroll: true });
      const restoreScroll = () => {
        if (!active && !review.hidden && !scope.disposed && doc.activeElement === player) workbench.scrollTop = scrollTop;
      };
      restoreScroll();
      queue.then(() => view.requestAnimationFrame(restoreScroll));
    }
  }

  function expand() {
    if (active || enter.disabled || scope.disposed) return;
    scrollTop = workbench.scrollTop;
    active = true;
    player.classList.add('rec-fullscreen');
    bar.hidden = false;
    if (isTauri) {
      // WebView2 needs the host window to fill the actual monitor.
      if (player.showPopover) {
        player.setAttribute('popover', 'manual');
        player.showPopover();
      }
      setWindow(true);
    } else {
      player.requestFullscreen?.().catch(() => { if (active) leave(); });
    }
    onViewing?.(true);
    player.focus({ preventScroll: true });
    sync(Number(find('seek').value), find('time').textContent);
    showControls();
  }

  scope.event(enter, 'click', expand);
  scope.event(exit, 'click', () => leave());
  scope.event(play, 'click', toggle);
  scope.event(mute, 'click', () => find('mute').click());
  scope.event(slider, 'input', () => seekTo(Number(slider.value)));
  scope.event(media, 'click', event => {
    clearTimeout(clickTimer);
    if (event.detail < 2) clickTimer = setTimeout(toggle, 250);
  });
  scope.event(media, 'dblclick', () => {
    clearTimeout(clickTimer);
    if (active) leave();
    else expand();
  });
  for (const event of ['pointermove', 'pointerdown', 'pointerup', 'focusin']) scope.event(player, event, showControls);
  for (const event of ['play', 'pause', 'ended']) scope.event(media, event, showControls);
  scope.event(doc, 'fullscreenchange', () => {
    if (!isTauri && active && doc.fullscreenElement !== player) leave();
  });
  // Space is a studio shortcut even after editing a segment or clicking a button.
  // Keep text entry, native selection controls and modal surfaces independent.
  scope.event(view, 'keydown', event => {
    if ((event.code === 'Space' || event.key === ' ') && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
        !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
        !review.closest('[hidden], [inert], [aria-hidden="true"]') && review.getClientRects().length &&
        !doc.querySelector('dialog[open]') &&
        ![...doc.querySelectorAll('[role="dialog"][aria-modal="true"]:not([aria-hidden="true"])')]
          .some(dialog => !dialog.contains(review) && dialog.getClientRects().length) &&
        !event.target.isContentEditable &&
        !event.target.closest?.('input:not([type="range"]), textarea, select, [role="textbox"], [role="combobox"], [role="menu"], [role="listbox"]') &&
        ![...doc.querySelectorAll('[role="menu"], [role="listbox"]')].some(el => el.getClientRects().length) &&
        !find('toggle-play').disabled) {
      event.preventDefault();
      event.stopImmediatePropagation();
      clearTimeout(clickTimer);
      if (active) showControls();
      if (!event.repeat) toggle();
      return;
    }
    if (!active) return;
    showControls();
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      leave();
    } else if (event.key === 'Tab') {
      const order = [play, slider, mute, exit];
      const i = order.indexOf(doc.activeElement);
      if (i === -1 || (event.shiftKey ? i === 0 : i === order.length - 1)) {
        event.preventDefault();
        (event.shiftKey ? exit : play).focus();
      }
    } else if (['ArrowLeft', 'ArrowRight'].includes(event.key) && event.target !== slider) {
      event.preventDefault();
      seekTo(media.currentTime * 1000 + (event.key === 'ArrowLeft' ? -5000 : 5000));
    }
  }, true);
  return { sync, reset: () => leave(false) };
}
