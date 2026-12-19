import { createCaptureWorkspace, appendBox } from './workspace.js';
import { buildTableWorkbook, columnName, readTable } from './table.js';
import { MAX_TABLE_CELL_LENGTH } from './table-limits.js';
import { PDF_TO_EXCEL_MAX_INPUT_BYTES } from '../pdf-to-excel/limits.js';
import './capture.css';

export function initTableScanTool(context, { toolId = 'table-scan', extractPdfText = false } = {}) {
  const prefix = extractPdfText ? 'pdfExcel' : 'table';
  return createCaptureWorkspace(context, toolId, api => {
    const { q, tr, event, state, notice, sync, run, save, annotations, clearOutput, ocr, hasOcr } = api;
    const crops = new Map();
    const tables = new Map();
    let focusedCell = null;

    function reset() {
      crops.clear();
      tables.clear();
      focusedCell = null;
    }
    function controls() {
      const table = tables.get(state.page);
      const hasPdfText = Boolean(extractPdfText && state.source?.pdf);
      q('desktop').hidden = hasOcr || hasPdfText;
      q('recognize').disabled = state.busy || !state.view || !(hasOcr || hasPdfText);
      q('recognize').textContent = tr(table ? `${prefix}.recognizeAgain` : `${prefix}.recognize`);
      q('clearCrop').disabled = state.busy || !crops.has(state.page);
      q('save').disabled = state.busy || !tables.size;
      q('tableLabel').hidden = !table;
      if (table) q('tableLabel').textContent = tr(`${prefix}.size`, { rows: table.values.length, columns: table.values[0].length });
      for (const field of q('grid').querySelectorAll('textarea')) field.readOnly = state.busy;
    }
    function header(value, scope) {
      const cell = document.createElement('th');
      cell.textContent = value;
      if (scope) cell.scope = scope;
      return cell;
    }
    function show() {
      focusedCell = null;
      const root = q('grid');
      const result = tables.get(state.page);
      const empty = q('gridEmpty');
      root.replaceChildren(empty);
      empty.hidden = !!result;
      if (!result) return;
      const table = document.createElement('table');
      table.setAttribute('aria-label', tr('table.result'));
      const columnHeaders = table.createTHead().insertRow();
      columnHeaders.append(header(''));
      result.values[0].forEach((_, column) => columnHeaders.append(header(columnName(column), 'col')));
      const body = table.createTBody();
      result.values.forEach((values, rowIndex) => {
        const row = body.insertRow();
        row.append(header(String(rowIndex + 1), 'row'));
        values.forEach((value, column) => {
          const field = document.createElement('textarea');
          field.value = value;
          field.rows = Math.min(3, Math.max(1, value.split('\n').length));
          field.maxLength = MAX_TABLE_CELL_LENGTH;
          field.spellcheck = false;
          field.dataset.row = String(rowIndex);
          field.dataset.column = String(column);
          field.setAttribute('aria-label', columnName(column) + (rowIndex + 1));
          row.insertCell().append(field);
        });
      });
      root.append(table);
      controls();
    }
    async function recognizePdf(page, operation, progress) {
      const [{ combinePdfTables }, { withPdfTableSections }] = await Promise.all([
        import('./pdf-table.js'), import('./pdf-table-render.js')
      ]);
      operation.check();
      const { pdf } = state.source;
      const { canvas: preview } = state.view;
      return withPdfTableSections(pdf, page + 1, operation, async ({ scans, readNative }, source = preview) => {
        const results = [];
        const skipped = new Set();
        let ocrAvailable = hasOcr;
        for (const [index, section] of scans.entries()) {
          operation.check();
          if (!ocrAvailable || section.unreadable) {
            skipped.add(section);
            continue;
          }
          const table = await readTable(source, section.crop, ocr, operation,
            value => progress((index * 100 + value) / scans.length)).catch(error => {
            operation.check();
            // Declining the model setup leaves the operation live. Cancelling
            // recognition itself is handled by the operation check above.
            if (['ocr:not-installed', 'ocr:runtime-unavailable', 'ocr:desktop-only', 'ocr:cancelled'].includes(error?.message)) {
              ocrAvailable = false;
              return null;
            }
            if (error?.message !== 'capture:grid') throw error;
            return null;
          });
          if (!table || table.values.flat().filter(value => value.trim()).length < 2) {
            skipped.add(section);
            continue;
          }
          results.push({ x: section.x, y: section.y, table });
        }
        operation.check();
        const native = readNative(skipped);
        const partial = skipped.size > 0;
        if (partial) {
          const confirmKey = ocrAvailable ? 'pdfExcel.skipUnrecognizedConfirm' : 'pdfExcel.skipUnavailableConfirm';
          if (!native.some(section => section.table.values.length) || !window.confirm(tr(confirmKey))) {
            throw new Error(ocrAvailable ? 'capture:table-recognition-incomplete' : 'capture:ocr-unavailable');
          }
        }
        const tables = [...results, ...native].sort((a, b) => a.y - b.y || a.x - b.x).map(({ table }) => table);
        return { ...combinePdfTables(tables), partial };
      }, { hasOcr });
    }
    function recognize() {
      if (!state.view || !(hasOcr || (extractPdfText && state.source?.pdf))) return;
      const page = state.page;
      const table = tables.get(page);
      if (table?.edited && !window.confirm(tr('table.replaceEdits'))) return;
      return run(`${prefix}.reading`, async (operation, progress) => {
        const crop = crops.get(page);
        const usePdfText = extractPdfText && state.source?.pdf && !crop;
        if (!hasOcr && !usePdfText) throw new Error('capture:ocr-unavailable');
        const result = usePdfText
          ? await recognizePdf(page, operation, progress)
          : await readTable(state.view.canvas, crop, ocr, operation, progress);
        operation.check();
        if (!result.values.length) {
          notice('pdfExcel.noText');
          return;
        }
        if (result.values.some(row => row.some(value => value.length > MAX_TABLE_CELL_LENGTH))) {
          throw new Error('capture:cell-size');
        }
        tables.set(page, result);
        clearOutput();
        show();
        annotations();
        if (result.partial) notice('pdfExcel.partial');
        else notice(result.values.some(row => row.some(Boolean)) ? `${prefix}.recognized` : 'table.noText');
      });
    }
    event('recognize', 'click', recognize);
    event('clearCrop', 'click', () => {
      crops.delete(state.page);
      annotations();
      sync();
      notice('table.cropCleared');
    });
    event('grid', 'focusin', e => {
      if (e.target.tagName !== 'TEXTAREA') return;
      focusedCell = { row: Number(e.target.dataset.row), column: Number(e.target.dataset.column) };
      annotations();
    });
    event('grid', 'focusout', () => { focusedCell = null; annotations(); });
    event('grid', 'input', e => {
      const field = e.target;
      if (field.tagName !== 'TEXTAREA' || state.busy) return;
      const table = tables.get(state.page);
      table.values[Number(field.dataset.row)][Number(field.dataset.column)] = field.value;
      table.edited = true;
      clearOutput();
      notice('table.edited');
    });
    event('grid', 'paste', e => {
      const field = e.target;
      if (field.tagName !== 'TEXTAREA' || state.busy) return;
      const text = e.clipboardData?.getData('text/plain');
      if (!text?.includes('\t')) return;
      e.preventDefault();
      const table = tables.get(state.page);
      const startRow = Number(field.dataset.row);
      const startColumn = Number(field.dataset.column);
      text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').forEach((line, offset) => {
        const row = table.values[startRow + offset];
        if (!row) return;
        line.split('\t').slice(0, row.length - startColumn).forEach((value, index) => {
          const column = startColumn + index;
          const next = value.slice(0, MAX_TABLE_CELL_LENGTH);
          row[column] = next;
          q('grid').querySelector('textarea[data-row="' + (startRow + offset) + '"][data-column="' + column + '"]').value = next;
        });
      });
      table.edited = true;
      clearOutput();
      notice('table.edited');
    });
    event('save', 'click', () => save({
      label: `${prefix}.exporting`,
      folder: extractPdfText ? 'PDF_To_Excel' : 'Excel_OCR',
      suffix: extractPdfText ? '-tables' : '-table',
      extension: 'xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      build: () => buildTableWorkbook(tables, page => tr(`${prefix}.sheet`, { page })), done: `${prefix}.saved`
    }));
    return {
      reset, sync: controls, show,
      mark(box) {
        crops.set(state.page, box);
        focusedCell = null;
        annotations();
        sync();
        notice('table.cropSet');
      },
      draw(layer) {
        const crop = crops.get(state.page);
        if (crop) appendBox(layer, crop);
        const table = tables.get(state.page);
        if (!table?.rows?.length || !table?.columns?.length) return;
        const { rows, columns } = table;
        const left = columns[0];
        const top = rows[0];
        const width = columns.at(-1) - left;
        const height = rows.at(-1) - top;
        for (const x of columns) appendBox(layer, { x, y: top, width: 0, height }, 'is-grid');
        for (const y of rows) appendBox(layer, { x: left, y, width, height: 0 }, 'is-grid');
        if (focusedCell) {
          const { row, column } = focusedCell;
          appendBox(layer, {
            x: columns[column], y: rows[row], width: columns[column + 1] - columns[column], height: rows[row + 1] - rows[row]
          }, 'is-active');
        }
      }
    };
  }, extractPdfText ? { maxPdfBytes: PDF_TO_EXCEL_MAX_INPUT_BYTES, pdfSizeErrorCode: 'pdf-excel-size' } : undefined);
}
