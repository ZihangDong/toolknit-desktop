import { createCaptureWorkspace, appendBox } from './workspace.js';
import { capturePage, releaseCanvas, captureError } from './media.js';
import { buildRedactedPdf, coverPixels, ocrSearchLines, pdfSearchLines, searchRedactionLines } from './redaction.js';
import './capture.css';

const maxBoxes = 2000;

export function initPdfRedactionTool(context) {
  return createCaptureWorkspace(context, 'pdf-redact', api => {
    const { q, tr, state, event, run, save, sync, repaint, annotations, notice, clearOutput, changePage, ocr, hasOcr } = api;
    const marks = new Map();
    const textCache = new Map();
    const ocrCache = new Map();
    let hits = [];
    let selected = null;
    let preview = false;

    function reset() {
      marks.clear();
      textCache.clear();
      ocrCache.clear();
      hits = [];
      selected = null;
      preview = false;
      q('query').value = '';
      q('mode').value = 'manual';
      q('ocr').checked = Boolean(hasOcr && state.source?.bitmap);
      show();
    }
    function controls() {
      const disabled = state.busy || !state.source;
      const keyword = q('mode').value === 'manual';
      q('mode').disabled = disabled;
      q('query').hidden = !keyword;
      q('query').disabled = disabled || !keyword;
      q('ocr').disabled = disabled || !hasOcr;
      q('search').disabled = disabled || (keyword && !q('query').value.trim());
      q('toggle').disabled = disabled || !marks.size;
      q('toggle').textContent = tr(preview ? 'redact.showSource' : 'redact.showPreview');
      q('toggle').setAttribute('aria-pressed', String(preview));
      q('save').disabled = disabled || !preview || !marks.size;
      for (const button of q('matches').querySelectorAll('button')) button.disabled = disabled;
      for (const button of q('marks').querySelectorAll('button')) button.disabled = disabled;
    }
    function item(list, caption, action, actionLabel, secondary) {
      const row = document.createElement('li');
      const title = document.createElement('button');
      title.type = 'button';
      title.textContent = caption;
      title.title = caption;
      title.addEventListener('click', action);
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = tr(actionLabel);
      edit.setAttribute('aria-label', tr(actionLabel) + ' · ' + caption);
      edit.addEventListener('click', secondary);
      row.append(title, edit);
      list.append(row);
    }
    function show() {
      const currentHits = hits.filter(hit => !hit.added);
      const matchList = q('matches');
      matchList.replaceChildren();
      matchList.hidden = !currentHits.length;
      q('matchesLabel').hidden = !currentHits.length;
      q('matchesLabel').textContent = tr('redact.matches', { count: currentHits.length });
      for (const hit of currentHits) {
        const caption = tr('redact.hit', { page: hit.page + 1, text: hit.text });
        const locate = async () => {
          preview = false;
          selected = hit.boxes.length ? hit : { ...hit, boxes: hit.hints };
          await changePage(hit.page);
          repaint();
          sync();
          if (!hit.boxes.length) notice('redact.manualHint');
        };
        const markHit = async () => {
          if (add(hit.page, hit.boxes)) {
            hit.added = true;
            show();
            await changePage(hit.page);
          }
        };
        item(matchList, caption, locate, hit.boxes.length ? 'redact.add' : 'redact.locate',
          hit.boxes.length ? markHit : locate);
      }
      const markList = q('marks');
      markList.replaceChildren();
      markList.hidden = !marks.size;
      for (const [page, boxes] of [...marks].sort(([a], [b]) => a - b)) {
        boxes.forEach((box, index) => item(markList, tr('redact.mark', { page: page + 1, index: index + 1 }), async () => {
          selected = { page, boxes: [box] };
          await changePage(page);
          annotations();
        }, 'redact.remove', () => {
          for (const hit of hits) {
            if (hit.page === page && hit.boxes.includes(box)) hit.added = false;
          }
          boxes.splice(index, 1);
          if (!boxes.length) marks.delete(page);
          changed();
        }));
      }
      controls();
    }
    function changed() {
      selected = null;
      preview = false;
      clearOutput();
      repaint();
      show();
    }
    function add(page, boxes) {
      const count = [...marks.values()].reduce((total, list) => total + list.length, 0);
      if (count + boxes.length > maxBoxes) {
        notice('error.mark-limit', {}, true);
        return false;
      }
      marks.set(page, [...(marks.get(page) || []), ...boxes]);
      changed();
      notice('redact.marked');
      return true;
    }
    function search() {
      const mode = q('mode').value;
      const query = q('query').value.trim();
      const { source } = state;
      const useOcr = q('ocr').checked && hasOcr;
      return run('redact.searching', async (operation, progress) => {
        if (useOcr) await ocr.ensure(operation.abort.signal);
        operation.check();
        const results = [];
        for (let index = 0; index < source.count; index++) {
          operation.check();
          if (!textCache.has(index)) textCache.set(index, await pdfSearchLines(source.pdf, index, operation));
          const lines = textCache.get(index);
          if (useOcr && !ocrCache.has(index)) {
            const { canvas } = await capturePage(source, index, operation);
            try {
              const result = await ocr.recognize(canvas.toDataURL('image/png'), operation.abort.signal);
              operation.check();
              ocrCache.set(index, ocrSearchLines(result, canvas));
            } finally {
              releaseCanvas(canvas);
            }
          }
          const found = searchRedactionLines(lines, mode, query);
          if (useOcr) {
            const ocrMatches = searchRedactionLines(ocrCache.get(index), mode, query);
            // Prefer the native text bounds when OCR found the same text in the same place.
            for (const hit of ocrMatches) {
              const overlap = hit.boxes.some(box => found.some(native => native.text === hit.text &&
                native.boxes.some(other => Math.min(box.x + box.width, other.x + other.width) > Math.max(box.x, other.x)
                  && Math.min(box.y + box.height, other.y + other.height) > Math.max(box.y, other.y))));
              if (!overlap) found.push(hit);
            }
          }
          for (const hit of found) results.push({ ...hit, page: index });
          if (results.length > maxBoxes) throw captureError('match-limit');
          progress((index + 1) / source.count * 100);
        }
        hits = results;
        selected = null;
        preview = false;
        repaint();
        show();
        notice(results.length ? 'redact.found' : 'redact.none', { count: results.length });
      });
    }

    event('mode', 'change', controls);
    event('query', 'input', controls);
    event('query', 'keydown', e => {
      if (e.key === 'Enter' && !e.isComposing && !q('search').disabled) void search();
    });
    event('search', 'click', search);
    event('toggle', 'click', async () => {
      preview = !preview;
      selected = null;
      if (preview && !marks.has(state.page)) await changePage(Math.min(...marks.keys()));
      repaint();
      sync();
      notice(preview ? 'redact.previewing' : 'redact.editing');
    });
    event('save', 'click', () => {
      if (!preview || !marks.size) return;
      return save({
        label: 'redact.exporting', folder: 'PDF_Redacted', suffix: '-redacted', extension: 'pdf', mime: 'application/pdf',
        build: (operation, progress) => buildRedactedPdf(state.source, marks, operation, progress), done: 'redact.verified'
      });
    });
    return {
      reset, sync: controls, show, canDraw: () => !preview,
      mark: box => add(state.page, [box]),
      paint: canvas => { if (preview) coverPixels(canvas, marks.get(state.page) || []); },
      draw(layer) {
        if (preview) return;
        for (const box of marks.get(state.page) || []) appendBox(layer, box);
        if (selected?.page === state.page) {
          for (const box of selected.boxes) appendBox(layer, box, 'is-candidate');
        }
      }
    };
  });
}
