import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { setModalInteractivity } from '../../app/modal-runtime.js';
import { moveFocusOutOfHiddenRegion } from '../../shared/tool-page-shell.js';
import { bindPointerSortableFileList } from '../../shared/sortable-file-list.js';
import { onLangChange, t } from '../../i18n.js';
import { applyBatchJob, outputPlan, saveItems, startBatchJob } from './core.js';
import { makePage, importFile } from './media.js';
import { createBridge } from './bridge.js';
import { setupDevices } from './devices.js';
import { samplePlan, scanSamples } from './demo.js';
import './scan.css';

export function initDocumentScanTool({ overlay, isTauri = false, refreshIcons = () => {}, bridge = createBridge(isTauri) }) {
  const scope = createLifecycleScope();
  const q = id => overlay.querySelector('#ds-' + id);
  const listen = (id, event, handler) => scope.event(q(id), event, handler);
  const tr = (key, vars) => t('home.documentScan.' + key, vars);
  const describe = (error, fallback) => {
    const code = String(error?.message || error);
    if (code === 'pdf-scan:output-large') return tr('error.output');
    const key = 'error.' + code, text = tr(key);
    return text === 'home.documentScan.' + key ? tr('error.' + fallback) + ' ' + code : text;
  };
  let pages = [], selected = null, undo = null, pending = null, activeJob = null;
  let folder = '', results = [], plan = null, busy = false, listScope, fit = true, visible = false;
  let comparing = false;
  const previewPage = () => pending && !comparing ? pending.incoming[0] : selected;
  const locked = () => busy || !!pending;
  const devices = setupDevices({ q, tr, bridge, scope, listen, sync, describe });
  const status = (text = '', error = false) => {
    q('status').textContent = text;
    q('status').classList.toggle('ds-error', error);
  };
  function sync() {
    const device = devices.selected();
    q('count').textContent = tr('pages', { count: pages.length });
    for (const id of ['import','clear','filter','mode','save','retry','name','format','folder','range','exportTab']) q(id).disabled = locked();
    q('manage').disabled = !!activeJob;
    q('demo').disabled = locked();
    q('progress').hidden = !activeJob;
    q('mascot').hidden = !busy;
    if (activeJob) {
      if (activeJob.sample) {
        q('progress').max = activeJob.sample.count;
        q('progress').value = activeJob.incoming.length;
      } else q('progress').removeAttribute('value');
    }
    q('clear').disabled ||= !pages.length;
    q('save').disabled ||= !pages.length || !!plan;
    q('undo').disabled = locked() || !undo;
    q('zoom').disabled = !selected;
    for (const id of ['remove','rotate']) q(id).disabled = locked() || !selected;
    for (const option of q('mode').options) option.disabled = !selected && option.value !== 'append';
    if (!selected) q('mode').value = 'append';
    q('start').disabled = locked() || !device?.sources || !!device.changed;
    q('start').hidden = !!activeJob;
    q('cancel').hidden = !activeJob;
    q('cancel').disabled = !!activeJob?.cancelled;
    q('review').hidden = !pending;
    const replacing = q('mode').value === 'replace';
    const single = replacing || !device?.settings?.feeder;
    q('sheets').disabled = locked() || single;
    if (single) q('sheets').value = '1';
    q('event').disabled = locked();
    q('duplex').disabled = replacing;
    q('duplex').checked = !replacing && Boolean(device?.settings?.duplex);
    q('folder').hidden = !bridge.native;
    q('retry').hidden = !!plan || !results.some(item => item.error);
    q('conflicts').hidden = !plan;
    for (const id of ['back','rename','overwrite']) q(id).disabled = locked();
    for (const row of q('list').children) row.querySelector('input').disabled = locked();
  }
  function tab(exporting) {
    q('scanPanel').hidden = exporting;
    q('exportPanel').hidden = !exporting;
    q('scanTab').setAttribute('aria-pressed', String(!exporting));
    q('exportTab').setAttribute('aria-pressed', String(exporting));
  }
  function invalidate() {
    results = [];
    plan = null;
    q('results').replaceChildren();
    sync();
  }
  function changed() {
    undo = null;
    status();
    invalidate();
  }

  function sizePreview() {
    const page = previewPage();
    if (!page) return;
    const swap = page.rotation % 180;
    const w = swap ? page.height : page.width, h = swap ? page.width : page.height;
    const scale = fit ? Math.max(.01, Math.min((q('stage').clientWidth - 44) / w, (q('stage').clientHeight - 24) / h)) : 1;
    const image = q('preview');
    image.style.width = page.width * scale + 'px';
    image.style.height = page.height * scale + 'px';
    image.style.transform = 'translate(-50%,-50%) rotate(' + page.rotation + 'deg)';
    image.parentElement.style.setProperty('--ds-width', w * scale + 'px');
    image.parentElement.style.setProperty('--ds-height', h * scale + 'px');
  }
  function display(scroll = false) {
    const page = previewPage();
    q('empty').hidden = !!page;
    q('paperBox').hidden = !page;
    fit = true;
    if (page) {
      const previewUrl = URL.createObjectURL(page.blob);
      q('preview').src = previewUrl;
      listScope.use(() => URL.revokeObjectURL(previewUrl));
      sizePreview();
      q('compare').querySelector('span').textContent = tr(comparing ? 'newPage' : 'original');
      q('compare').title = q('compare').querySelector('span').textContent;
      q('compare').setAttribute('aria-label', q('compare').title);
      q('caption').textContent = pending ? tr(comparing ? 'originalPreview' : 'review', { label: page.label }) :
        tr('page', { n: pages.indexOf(selected) + 1 }) + ' · ' + page.label;
    } else {
      q('preview').removeAttribute('src');
      q('caption').textContent = '';
    }
    if (scroll) q('list').querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }
  function render(scroll = false) {
    const filter = q('filter').value;
    const sources = new Map(pages.map(p => [p.deviceId || 'local', p.deviceId ? p.label : tr('local')]));
    q('filter').replaceChildren(new Option(tr('filter'), ''), ...Array.from(sources, ([id, name]) => new Option(name, id)));
    if (sources.has(filter)) q('filter').value = filter;
    const current = q('filter').value;
    const items = current ? pages.filter(p => (p.deviceId || 'local') === current) : pages;
    if (!items.includes(selected)) selected = items[0] || null;
    const top = q('list').scrollTop;
    listScope?.dispose();
    listScope = createLifecycleScope();
    q('list').replaceChildren();
    for (const page of items) {
      const n = pages.indexOf(page) + 1;
      const row = document.createElement('article');
      row.className = 'ds-row' + (page === selected ? ' active' : '');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = page.checked;
      check.setAttribute('aria-label', tr('page', { n }));
      listScope.event(check, 'change', () => {
        page.checked = check.checked;
        q('range').value = 'checked';
        invalidate();
      });
      const button = document.createElement('button');
      button.className = 'ds-select';
      button.title = page.label;
      button.setAttribute('aria-pressed', String(page === selected));
      const image = new Image();
      image.src = URL.createObjectURL(page.thumb);
      image.alt = '';
      image.draggable = false;
      image.style.transform = 'rotate(' + page.rotation + 'deg)';
      listScope.use(() => URL.revokeObjectURL(image.src));
      const caption = document.createElement('span'), number = document.createElement('b');
      number.textContent = tr('page', { n });
      caption.append(number, page.label);
      button.append(image, caption);
      row.append(check, button);
      q('list').append(row);
      listScope.event(button, 'click', () => {
        if (locked()) return;
        selected = page;
        render();
      });
      listScope.event(button, 'keydown', event => {
        if (current || locked() || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        const target = n - 1 + (event.key === 'ArrowDown' ? 1 : -1);
        if (!pages[target]) return;
        event.preventDefault();
        pages.splice(n - 1, 1);
        pages.splice(target, 0, page);
        selected = page;
        changed();
        render(true);
        q('list').querySelector('.active button').focus();
      });
    }
    if (!current) bindPointerSortableFileList({
      scope: listScope, container: q('list'), items: pages, rowSelector: ':scope > .ds-row',
      dragFromSelector: '.ds-select', dropOnRow: true, continuousAutoScroll: true, isLocked: locked,
      render: () => { changed(); render(); }
    });
    q('list').scrollTop = top;
    display(scroll);
    sync();
  }

  listen('import', 'click', () => q('input').click());
  listen('input', 'change', async () => {
    const files = [...q('input').files];
    q('input').value = '';
    if (locked() || !files.length) return;
    busy = true;
    sync();
    const failures = [];
    let first;
    try {
      for (const file of files) {
        status(tr('importProgress', { name: file.name }));
        try {
          const imported = await importFile(file, 100 - pages.length);
          if (scope.disposed) return;
          first ||= imported[0];
          pages.push(...imported);
        } catch (error) { failures.push(file.name + ' · ' + describe(error, 'read')); }
      }
      if (first) {
        changed();
        selected = first;
        q('filter').value = '';
        q('mode').value = 'append';
      }
      status(failures.join('\n'), failures.length > 0);
    } finally { busy = false; if (!scope.disposed) render(true); }
  });
  listen('filter', 'change', () => render(true));
  listen('mode', 'change', sync);
  listen('rotate', 'click', () => { selected.rotation = (selected.rotation + 90) % 360; changed(); render(); });
  listen('zoom', 'click', () => { fit = !fit; sizePreview(); });
  listen('remove', 'click', () => {
    const index = pages.indexOf(selected);
    pages.splice(index, 1);
    selected = pages[index] || pages.at(-1);
    changed();
    render(true);
  });
  listen('clear', 'click', () => {
    if (!window.confirm(tr('clearAsk'))) return;
    pages = [];
    changed();
    render();
  });
  listen('undo', 'click', () => {
    pages = undo.before;
    selected = undo.selected;
    q('filter').value = '';
    changed();
    render(true);
  });
  listen('scanTab', 'click', () => tab(false));
  listen('exportTab', 'click', () => tab(true));

  function commit(job) {
    ({ pages, selected } = applyBatchJob(job, true));
    undo = job.mode === 'append' ? null : { before: job.before, selected: job.selected };
    q('mode').value = 'append';
    q('filter').value = '';
    pending = null;
    invalidate();
    render(true);
  }
  listen('compare', 'click', () => { comparing = !comparing; render(); });
  listen('accept', 'click', () => { comparing = false; commit(pending); status(); });
  listen('keep', 'click', () => { pending = null; comparing = false; status(); render(true); });
  function cancel() {
    const job = activeJob;
    if (!job || job.cancelled) return;
    job.cancelled = true;
    status(job.label + ' · ' + tr('cancelling'));
    sync();
    if (job.sample) { job.sample.controller.abort(); return; }
    bridge.cancel(job.id).catch(error => {
      if (activeJob === job) { job.cancelled = false; status(describe(error, 'driver'), true); sync(); }
    });
  }
  listen('cancel', 'click', cancel);
  listen('start', 'click', async () => {
    if (locked()) return;
    let job;
    try {
      job = startBatchJob(pages, selected, q('mode').value, devices.selected());
      if (devices.isSample()) {
        job.sample = samplePlan(job, q('sheets').valueAsNumber, q('event').value);
        job.label += ' · ' + tr('demo');
        q('event').value = 'normal';
      }
    } catch (error) { status(describe(error, 'driver'), true); return; }
    job.id = crypto.randomUUID();
    busy = true;
    activeJob = job;
    q('manager').hidden = true;
    plan = null;
    sync();
    const progress = () => tr('received', { label: job.label,
      n: job.sample ? job.incoming.length + ' / ' + job.sample.count : job.incoming.length });
    status(progress());
    let failure = '';
    try {
      const receive = async blob => {
        if (job.incoming.length >= job.settings.limit) throw new Error('limit');
        const page = await makePage(blob, job.label, job.deviceId, job.settings.dpi);
        if (scope.disposed || activeJob !== job) return;
        job.incoming.push(page);
        if (job.mode !== 'replace') {
          ({ pages, selected } = applyBatchJob(job));
          q('filter').value = '';
          render(true);
        }
        status(progress());
      };
      if (job.sample) await scanSamples(job, receive);
      else await bridge.scan(job.id, job.deviceId, job.settings, receive);
      if (job.cancelled) throw new Error('cancelled');
      if (!job.incoming.length) throw new Error('empty');
    } catch (error) {
      failure = describe(error, 'driver');
      if (['offline','settings'].includes(String(error?.message || error))) devices.offline(job.deviceId, failure);
    } finally {
      activeJob = null;
      busy = false;
      if (!scope.disposed) {
        if (job.mode === 'replace') {
          if (!failure) pending = job;
        } else if (job.incoming.length) commit(job);
        status(progress() + (failure ? '\n' + failure : ''), !!failure);
        if (job.mode === 'replace' || !job.incoming.length) render(true);
      }
    }
  });

  async function chooseFolder() {
    try {
      const path = await bridge.folder();
      if (!path) return false;
      folder = path;
      q('path').textContent = path;
      plan = null;
      sync();
      return true;
    } catch (error) { status(describe(error, 'folder'), true); return false; }
  }
  function showResults() {
    q('results').replaceChildren();
    for (const result of results) {
      const row = document.createElement('div');
      row.textContent = result.name + ' · ' + (result.error ? describe(result.error, 'write') : tr('success'));
      row.classList.toggle('ds-error', !!result.error);
      if (bridge.native && result.path) {
        row.append(document.createElement('br'));
        for (const key of ['open','reveal']) {
          const button = document.createElement('button');
          button.textContent = tr(key);
          button.onclick = () => bridge.open(result.path, key === 'reveal').catch(error => status(describe(error, 'open'), true));
          row.append(button);
        }
      }
      q('results').append(row);
    }
  }
  async function save(retry = false, approved = null) {
    if (locked()) return;
    busy = true;
    sync();
    status();
    try {
      const items = approved?.items || (retry ? results.filter(item => item.error).map(({ name, pages, format }) => ({ name, pages, format })) :
        outputPlan(pages, q('range').value === 'checked', q('name').value, q('format').value));
      if (bridge.native && !folder && !await chooseFolder()) return;
      const conflicts = approved?.conflicts || await bridge.conflicts(folder, items.map(item => item.name));
      if (!approved && conflicts.length) {
        plan = { items, conflicts, retry };
        q('files').textContent = conflicts.join('\n');
        return;
      }
      plan = null;
      sync();
      const saved = await saveItems(items, conflicts, (item, overwrite) => bridge.save(item, folder, overwrite),
        name => status(tr('saveProgress', { name })));
      results = retry ? results.map(item => saved.find(s => s.name === item.name) || item) : saved;
      showResults();
      const failed = results.filter(item => item.error).length;
      status(tr('success') + ' ' + (results.length - failed) + (failed ? ' · ' + tr('failed') + ' ' + failed : ''), !!failed);
    } catch (error) { status(describe(error, 'write'), true); }
    finally { busy = false; sync(); }
  }
  listen('folder', 'click', chooseFolder);
  listen('save', 'click', () => save());
  listen('retry', 'click', () => save(true));
  listen('overwrite', 'click', () => save(plan.retry, plan));
  listen('back', 'click', () => { plan = null; sync(); });
  listen('rename', 'click', () => { plan = null; sync(); q('name').select(); });
  for (const id of ['format','name','range']) listen(id, 'input', invalidate);

  function translate() {
    for (const el of overlay.querySelectorAll('[data-i18n],[data-i18n-title],[data-i18n-aria-label]')) {
      if (el.dataset.i18n) el.textContent = t(el.dataset.i18n);
      if (el.dataset.i18nTitle) el.title = t(el.dataset.i18nTitle);
      if (el.dataset.i18nAriaLabel) el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
    }
    overlay.setAttribute('aria-label', tr('title'));
    devices.render();
    showResults();
    render();
    refreshIcons();
  }
  const resize = new ResizeObserver(sizePreview);
  resize.observe(q('stage'));
  scope.use(() => resize.disconnect());
  scope.use(onLangChange(translate));
  scope.event(overlay.querySelector('[data-ds-close]'), 'click', () => close());
  scope.event(document, 'keydown', event => {
    if (visible && !overlay.inert && event.key === 'Escape') { event.preventDefault(); close(); }
  });
  q('name').value = tr('title');
  tab(false);
  function open() {
    visible = true;
    overlay.classList.add('visible');
    setModalInteractivity(overlay, true);
    translate();
    devices.open();
  }
  function close({ force = false } = {}) {
    if (busy && !force) return false;
    visible = false;
    moveFocusOutOfHiddenRegion(overlay);
    overlay.classList.remove('visible');
    setModalInteractivity(overlay, false);
    return true;
  }
  return { open, close, dispose() {
    cancel();
    close({ force: true });
    scope.dispose();
    listScope?.dispose();
  } };
}
