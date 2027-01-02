// SPDX-License-Identifier: MIT
// Copyright 2026 Zihang Dong.
// Licensed under the MIT License; see LICENSE and NOTICE.
import { matchesShortcut } from '../../app/shortcuts.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { createModalSession } from '../../app/modal-runtime.js';
import { createSnapshotHistory } from '../../shared/snapshot-history.js';
import { applyResultEdits, resultTargets, layoutEditedText, editedTextRect, pagePosition, targetLayer } from './core/result-edit.js';
import { measureResultText } from './result-preview.js';
import { wordError } from './core/input.js';
import { readColorExtractorImageDimensions } from '../../color-extractor-core.js';

export function createWordResultEditor({ overlay, byId, tr, enabled, pageNumber, changed, report, resolveInsertedStyle = (text, style) => style,
  fontContext = context => context }) {
  const scope = createLifecycleScope(), context = document.createElement('canvas').getContext('2d');
  let baseline = null, edits = {}, derived = null, selected = null, revision = 0, saved = '{}', loadingImage = false, imageRequest = null;
  let imagePicker = null, drag = null, objectList = null;
  const assets = new Map(), targetCache = new Map();
  const changedKeys = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  const pagesFor = keys => [...new Set(keys.map(key => Number(key.split('/')[0])))];
  const targetsFor = page => {
    if (!page) return [];
    if (!targetCache.has(page.number)) targetCache.set(page.number, resultTargets(page));
    return targetCache.get(page.number);
  };
  const refresh = () => {
    byId('Undo').disabled = !enabled() || !history.canUndo();
    byId('Redo').disabled = !enabled() || !history.canRedo();
    byId('Reset').disabled = !enabled() || !Object.keys(edits).length;
    byId('Replace').disabled = loadingImage || Boolean(imagePicker);
  };
  function retainedImages(includeRedo) {
    const ids = new Set();
    history.forEachSnapshot((snapshot, index) => {
      if (includeRedo || index <= history.index) {
        for (const edit of Object.values(snapshot)) if (edit.type === 'image') ids.add(edit.assetId);
      }
    });
    return ids;
  }
  const history = createSnapshotHistory({ capture: () => structuredClone(edits),
    apply: value => {
      const keys = changedKeys(edits, value);
      edits = structuredClone(value); derived = null; revision++;
      selected = keys.length === 1 && edits[keys[0]]?.type !== 'delete' ? keys[0] : null;
      changed({ pages: pagesFor(keys), reveal: true });
    },
    equals: (left, right) => JSON.stringify(left) === JSON.stringify(right),
    onChange() {
      if (assets.size) {
        const keep = retainedImages(true);
        for (const id of assets.keys()) if (!keep.has(id)) assets.delete(id);
      }
      refresh();
    },
    limit: 30, measure: value => JSON.stringify(value).length * 2, maxBytes: 2 * 1024 * 1024 });
  const modal = createModalSession({ root: byId('EditOverlay'), background: overlay, initialFocus: byId('EditText'), onClose: closeEdit });
  const documentValue = () => baseline ? derived ||= applyResultEdits(baseline, edits) : null;
  const target = () => targetsFor(baseline?.pages.find(page => page.number === pageNumber())).find(value => value.key === selected);
  function commit(key, value, { keepLayout = true } = {}) {
    const previous = edits[key];
    if (keepLayout && value.type !== 'delete' && previous) {
      const { position, layer } = previous;
      if (value.type === 'noop' && (position || layer)) value = { type: 'layout' };
      value = { ...value, position: value.position ?? position, layer: value.layer ?? layer };
      if (value.position) {
        const page = baseline.pages.find(p => p.number === Number(key.split('/')[0]));
        const item = targetsFor(page).find(t => t.key === key);
        value.position = pagePosition(page, editedTextRect(item, value), value.position.x, value.position.y);
      }
    }
    const next = { ...edits, [key]: value };
    if (value.type === 'noop') delete next[key];
    if (JSON.stringify(next) === JSON.stringify(edits)) return;
    const checked = applyResultEdits(baseline, next);
    edits = next; derived = checked; revision++; history.commit(); changed({ pages: [Number(key.split('/')[0])] });
  }
  const coords = point => {
    byId('X').value = Number(point.x.toFixed(2));
    byId('Y').value = Number(point.y.toFixed(2));
  };
  function render() {
    const root = byId('Regions'), existing = new Map([...root.children].map(node => [node.dataset.key,node]));
    const retained = new Set(); let position = 0;
    const currentPage = baseline?.pages.find(page => page.number === pageNumber());
    // A sibling edit dialog makes the workbench inert. Late page/thumbnail
    // rendering must keep its target until the dialog applies or cancels it.
    const editing = byId('EditOverlay').classList.contains('visible') && !byId('EditOverlay').inert;
    const show = Boolean(currentPage && (enabled() || editing) && byId('Structure').getAttribute('aria-pressed') === 'true');
    if (drag && (!show || drag.page !== currentPage || drag.revision !== revision)) clearDrag();
    if (!show || !target()) selected = null;
    const objects = byId('Objects');
    objects.hidden = !show;
    if (!show && objectList) { objectList = null; objects.replaceChildren(); }
    const toggleLabel = byId('Structure').querySelector('[data-i18n]');
    if (toggleLabel) { const key = show ? 'exitEdit' : 'structure'; toggleLabel.dataset.i18n = 'home.pdfWord.' + key; toggleLabel.textContent = tr(key); }
    if (show) {
      const label = tr('objects');
      if (objectList?.page !== currentPage || objectList.revision !== revision || objectList.label !== label) {
        const targets = targetsFor(currentPage).filter(item => edits[item.key]?.type !== 'delete')
          .sort((a, b) => {
            const order = targetLayer(a, edits[a.key]) - targetLayer(b, edits[b.key]);
            // Floating text with equal priority is painted in source order.
            if (order || edits[a.key]?.position) return order;
            return b.rect.width * b.rect.height - a.rect.width * a.rect.height;
          });
        objects.replaceChildren(new Option(label, ''), ...targets.slice().reverse().map((item, i) =>
          new Option((i + 1) + ' · ' + (edits[item.key]?.text || item.text || tr('imageRegion')).slice(0, 60), item.key)));
        objectList = { page: currentPage, revision, label, targets };
      }
      const { targets } = objectList;
      objects.value = selected || '';
      for (const item of targets) {
        const button = existing.get(item.key) || document.createElement('button'); button.type = 'button'; button.className = 'pdf-word-region'; button.dataset.key = item.key; button.dataset.type = item.type;
        const moving = drag?.item === item && drag.position;
        const r = moving ? { ...drag.rect, ...moving } : editedTextRect(item, edits[item.key]);
        if (moving) button.classList.add('is-moving');
        Object.assign(button.style, { left: r.x / currentPage.width * 100 + '%', top: r.y / currentPage.height * 100 + '%', width: r.width / currentPage.width * 100 + '%', height: r.height / currentPage.height * 100 + '%' });
        button.setAttribute('aria-label', item.type === 'text'
          ? tr('textRegion') + ' ' + (edits[item.key]?.text ?? item.text).slice(0, 60) : tr('imageRegion'));
        button.setAttribute('aria-pressed', String(item.key === selected)); retained.add(item.key);
        if(root.children[position]!==button)root.insertBefore(button,root.children[position]||null); position++;
      }
    }
    for(const [key,node]of existing)if(!retained.has(key))node.remove();
    const value = target();
    byId('Selection').hidden = !show || !value || edits[selected]?.type === 'delete';
    byId('SelectionType').textContent = value ? tr(value.type === 'text' ? 'textRegion' : 'imageRegion') : '';
    byId('Edit').hidden = value?.type !== 'text'; byId('Replace').hidden = value?.type !== 'image';
    byId('Position').hidden = value?.type !== 'text';
    if (value?.type === 'text' && !byId('Position').contains(document.activeElement)) coords(drag?.position || editedTextRect(value, edits[selected]));
    refresh();
  }
  scope.event(byId('Objects'), 'change', event => {
    if (enabled()) { selected = event.target.value || null; render(); }
  });
  function arrange(item, changes) {
    if (!item || !enabled()) return;
    try {
      selected = item.key;
      const value = { type: 'layout', ...edits[item.key], ...changes };
      if (!value.position && !value.layer && value.type === 'layout') value.type = 'noop';
      commit(item.key, value, { keepLayout: false });
    } catch (error) { report(error); }
  }
  for (const [id, front] of [['Front', true], ['BackLayer', false]]) {
    scope.event(byId(id), 'click', () => {
      const item = target();
      if (!item) return;
      const targets = objectList.targets;
      if (item === (front ? targets.at(-1) : targets[0])) return;
      const layers = targets.map(t => targetLayer(t, edits[t.key]));
      arrange(item, { layer: front ? Math.max(1, ...layers) + 1 : Math.min(-1, ...layers) - 1 });
    });
  }
  const currentPage = () => baseline?.pages.find(page => page.number === pageNumber());
  const samePosition = (a, b) => a.x.toFixed(2) === b.x.toFixed(2) && a.y.toFixed(2) === b.y.toFixed(2);
  function move(item, position) {
    const edit = edits[item.key], current = editedTextRect(item, edit);
    if (samePosition(current, position)) { render(); coords(current); return; }
    const original = editedTextRect(item, edit && { ...edit, position: undefined });
    const canRejoin = !item.inline || !(edit?.lines?.length > 1);
    arrange(item, { position: canRejoin && samePosition(original, position) ? undefined : position });
    coords(editedTextRect(item, edits[item.key]));
  }
  scope.event(byId('Position'), 'submit', event => {
    event.preventDefault();
    const item = target(), page = currentPage();
    if (!enabled() || !page || item?.type !== 'text') return;
    move(item, pagePosition(page, editedTextRect(item, edits[selected]), byId('X').valueAsNumber, byId('Y').valueAsNumber));
  });
  const regions = byId('Regions');
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  scope.event(overlay, 'keydown', event => {
    if (!Object.hasOwn(arrows, event.key) || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || drag || !enabled()) return;
    // Zoom and coordinate buttons leave the document selection active. Keep
    // arrow navigation native in inputs, the object list and page thumbnails.
    if (event.target.closest('input,textarea,select,[contenteditable="true"],.pdf-editor-tile')) return;
    const item = target();
    if (item?.type !== 'text' || regions.contains(event.target) && event.target.dataset.key !== item.key) return;
    event.preventDefault();
    const rect = editedTextRect(item, edits[item.key]), [x, y] = arrows[event.key], step = event.shiftKey ? 10 : 1;
    move(item, pagePosition(currentPage(), rect, rect.x + x * step, rect.y + y * step));
    // Reordering the region buttons can otherwise drop keyboard focus.
    event.target.focus({ preventScroll: true });
  });
  const point = (event, page) => {
    const box = regions.getBoundingClientRect();
    return { x: (event.clientX - box.left) * page.width / box.width, y: (event.clientY - box.top) * page.height / box.height };
  };
  scope.event(regions, 'pointerdown', event => {
    const button = event.target.closest('[data-type="text"]'), page = currentPage();
    if (!button || !page || !enabled() || event.button !== 0 || !event.isPrimary || event.defaultPrevented) return;
    const item = targetsFor(page).find(t => t.key === button.dataset.key);
    if (!item) return;
    drag = { button, page, item, revision, pointer: event.pointerId, start: point(event, page),
      x: event.clientX, y: event.clientY, rect: editedTextRect(item, edits[item.key]) };
    button.setPointerCapture(event.pointerId);
  });
  scope.event(regions, 'pointermove', event => {
    if (!drag || drag.pointer !== event.pointerId || drag.revision !== revision || drag.page !== currentPage()) return;
    if (!drag.position && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
    const { page, start, rect, button, item } = drag, now = point(event, page);
    if (!drag.position) {
      selected = item.key; render();
      const source = overlay.querySelector('[data-wb-canvas]');
      const ghost = document.createElement('canvas');
      const sx = source.width / page.width, sy = source.height / page.height;
      ghost.width = Math.max(1, Math.round(rect.width * sx));
      ghost.height = Math.max(1, Math.round(rect.height * sy));
      ghost.getContext('2d').drawImage(source, -rect.x * sx, -rect.y * sy);
      button.append(ghost);
    }
    const position = drag.position = pagePosition(page, rect, rect.x + now.x - start.x, rect.y + now.y - start.y);
    button.classList.add('is-moving');
    button.style.left = position.x / page.width * 100 + '%';
    button.style.top = position.y / page.height * 100 + '%';
    coords(position);
  });
  function clearDrag() {
    const done = drag; drag = null;
    done.button.replaceChildren();
    done.button.classList.remove('is-moving');
    if (done.button.hasPointerCapture(done.pointer)) done.button.releasePointerCapture(done.pointer);
    return done;
  }
  const endDrag = event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const done = clearDrag();
    if (!done.position) return;
    if (event.type === 'pointerup' && done.revision === revision && done.page === currentPage() && enabled()) {
      const { page, start, rect } = done, now = point(event, page);
      move(done.item, pagePosition(page, rect, rect.x + now.x - start.x, rect.y + now.y - start.y));
    }
    else render();
  };
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) scope.event(regions, name, endDrag);
  scope.event(window, 'blur', () => { if (drag) { clearDrag(); render(); } });
  function openEdit() {
    const value = target(); if (!enabled() || value?.type !== 'text') return;
    byId('EditText').value = edits[selected]?.text ?? value.text;
    byId('EditError').textContent = ''; modal.open();
  }
  function closeEdit() { modal.close(); render(); }
  function remove() {
    if (!enabled() || !target()) return;
    try { commit(selected, { type: 'delete' }); selected = null; render(); } catch (error) { report(error); }
  }
  scope.event(byId('Regions'), 'click', event => {
    const button = event.target.closest('[data-key]'); if (!enabled() || !button) return;
    selected = button.dataset.key; render();
  });
  scope.event(byId('Regions'), 'dblclick', event => {
    const button = event.target.closest('[data-key]'); if (!button || !enabled()) return;
    selected = button.dataset.key; openEdit();
  });
  scope.event(byId('Edit'), 'click', openEdit);
  scope.event(byId('Delete'), 'click', remove);
  scope.event(byId('Deselect'), 'click', () => { selected = null; render(); });
  scope.event(byId('EditCancel'), 'click', closeEdit);
  scope.event(byId('EditForm'), 'submit', event => {
    event.preventDefault();
    if (!baseline || !target() || byId('EditOverlay').inert) return;
    try {
      const measure = (text, style) => measureResultText(text, style, fontContext(context));
      measure.metrics = (text, style) => measureResultText.metrics(text, style, fontContext(context));
      measure.resolveStyle = resolveInsertedStyle;
      const value = layoutEditedText(target(), byId('EditText').value, measure,
        { page: baseline.pages.find(page => page.number === pageNumber()), edits });
      commit(selected, value); closeEdit();
    } catch (error) { byId('EditError').textContent = tr('error.' + (error?.code || 'edit-text')); }
  });
  function closeImagePicker() {
    imagePicker = null;
    refresh();
  }
  function clearImageWork() {
    if (imagePicker) {
      const input = byId('ImageInput');
      const replacement = input.cloneNode();
      replacement.value = '';
      input.replaceWith(replacement);
    }
    imagePicker = null;
    imageRequest = null;
    loadingImage = false;
  }
  scope.event(byId('Replace'), 'click', () => {
    const value = target();
    if (!enabled() || value?.type !== 'image' || loadingImage || imagePicker) return;
    imagePicker = { value, epoch: revision };
    refresh();
    try {
      const input = byId('ImageInput');
      if (typeof input.showPicker === 'function') input.showPicker();
      else input.click();
    } catch (error) {
      closeImagePicker();
      report(error);
    }
  });
  scope.event(overlay, 'cancel', event => {
    if (event.target === byId('ImageInput')) closeImagePicker();
  }, true);
  scope.event(overlay, 'change', async event => {
    const input = byId('ImageInput');
    if (event.target !== input) return;
    const file = input.files?.[0];
    input.value = '';
    const { value, epoch } = imagePicker || { value: target(), epoch: revision };
    closeImagePicker();
    if (!file || !enabled() || value?.type !== 'image' || loadingImage || epoch !== revision) return;
    loadingImage = true;
    refresh();
    const ticket = imageRequest = Symbol('replacement');
    let bitmap, canvas;
    try {
      if (file.size <= 0 || file.size > 8 * 1024 * 1024 || !['image/png', 'image/jpeg'].includes(file.type)) throw wordError('edit-image');
      const input = new Uint8Array(await file.arrayBuffer());
      const dimensions = readColorExtractorImageDimensions(input);
      if (!dimensions || !(input[0] === 0x89 && input[1] === 0x50 || input[0] === 0xff && input[1] === 0xd8)
        || dimensions.width < 1 || dimensions.height < 1 || dimensions.width > 8192 || dimensions.height > 8192
        || dimensions.width * dimensions.height > 16000000) throw wordError('edit-image');
      if (epoch !== revision || !enabled()) return;
      bitmap = await createImageBitmap(new Blob([input], { type: file.type }));
      if (epoch !== revision || !enabled()) return;
      if (bitmap.width > 8192 || bitmap.height > 8192 || bitmap.width * bitmap.height > 16000000) throw wordError('edit-image');
      canvas = document.createElement('canvas');
      const ratio = Math.min(2, 2048 / Math.max(value.rect.width, value.rect.height));
      canvas.width = Math.max(1, Math.ceil(value.rect.width * ratio)); canvas.height = Math.max(1, Math.ceil(value.rect.height * ratio));
      const fit = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
      canvas.getContext('2d').drawImage(bitmap, (canvas.width - bitmap.width * fit) / 2, (canvas.height - bitmap.height * fit) / 2, bitmap.width * fit, bitmap.height * fit);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw wordError('image');
      const bytes = new Uint8Array(await blob.arrayBuffer()); if (epoch !== revision || !enabled()) return;
      // A successful replacement discards the redo branch. Do not charge
      // its unreachable bitmaps against the next replacement's byte limit.
      const retained = [...retainedImages(false)].reduce((sum, id) => sum + assets.get(id).bytes.length, 0);
      if (bytes.length + retained > 24 * 1024 * 1024) throw wordError('edit-image');
      const id = 'word-edit-' + crypto.randomUUID();
      assets.set(id, { id, bytes, format: 'png' });
      try { commit(value.key, { type: 'image', assetId: id }); } catch (error) { assets.delete(id); throw error; }
      render();
    } catch (error) { if (epoch === revision) report(error); }
    finally {
      bitmap?.close();
      if (canvas) canvas.width = canvas.height = 0;
      if (imageRequest === ticket) {
        imageRequest = null;
        loadingImage = false;
        refresh();
      }
    }
  }, true);
  scope.event(byId('Undo'), 'click', () => { if (enabled()) history.undo(); });
  scope.event(byId('Redo'), 'click', () => { if (enabled()) history.redo(); });
  scope.event(document, 'keydown', event => {
    if (drag && event.key === 'Escape') {
      event.preventDefault(); event.stopImmediatePropagation(); clearDrag(); render(); return;
    }
    if (!enabled() || overlay.inert || event.target.closest?.('input,textarea,select,[contenteditable="true"]')) return;
    const command = matchesShortcut(event, 'undo') ? history.undo : matchesShortcut(event, 'redo') ? history.redo : null;
    if (command) {
      event.preventDefault(); event.stopImmediatePropagation();
      command();
    } else if (selected && matchesShortcut(event, 'remove')) { event.preventDefault(); remove(); }
    else if (selected && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); selected = null; render(); }
  }, true);
  return {
    document: documentValue, render,
    get dirty() { return Object.keys(edits).length > 0; },
    get unsaved() { return JSON.stringify(edits) !== saved; },
    get busy() { return loadingImage; },
    get baseline() { return baseline; },
    get assets() { return assets; },
    editedAssets() { return [...new Set(Object.values(edits).filter(edit => edit.type === 'image').map(edit => edit.assetId))].map(id => assets.get(id)); },
    markSaved() { saved = JSON.stringify(edits); },
    reset() { const pages = pagesFor(Object.keys(edits)); edits = {}; derived = null; selected = null; revision++; history.commit(); changed({ pages }); },
    setBaseline(value) { baseline = value; edits = {}; derived = null; selected = null; revision++; clearImageWork(); saved = '{}'; assets.clear(); targetCache.clear(); history.reset(); render(); },
    clear() { if (drag) clearDrag(); modal.close({ restore: false }); baseline = derived = null; edits = {}; selected = null; revision++; clearImageWork(); saved = '{}'; assets.clear(); targetCache.clear(); history.clear(); render(); },
    dispose() { modal.dispose(); scope.dispose(); assets.clear(); }
  };
}
