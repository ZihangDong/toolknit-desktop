export function bindSortableFileList({
  scope,
  container,
  items,
  render,
  isLocked = () => false
} = {}) {
  if (!scope?.event || !container || !Array.isArray(items) || typeof render !== 'function') return;
  const rows = Array.from(container.querySelectorAll(':scope > .audio-convert-file-item'));
  let draggingIndex = -1;

  const clearDragState = () => {
    draggingIndex = -1;
    for (const row of rows) row.classList.remove('dragging', 'drag-target');
  };

  rows.forEach((row, index) => {
    row.dataset.sortIndex = String(index);
    row.draggable = items.length > 1 && !isLocked();
    row.classList.toggle('is-sortable', row.draggable);

    scope.event(row, 'dragstart', event => {
      const target = event.target instanceof Element ? event.target : null;
      if (!row.draggable || target?.closest('button, input, select, textarea, a')) {
        event.preventDefault();
        return;
      }
      draggingIndex = index;
      row.classList.add('dragging');
      event.dataTransfer?.setData('text/plain', String(index));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    scope.event(row, 'dragend', clearDragState);
    scope.event(row, 'dragover', event => {
      if (draggingIndex < 0 || isLocked()) return;
      event.preventDefault();
      for (const item of rows) item.classList.remove('drag-target');
      if (draggingIndex !== index) row.classList.add('drag-target');
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    });
    scope.event(row, 'drop', event => {
      if (draggingIndex < 0 || isLocked()) return;
      event.preventDefault();
      const from = draggingIndex;
      const to = Number(row.dataset.sortIndex);
      if (!Number.isInteger(to) || from === to || from < 0 || from >= items.length
        || to < 0 || to >= items.length) {
        clearDragState();
        return;
      }
      const [moved] = items.splice(from, 1);
      items.splice(to, 0, moved);
      render();
    });
  });
}

export function bindPointerSortableFileList({
  scope,
  container,
  items,
  render,
  rowSelector = ':scope > .audio-convert-file-item',
  dragFromSelector,
  dropOnRow = false,
  continuousAutoScroll = false,
  isLocked = () => false,
  guardNativeDrop = () => {}
} = {}) {
  if (!scope?.event || !container || !Array.isArray(items) || typeof render !== 'function') return;
  const rows = Array.from(container.querySelectorAll(rowSelector));
  const sortable = rows.length > 1;
  let cancelActiveDrag = null;
  scope.use?.(() => cancelActiveDrag?.());

  const isInsideList = (bounds, x, y) => x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
  const edgeDirection = (bounds, y) => {
    const edgeSize = Math.min(44, bounds.height / 4);
    if (y < bounds.top + edgeSize) return -1;
    if (y > bounds.bottom - edgeSize) return 1;
    return 0;
  };
  const canScroll = direction => direction < 0 ? container.scrollTop > 0
    : direction > 0 && container.scrollTop < container.scrollHeight - container.clientHeight;

  const clearDropTargets = () => {
    for (const row of rows) {
      row.classList.remove('drag-target', 'drag-target-before', 'drag-target-after');
    }
  };

  rows.forEach((row, sourceIndex) => {
    row.draggable = false;
    row.classList.toggle('is-sortable', sortable);
    row.setAttribute('aria-grabbed', 'false');
    if (!sortable) return;

    let activePointerId = null;
    let startX = 0;
    let startY = 0;
    let dragging = false;
    let captureTarget = null;
    let suppressClick = false;
    let destinationIndex = sourceIndex;
    let pointerX = 0, pointerY = 0;
    let scrollFrame = null;
    let lastScrollTime = 0;

    const resolveDestination = (clientX, clientY, listBounds) => {
      clearDropTargets();
      destinationIndex = sourceIndex;
      if (dropOnRow && !isInsideList(listBounds, clientX, clientY)) return;
      let insertionSlot = rows.length;
      for (let index = 0; index < rows.length; index += 1) {
        const bounds = rows[index].getBoundingClientRect();
        if (dropOnRow && clientY >= bounds.top && clientY <= bounds.bottom) {
          insertionSlot = index + (index > sourceIndex ? 1 : 0);
          break;
        }
        if (clientY < bounds.top + bounds.height / 2) {
          insertionSlot = index;
          break;
        }
      }
      destinationIndex = Math.max(
        0,
        Math.min(rows.length - 1, insertionSlot - (sourceIndex < insertionSlot ? 1 : 0))
      );
      if (destinationIndex === sourceIndex) return;
      const marker = insertionSlot >= rows.length ? rows.at(-1) : rows[insertionSlot];
      marker?.classList.add(
        'drag-target',
        insertionSlot >= rows.length ? 'drag-target-after' : 'drag-target-before'
      );
    };

    const stopAutoScroll = () => {
      if (scrollFrame === null) return;
      cancelAnimationFrame(scrollFrame);
      scrollFrame = null;
    };

    const finish = (event, cancelled = false) => {
      if (activePointerId === null || (event && event.pointerId !== activePointerId)) return;
      stopAutoScroll();
      const canMove = dragging && !cancelled && !isLocked();
      if (canMove && dropOnRow) resolveDestination(event.clientX, event.clientY, container.getBoundingClientRect());
      const shouldMove = canMove && destinationIndex !== sourceIndex;
      const pointerId = activePointerId;
      suppressClick = dragging && captureTarget !== row;
      if (dragging || captureTarget === row) guardNativeDrop(250);
      activePointerId = null;
      dragging = false;
      cancelActiveDrag = null;
      try {
        if (captureTarget.hasPointerCapture(pointerId)) captureTarget.releasePointerCapture(pointerId);
      } catch {}
      captureTarget = null;
      row.classList.remove('dragging');
      row.setAttribute('aria-grabbed', 'false');
      container.classList.remove('is-reordering');
      clearDropTargets();
      if (!shouldMove) return;
      const [moved] = items.splice(sourceIndex, 1);
      items.splice(destinationIndex, 0, moved);
      render();
    };

    const scrollAtEdge = time => {
      scrollFrame = null;
      if (isLocked()) {
        finish(null, true);
        return;
      }
      const bounds = container.getBoundingClientRect();
      if (!isInsideList(bounds, pointerX, pointerY)) return;
      const direction = edgeDirection(bounds, pointerY);
      if (!canScroll(direction)) return;
      // Move at about 12 pixels per frame at 60 Hz, and cap jumps after a stalled frame.
      const distance = Math.min(24, Math.max(1, Math.round((time - lastScrollTime) * .72)));
      lastScrollTime = time;
      const previousTop = container.scrollTop;
      container.scrollTop += direction * distance;
      if (container.scrollTop === previousTop) return;
      guardNativeDrop(1000);
      resolveDestination(pointerX, pointerY, bounds);
      if (canScroll(direction)) scrollFrame = requestAnimationFrame(scrollAtEdge);
    };

    scope.event(row, 'pointerdown', event => {
      const target = event.target instanceof Element ? event.target : null;
      const interactive = target?.closest('button, input, select, textarea, a');
      if (event.button !== 0 || isLocked() || cancelActiveDrag
        || (interactive && (!dragFromSelector || !interactive.matches(dragFromSelector)))) return;
      // Capture the button itself so a short click keeps native focus and activation.
      const capture = interactive || row;
      try { capture.setPointerCapture(event.pointerId); } catch { return; }
      captureTarget = capture;
      activePointerId = event.pointerId;
      cancelActiveDrag = () => finish(null, true);
      suppressClick = false;
      startX = event.clientX;
      startY = event.clientY;
      destinationIndex = sourceIndex;
      if (!interactive) {
        event.preventDefault();
        guardNativeDrop(1000);
      }
    });
    scope.event(row, 'pointermove', event => {
      if (activePointerId === null || event.pointerId !== activePointerId) return;
      if (isLocked()) {
        finish(event, true);
        return;
      }
      if (!dragging && Math.hypot(event.clientX - startX, event.clientY - startY) < 5) return;
      event.preventDefault();
      if (!dragging) {
        dragging = true;
        row.classList.add('dragging');
        row.setAttribute('aria-grabbed', 'true');
        container.classList.add('is-reordering');
      }
      guardNativeDrop(1000);
      const listBounds = container.getBoundingClientRect();
      const direction = edgeDirection(listBounds, event.clientY);
      if (continuousAutoScroll) {
        pointerX = event.clientX;
        pointerY = event.clientY;
        if (!isInsideList(listBounds, pointerX, pointerY) || !canScroll(direction)) {
          stopAutoScroll();
        } else if (scrollFrame === null) {
          lastScrollTime = performance.now();
          scrollFrame = requestAnimationFrame(scrollAtEdge);
        }
      } else if (direction) {
        container.scrollTop += direction * 12;
      }
      resolveDestination(event.clientX, event.clientY, listBounds);
    });
    scope.event(row, 'pointerup', event => finish(event));
    scope.event(row, 'pointercancel', event => finish(event, true));
    scope.event(row, 'lostpointercapture', event => {
      if (event.target === captureTarget) finish(event, true);
    });
    if (dragFromSelector) scope.event(row, 'click', event => {
      if (!suppressClick || event.detail === 0) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, { capture: true });
  });
}
