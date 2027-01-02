import { matchesShortcut } from '../../app/shortcuts.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { createModalSession } from '../../app/modal-runtime.js';
import { taskCenter } from '../../app/task-center.js';
import { createLocalOcrRuntime } from '../../platform/local-ocr-runtime.js';
import { tauriCorePromise, loadTauriDialog } from '../../platform/tauri-runtime.js';
import { writeUniqueBinaryFile } from '../../platform/binary-output.js';
import { t, onLangChange } from '../../i18n.js';
import { OCR_EDIT_LIMITS, PREVIEW_ZOOM_LEVELS, normalizeRegion, regionsFromOcr, rotateRect, rotatedSize, editError, editOutputName, registerEditFont, removeEditFont, editFontSupportsText, extractRegionText } from './core.js';
import { ensureEditFonts, renderEditedPage, canvasPng, exportEditedPdf, layoutRegion } from './render.js';
import { loadEditPages, releaseEditPages } from './input.js';
import { sampleTextRegion, TEXT_WEIGHT_SAMPLE_LIMIT } from './text-colors.js';
import { estimateSourceBold, splitTextRegion } from './typography.js';
import { mergeTextRegions } from './merge.js';

export function createOcrEditorController({ overlay, isTauri = false, getOutputDir, invokeNative, chooseFile,
  ocrRuntime = createLocalOcrRuntime({ isTauri }), center = taskCenter, refreshIcons = () => {},
  notify = (message, options) => window.showToast?.(message, options) } = {}) {
  const scope = createLifecycleScope(), q = id => overlay.querySelector(`#ocrEdit${id}`), tr = (key,params) => t(`home.ocrEditor.${key}`,params);
  const invoke = async (...args) => (invokeNative || (await tauriCorePromise).invoke)(...args);
  let owner = null, operation = null, pages = [], pageIndex = 0, selected = -1, fileName = '', output = '', disposed = false, notice = null;
  let drag = null, feedback = null, mergeSelection = null;
  const fontFaces = new Map();
  const page = () => pages[pageIndex];
  const modal = createModalSession({ root:overlay, background:document.querySelector('.app'),initialFocus:q('Pick'),
    onClose:() => mergeSelection ? cancelMerge() : close() }); scope.use(modal.dispose);
  const stage = q('Stage'), paper = q('Paper'), boxes = q('Boxes'), zoom = q('Zoom');
  const fields = ['Text','Font','Size','Angle','Foreground','ForegroundMode','Background','X','Y','Width','Height','Direction','Repair','SampleX','SampleY'];
  function setNotice(key,params = {},error = false) {
    notice = { key,params,error };
    renderNotice();
    if (error || ['applied','splitDone','mergeDone','unmergeDone','saved','downloaded'].includes(key)) {
      const message = tr(key,params);
      if (feedback?.message !== message) feedback?.handle?.close();
      feedback = { message, handle:notify(message, { kind:error ? 'error' : 'success' }) };
    }
  }
  function renderNotice() { q('Status').textContent = notice ? tr(notice.key,notice.params) : ''; q('Status').classList.toggle('is-error',!!notice?.error); }
  function report(error) {
    const code = /(?:ocr-edit|ocr):([a-z-]+)/.exec(String(error?.message || error))?.[1] || 'failed';
    const key = `error.${code}`, known = tr(key) !== `home.ocrEditor.${key}`;
    const cancelled = code === 'cancelled' || error?.name === 'AbortError';
    setNotice(cancelled ? 'cancelled' : known ? key : 'error.failed', {}, !cancelled);
  }
  function alive(op) { return operation === op && owner === op.owner && !!owner && !op.abort.signal.aborted; }
  function begin(kind) {
    stopDrag();
    mergeSelection = null;
    const op = { owner,kind,abort:new AbortController(),committing:false };
    op.check = () => { if (!alive(op)) throw editError('cancelled'); };
    operation = op; op.task = center.begin({ label:tr(kind === 'recognize' ? 'recognize' : kind === 'load' ? 'loading' : 'saving'),tool:'ocr-editor',cancel:() => cancel(op) });
    op.timer = setTimeout(() => { if (alive(op) && !op.committing) cancel(op); },180000);
    renderControls(); setNotice(kind === 'load' ? 'loading' : kind === 'recognize' ? 'recognizing' : 'saving'); return op;
  }
  function cancel(op = operation) {
    if (!op || op.committing || op.abort.signal.aborted) return;
    op.abort.abort(); op.renderTask?.cancel(); void op.loadingTask?.destroy().catch(() => {});
    op.task.fail(editError('cancelled')); if (owner === op.owner) setNotice('cancelled');
  }
  function end(op) { clearTimeout(op.timer); if (operation === op) { operation = null; renderControls(); } }
  function renderControls() {
    const busy = !!operation, current = page(), region = current?.regions[selected], merging = !!mergeSelection;
    for (const id of ['Pick','Page','RemoveSource','Zoom','Compare']) q(id).disabled = busy || (id !== 'Pick' && !current);
    q('ClearEdits').disabled = busy || !pages.some(item => item.regions.length || item.rotation);
    for (const id of ['Png','Pdf','Rotate']) q(id).disabled = busy || !current;
    q('Searchable').disabled = busy || !current;
    q('Recognize').disabled = busy || !current || current.regions.length > 0 || (!isTauri && !ocrRuntime.browserAvailable);
    const extracted = current ? extractRegionText(current.regions) : '';
    q('ExtractedText').value = extracted;
    q('CopyText').disabled = busy || !extracted;
    q('TextFile').disabled = busy || !pages.some(item => item.regions.some(region => region.text.trim()));
    q('Add').disabled = busy || !current || current.regions.length >= OCR_EDIT_LIMITS.regions;
    q('Regions').disabled = busy || merging || !current?.regions.length;
    q('Fields').disabled = busy || !region; q('Empty').hidden = !!region;
    q('Split').disabled = merging || (!region?.parts && !region?.text.trim());
    q('Split').textContent = tr(region?.parts ? 'unmerge' : 'split');
    q('SplitHint').hidden = merging || !region || !!region.parts;
    for (const id of [...fields,'Bold','Protect','LoadFont','Apply','Restore','Delete']) q(id).disabled = merging;
    const count = mergeSelection?.size || 0;
    q('Merge').disabled = busy || (merging ? count < 2 : (current?.regions.length || 0) < 2);
    q('Merge').textContent = merging ? tr('mergeSelected',{count}) : tr('merge');
    q('CancelMerge').hidden = !merging;
    q('MergeHint').hidden = !merging;
    q('Undo').disabled = busy || !current?.history.canUndo; q('Redo').disabled = busy || !current?.history.canRedo;
    q('Cancel').hidden = !busy; q('Cancel').disabled = !!operation?.committing || !!operation?.abort.signal.aborted;
    q('Folder').hidden = !output || !isTauri; q('Folder').disabled = busy; q('Output').textContent = output;
    boxes.querySelectorAll('button').forEach((node,index) => {
      node.disabled = busy;
      markBoxSelection(node,index);
    });
  }
  function markBoxSelection(node,index) {
    const active = mergeSelection ? mergeSelection.has(index) : selected === index;
    node.setAttribute('aria-pressed',String(active));
    node.toggleAttribute('data-merge-selected',!!mergeSelection && active);
  }
  function options() {
    q('Page').replaceChildren(...pages.map((_,i) => new Option(tr('pageNumber',{number:i+1,count:pages.length}),String(i)))); q('Page').value = String(pageIndex);
    const current = page();
    q('Regions').replaceChildren(...(current?.regions || []).map((region,index) => new Option(`${index+1}. ${region.text || tr('blank')}`,String(index))));
    q('Regions').value = String(selected);
    q('Source').textContent = current ? `${fileName} · ${current.source.width} × ${current.source.height} px` : '';
  }
  function syncForm() {
    const region = page()?.regions[selected];
    for (const id of fields) q(id).value = region ? region[id[0].toLowerCase()+id.slice(1)] : id === 'Foreground' ? '#111111' : id === 'Background' ? '#ffffff' : '';
    q('Protect').checked = !!region?.protect;
    q('Bold').checked = !!region?.bold;
    q('ForegroundMode').querySelector('[value="sample"]').disabled = !region?.sourceForeground;
    syncColorControls();
    renderControls();
  }
  function syncColorControls() {
    const repair = q('Repair').value;
    q('BackgroundField').hidden = repair !== 'solid';
    q('PatchFields').hidden = repair !== 'patch';
    q('ProtectField').hidden = !repair || repair === 'preserve';
    q('RepairHint').hidden = !repair || repair === 'preserve' || repair === 'solid';
  }
  function fit() {
    const current = page(); if (!current) return;
    const size = rotatedSize(current.source.width,current.source.height,current.rotation);
    const scale = zoom.value === 'fit' ? Math.min(1,Math.max(100,stage.clientWidth - 32) / size.width,Math.max(160,stage.clientHeight - 32) / size.height) : Number(zoom.value);
    paper.style.width = `${size.width * scale}px`;
    paper.style.height = `${size.height * scale}px`;
  }
  function wheelZoom(event) {
    if (!event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    const current = page();
    if (!current || operation || drag) return;
    const before = paper.getBoundingClientRect();
    if (!before.width || !before.height) return;
    const size = rotatedSize(current.source.width, current.source.height, current.rotation);
    const scale = zoom.value === 'fit' ? parseFloat(paper.style.width) / size.width : Number(zoom.value);
    const next = event.deltaY < 0
      ? PREVIEW_ZOOM_LEVELS.find(level => level > scale + .0001)
      : PREVIEW_ZOOM_LEVELS.findLast(level => level < scale - .0001);
    if (next === undefined) return;
    const x = Math.min(1, Math.max(0, (event.clientX - before.left) / before.width));
    const y = Math.min(1, Math.max(0, (event.clientY - before.top) / before.height));
    zoom.value = String(next);
    fit();
    const after = paper.getBoundingClientRect();
    stage.scrollLeft += after.left + x * after.width - event.clientX;
    stage.scrollTop += after.top + y * after.height - event.clientY;
  }
  function positionBox(node, bounds, size) {
    Object.assign(node.style, {
      left:`${bounds.x / size.width * 100}%`, top:`${bounds.y / size.height * 100}%`,
      width:`${bounds.width / size.width * 100}%`, height:`${bounds.height / size.height * 100}%`,
    });
  }
  function draw(rendered) {
    stopDrag();
    const current = page();
    q('Placeholder').hidden = !!current;
    q('PreviewHint').hidden = !current;
    paper.hidden = !current;
    boxes.replaceChildren();
    const target = q('Canvas'); if (!current) { target.width = target.height = 1; return; }
    const result = rendered || renderEditedPage(current,{ original:q('Compare').checked }); target.width = result.width; target.height = result.height; target.getContext('2d').drawImage(result,0,0); result.width = result.height = 1;
    const size = rotatedSize(current.source.width,current.source.height,current.rotation);
    current.regions.forEach((region,index) => {
      const bounds = rotateRect(region,current.source.width,current.source.height,current.rotation), node = document.createElement('button'); node.type = 'button';
      node.dataset.index = String(index); node.dataset.edited = String(region.edited); node.disabled = !!operation; node.setAttribute('aria-label',tr('boxLabel',{number:index+1,text:region.text || tr('blank')}));
      node.dataset.manual = String(region.manual && !region.parts);
      node.toggleAttribute('data-merged',!!region.parts);
      markBoxSelection(node,index);
      positionBox(node, bounds, size);
      boxes.append(node);
    }); fit();
  }
  function select(index) {
    if (operation || index === selected) return;
    stopDrag();
    boxes.children[selected]?.setAttribute('aria-pressed','false');
    selected = index;
    boxes.children[selected]?.setAttribute('aria-pressed','true');
    q('Regions').value = String(index);
    syncForm();
  }
  function remember(rendered, { syncFields = true } = {}) {
    mergeSelection = null;
    const current = page();
    current.history.push({regions:current.regions,rotation:current.rotation});
    output = '';
    options();
    if (syncFields) syncForm();
    else renderControls();
    draw(rendered);
  }
  function startDrag(event) {
    if (operation || drag || mergeSelection || event.button !== 0) return;
    const node = event.target.closest('button[data-manual="true"]');
    if (!node) return;
    const index = Number(node.dataset.index), current = page();
    const region = current.regions[index];
    select(index);
    const size = rotatedSize(current.source.width, current.source.height, current.rotation);
    const bounds = rotateRect(region, current.source.width, current.source.height, current.rotation);
    const rect = paper.getBoundingClientRect();
    drag = { node, index, region, size, bounds, startX:event.clientX, startY:event.clientY,
      offsetX:(event.clientX - rect.left) * size.width / rect.width - bounds.x,
      offsetY:(event.clientY - rect.top) * size.height / rect.height - bounds.y, pointerId:event.pointerId };
    node.setPointerCapture(event.pointerId);
  }
  function moveDrag(event) {
    if (drag?.pointerId !== event.pointerId) return;
    if (!drag.position && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 3) return;
    const { node, size, bounds, offsetX, offsetY } = drag;
    const rect = paper.getBoundingClientRect();
    const x = Math.max(0, Math.min(size.width - bounds.width, (event.clientX - rect.left) * size.width / rect.width - offsetX));
    const y = Math.max(0, Math.min(size.height - bounds.height, (event.clientY - rect.top) * size.height / rect.height - offsetY));
    drag.position = { ...bounds, x, y };
    node.dataset.dragging = '';
    positionBox(node, drag.position, size);
  }
  function stopDrag() {
    if (!drag) return;
    const { node, bounds, size, pointerId } = drag;
    drag = null;
    delete node.dataset.dragging;
    positionBox(node, bounds, size);
    if (node.hasPointerCapture(pointerId)) node.releasePointerCapture(pointerId);
  }
  function finishDrag(event) {
    if (drag?.pointerId !== event.pointerId) return;
    moveDrag(event);
    const { index, region, position, size } = drag;
    stopDrag();
    if (!position) return;
    const current = page(), { width, height } = current.source;
    const sourceBounds = rotateRect(position, size.width, size.height, (360 - current.rotation) % 360);
    const x = Math.max(0, Math.min(width - region.width, Math.round(sourceBounds.x * 10) / 10));
    const y = Math.max(0, Math.min(height - region.height, Math.round(sourceBounds.y * 10) / 10));
    if (x === region.x && y === region.y) return;
    try {
      const moved = normalizeRegion({ ...region, x, y }, width, height);
      const regions = current.regions.with(index, moved);
      const preview = renderEditedPage({ ...current, regions });
      current.regions = regions;
      q('Compare').checked = false;
      q('X').value = String(x);
      q('Y').value = String(y);
      remember(preview, { syncFields:false });
      boxes.children[index]?.focus({ preventScroll:true });
    } catch (error) { report(error); }
  }
  function sampleRegion(source, region, estimateWeight = false) {
    const sampled = sampleTextRegion(source, region, Boolean(region.original), estimateWeight);
    region.background = sampled.background;
    if (sampled.foreground) {
      region.sourceForeground = sampled.foreground;
      region.foreground = sampled.foreground;
      region.foregroundMode = 'sample';
    }
    if (estimateWeight) region.bold = region.sourceBold =
      estimateSourceBold(region.original, sampled.ink) ?? region.sourceBold;
  }
  async function importFile(file) {
    if (!owner || operation || disposed || !file) return;
    const op = begin('load'); let loaded;
    try {
      await ensureEditFonts(); op.check(); loaded = await loadEditPages(file,{invoke,operation:op,check:op.check,progress:value=>op.task.progress(value)}); op.check();
      releaseEditPages(pages); pages = loaded; loaded = null; pageIndex = 0; selected = -1; fileName = file.name; output = ''; q('Compare').checked = false; q('Zoom').value = 'fit';
      options(); syncForm(); draw(); setNotice('loaded',{count:pages.length}); op.task.finish();
    } catch (error) { if (loaded) releaseEditPages(loaded); op.task.fail(error); if (owner === op.owner) report(error); }
    finally { end(op); }
  }
  async function pick() {
    if (!owner || operation) return;
    if (!isTauri) { q('FileInput').click(); return; }
    const token = owner;
    try { const choose = chooseFile || (options => loadTauriDialog().then(api=>api.open(options))); const path = await choose({multiple:false,filters:[{name:'Image / PDF',extensions:['png','jpg','jpeg','webp','bmp','pdf']}]}); if (path && owner === token) await importFile({path,name:path.split(/[\\/]/).pop()}); } catch (error) { if (owner === token) report(error); }
  }
  async function recognize() {
    const current = page(); if (!current || operation || current.regions.length) return;
    const op = begin('recognize');
    try {
      // First-use model installation has its own download lifecycle; do not time it as inference.
      clearTimeout(op.timer);
      await ocrRuntime.ensure(op.abort.signal); op.check();
      op.timer = setTimeout(() => { if (alive(op)) cancel(op); },150000);
      const data = current.source.toDataURL('image/png'); if (data.length > 34 * 1024 * 1024) throw editError('size');
      const result = await ocrRuntime.recognize(data,op.abort.signal); op.check();
      const regions = regionsFromOcr(result,current.source.width,current.source.height);
      let weightBudget = 4_000_000;
      for (const region of regions) {
        const area = (Math.ceil(region.width) + 1) * (Math.ceil(region.height) + 1);
        const estimateWeight = !region.sourceBold && area <= Math.min(TEXT_WEIGHT_SAMPLE_LIMIT, weightBudget);
        if (estimateWeight) weightBudget -= area;
        sampleRegion(current.source, region, estimateWeight);
      }
      current.regions = regions; selected = regions.length ? 0 : -1; remember(); setNotice('recognized',{count:regions.length}); op.task.finish();
    } catch (error) { op.task.fail(error); if (owner === op.owner) report(error); }
    finally { end(op); }
  }
  function add() {
    const current = page(); if (!current || operation || current.regions.length >= OCR_EDIT_LIMITS.regions) return;
    const width = Math.min(240,current.source.width),height = Math.min(64,current.source.height);
    if (width < 2 || height < 2) { report(editError('geometry')); return; }
    const region = normalizeRegion({x:0,y:0,width,height,text:'',repair:'preserve',size:Math.max(4,Math.min(24,height*.8)),manual:true},current.source.width,current.source.height);
    sampleRegion(current.source, region);
    current.regions.push(region); selected = current.regions.length - 1; remember(); q('Text').focus();
  }
  function apply() {
    const current = page(), old = current?.regions[selected]; if (!old || operation) return;
    try {
      const values = Object.fromEntries(fields.map(id=>[id[0].toLowerCase()+id.slice(1),q(id).value]));
      const region = normalizeRegion({...old,...values,bold:q('Bold').checked,protect:values.repair !== 'preserve' && q('Protect').checked,edited:true},current.source.width,current.source.height);
      if (!editFontSupportsText(region.font, region.text)) throw editError('font-glyph');
      if (layoutRegion(q('Canvas').getContext('2d'),region).overflow) throw editError('overflow');
      const regions = current.regions.with(selected, region);
      const preview = renderEditedPage({ ...current, regions });
      current.regions = regions; q('Compare').checked = false; remember(preview); setNotice('applied');
    } catch (error) { report(error); }
  }
  function hasDraft(region) {
    return fields.some(id => q(id).value !== String(region[id[0].toLowerCase()+id.slice(1)])) ||
      q('Bold').checked !== region.bold || q('Protect').checked !== region.protect;
  }
  function split() {
    const current = page(), region = current?.regions[selected];
    if (!region || operation) return;
    const text = q('Text');
    const start = text.selectionStart, end = text.selectionEnd;
    try {
      if (hasDraft(region)) throw editError('split-draft');
      if (region.parts) {
        current.regions = current.regions.toSpliced(selected, 1, ...region.parts);
        remember();
        setNotice('unmergeDone');
        return;
      }
      const parts = splitTextRegion(current.source, region, start, end);
      if (current.regions.length + parts.length - 1 > OCR_EDIT_LIMITS.regions) throw editError('split-limit');
      if (!region.edited && region.original) {
        for (const part of parts) sampleRegion(current.source, part, true);
      }
      const regions = current.regions.toSpliced(selected, 1, ...parts);
      const preview = renderEditedPage({ ...current, regions }, { original:q('Compare').checked });
      current.regions = regions;
      if (start > 0) selected++;
      remember(preview);
      setNotice('splitDone', { count:parts.length });
    } catch (error) { report(error); }
  }
  function cancelMerge() {
    mergeSelection = null;
    renderControls();
    q('Merge').focus();
  }
  function merge() {
    const current = page(), region = current?.regions[selected];
    if (!current || operation) return;
    try {
      if (region && hasDraft(region)) throw editError('merge-draft');
      if (!mergeSelection) {
        stopDrag();
        mergeSelection = new Set(region ? [selected] : []);
        renderControls();
        boxes.children[selected >= 0 ? selected : 0]?.focus({ preventScroll:true });
        return;
      }
      const count = mergeSelection.size;
      const { regions, index } = mergeTextRegions(current.source, current.regions, mergeSelection);
      const preview = renderEditedPage({ ...current, regions }, { original:q('Compare').checked });
      current.regions = regions;
      selected = index;
      remember(preview);
      setNotice('mergeDone',{count});
      q('Text').focus({ preventScroll:true });
    } catch (error) { report(error); }
  }
  async function loadFont(file) {
    if (!owner || operation || !file) return;
    const op = begin('load'); let face, id;
    try {
      if (!/\.(ttf|otf)$/i.test(file.name) || file.size < 12 || file.size > 16 * 1024 * 1024 || fontFaces.size >= 8) throw editError('font-file');
      const bytes = await file.arrayBuffer(); op.check();
      if (bytes.byteLength !== file.size) throw editError('font-file');
      const family = `ToolKnitLocal${crypto.randomUUID().replaceAll('-','')}`;
      const { default: fontkit } = await import('../../pdf-lib-fontkit.js'); op.check();
      const parsed = fontkit.create(new Uint8Array(bytes));
      if (typeof parsed.hasGlyphForCodePoint !== 'function' || !(parsed.unitsPerEm > 0)) throw editError('font-file');
      face = await new FontFace(family, bytes).load(); op.check();
      document.fonts.add(face); id = registerEditFont(family, code => parsed.hasGlyphForCodePoint(code)); fontFaces.set(id, face);
      const option = new Option(file.name, id); option.dataset.local = 'true'; q('Font').append(option); q('Font').value = id;
      setNotice('fontLoaded'); op.task.finish();
    } catch (error) { if (face && !id) document.fonts.delete(face); op.task.fail(error); if (owner === op.owner) report(error); }
    finally { end(op); }
  }
  function history(direction) { const current = page(); if (!current || operation) return; mergeSelection = null; Object.assign(current,current.history[direction]()); selected = Math.min(selected,current.regions.length-1); output = ''; options(); syncForm(); draw(); setNotice(direction); }
  async function save(extension) {
    if (!page() || operation || !owner) return;
    const op = begin('save');
    try {
      let bytes;
      if (extension === 'txt') {
        bytes = new TextEncoder().encode(pages.map(item => extractRegionText(item.regions)).join('\n\n\f\n\n'));
      } else {
        await ensureEditFonts(); op.check();
        if (extension === 'pdf') bytes = await exportEditedPdf(pages,{
          searchable:q('Searchable').checked,check:op.check,progress:value=>op.task.progress(value),
        });
        else { const canvas = renderEditedPage(page()); try { bytes = new Uint8Array(await (await canvasPng(canvas)).arrayBuffer()); } finally { canvas.width = canvas.height = 1; } }
      }
      op.check(); if (!bytes.length || bytes.length > OCR_EDIT_LIMITS.outputBytes) throw editError('output');
      const name = editOutputName(fileName,extension,extension === 'png' && pages.length > 1 ? pageIndex+1 : undefined);
      let path = '';
      if (isTauri) {
        const directory = await getOutputDir('OCR_Edits'); op.check(); op.committing = true; op.task.disableCancellation(); renderControls();
        path = await writeUniqueBinaryFile(invoke,{directory,fileName:name,bytes});
      } else {
        op.check(); const url = URL.createObjectURL(new Blob([bytes],{type:extension === 'txt' ? 'text/plain;charset=utf-8' : extension === 'pdf' ? 'application/pdf' : 'image/png'}));
        const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(()=>URL.revokeObjectURL(url),1500);
      }
      op.task.finish({outputs:path ? [path] : []});
      if (owner === op.owner) { output = path; setNotice(isTauri ? 'saved' : 'downloaded'); }
    } catch (error) { op.task.fail(error); if (owner === op.owner) report(error); }
    finally { end(op); }
  }
  function clearEdits() {
    if (q('ClearEdits').disabled) return;
    for (const item of pages) {
      item.regions = [];
      item.rotation = 0;
      item.history.push({ regions:item.regions, rotation:item.rotation });
    }
    selected = -1;
    mergeSelection = null;
    output = '';
    q('Compare').checked = false;
    options();
    syncForm();
    draw();
    setNotice('editsCleared');
    q('Stage').focus({ preventScroll:true });
  }
  function unloadSource() { if (operation) return; releaseEditPages(pages); pages = []; selected = -1; mergeSelection = null; pageIndex = 0; fileName = ''; output = ''; notice = null; q('Searchable').checked = false; options(); syncForm(); draw(); renderNotice(); }
  function translate() { overlay.querySelectorAll('[data-i18n]').forEach(node=>{node.textContent = t(node.dataset.i18n);}); q('Foreground').setAttribute('aria-label', tr('foreground')); options(); renderControls(); renderNotice(); draw(); }
  for (const [id,fn] of [['Pick',pick],['Recognize',recognize],['Png',()=>save('png')],['Pdf',()=>save('pdf')],['TextFile',()=>save('txt')]]) scope.event(q(id),'click',()=>{void Promise.resolve().then(fn).catch(report);});
  scope.event(q('CopyText'),'click',async()=>{
    const session = owner;
    try { await navigator.clipboard.writeText(q('ExtractedText').value); if (session && owner === session) setNotice('textCopied'); }
    catch { if (session && owner === session) setNotice('textCopyFailed',{},true); }
  });
  scope.event(q('Cancel'),'click',()=>{cancel();renderControls();}); scope.event(q('Add'),'click',add); scope.event(q('Apply'),'click',apply); scope.event(q('Undo'),'click',()=>history('undo')); scope.event(q('Redo'),'click',()=>history('redo'));
  scope.event(q('ClearEdits'),'click',clearEdits);
  scope.event(q('RemoveSource'),'click',()=>{unloadSource();q('Pick').focus();});
  scope.event(q('Restore'),'click',()=>{
    const region = page()?.regions[selected];
    if (!region || operation) return;
    for (const part of [region,...(region.parts || [])]) {
      part.edited = false;
      part.text = part.original;
      part.bold = part.sourceBold;
    }
    remember();
    setNotice('restored');
  });
  scope.event(q('Split'),'click',split);
  scope.event(q('Merge'),'click',merge);
  scope.event(q('CancelMerge'),'click',cancelMerge);
  scope.event(q('Delete'),'click',()=>{if (selected >= 0 && !operation) {page().regions.splice(selected,1);selected=Math.min(selected,page().regions.length-1);remember();}});
  scope.event(q('Rotate'),'click',()=>{if (page() && !operation) {page().rotation=(page().rotation+90)%360;remember();}});
  scope.event(q('Regions'),'change',()=>select(Number(q('Regions').value)));
  scope.event(q('Repair'),'change',syncColorControls);
  scope.event(q('Foreground'),'input',()=>{ q('ForegroundMode').value = 'custom'; });
  scope.event(q('ForegroundMode'),'change',()=>{
    const sampled = page()?.regions[selected]?.sourceForeground;
    if (sampled && q('ForegroundMode').value === 'sample') q('Foreground').value = sampled;
  });
  scope.event(boxes,'click',event=>{
    const node = event.target.closest('[data-index]');
    if (!node || operation) return;
    const index = Number(node.dataset.index);
    if (!mergeSelection) { select(index); return; }
    if (!mergeSelection.delete(index)) mergeSelection.add(index);
    renderControls();
  });
  scope.event(boxes,'pointerdown',startDrag);
  scope.event(boxes,'pointermove',moveDrag);
  scope.event(boxes,'pointerup',finishDrag);
  for (const type of ['pointercancel','lostpointercapture']) {
    scope.event(boxes,type,event=>{if (drag?.pointerId === event.pointerId) stopDrag();});
  }
  scope.event(q('Page'),'change',()=>{if(!operation){pageIndex=Number(q('Page').value);selected=-1;mergeSelection=null;options();syncForm();draw();}});
  scope.event(q('Compare'),'change',()=>draw());
  scope.event(zoom,'change',()=>{stopDrag();fit();});
  scope.event(stage,'wheel',wheelZoom,{passive:false});
  scope.event(q('JumpPreview'),'click',()=>{q('PreviewTitle').scrollIntoView({block:'start'});q('Stage').focus({preventScroll:true});});
  scope.event(q('JumpSettings'),'click',()=>{q('Title').scrollIntoView({block:'start'});q('Pick').focus({preventScroll:true});});
  scope.event(q('FileInput'),'change',()=>{const file=q('FileInput').files?.[0];q('FileInput').value='';void importFile(file);});
  scope.event(q('LoadFont'),'click',()=>q('FontInput').click());
  scope.event(q('FontInput'),'change',()=>{const file=q('FontInput').files?.[0];q('FontInput').value='';void loadFont(file);});
  scope.event(q('Folder'),'click',()=>{
    const token = owner;
    if (output) void invoke('open_path',{path:output}).catch(()=>{
      if (owner === token) setNotice('error.folder',{},true);
    });
  });
  overlay.querySelectorAll('[data-ocr-edit-close]').forEach(node=>scope.event(node,'click',close));
  scope.event(overlay, 'keydown', event => {
    if (event.target.closest('input,textarea,select')) return;
    const action = matchesShortcut(event, 'undo') ? 'undo' : matchesShortcut(event, 'redo') ? 'redo' : null;
    if (action) { event.preventDefault(); history(action); }
  });
  const observer = new ResizeObserver(fit); observer.observe(stage); scope.use(()=>observer.disconnect()); scope.use(onLangChange(translate));
  function open() {if(disposed || close() === false)return false;owner={};modal.open();translate();refreshIcons();if(!isTauri)setNotice('browserMode');return true;}
  function close() {
    if (operation?.committing) { setNotice('saving'); return false; }
    if (operation) {
      cancel(operation);
      clearTimeout(operation.timer);
    }
    operation = null;
    owner = null;
    feedback?.handle?.close();
    feedback = null;
    unloadSource();
    for (const [id,face] of fontFaces) { document.fonts.delete(face); removeEditFont(id); }
    fontFaces.clear();
    q('Font').querySelectorAll('[data-local]').forEach(option=>option.remove());
    modal.close();
    return true;
  }
  translate(); return {open,close,importFile,get busy(){return !!operation;},dispose(){if(disposed || close()===false)return;disposed=true;scope.dispose();}};
}
