import { createCaptureWorkspace, appendBox } from './workspace.js';
import { buildTableWorkbook, columnName, readTable } from './table.js';
import './capture.css';

const maxCellLength = 32767;

export function initTableScanTool(context) {
  return createCaptureWorkspace(context, 'table-scan', api => {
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
      q('desktop').hidden = hasOcr;
      q('recognize').disabled = state.busy || !state.view || !hasOcr;
      q('recognize').textContent = tr(table ? 'table.recognizeAgain' : 'table.recognize');
      q('clearCrop').disabled = state.busy || !crops.has(state.page);
      q('save').disabled = state.busy || !tables.size;
      q('tableLabel').hidden = !table;
      if (table) q('tableLabel').textContent = tr('table.size', { rows: table.values.length, columns: table.values[0].length });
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
          field.maxLength = maxCellLength;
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
    function recognize() {
      if (!state.view || !hasOcr) return;
      const page = state.page;
      const table = tables.get(page);
      if (table?.edited && !window.confirm(tr('table.replaceEdits'))) return;
      return run('table.reading', async (operation, progress) => {
        const result = await readTable(state.view.canvas, crops.get(page), ocr, operation, progress);
        operation.check();
        tables.set(page, result);
        clearOutput();
        show();
        annotations();
        notice(result.values.some(row => row.some(Boolean)) ? 'table.recognized' : 'table.noText');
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
          const next = value.slice(0, maxCellLength);
          row[column] = next;
          q('grid').querySelector('textarea[data-row="' + (startRow + offset) + '"][data-column="' + column + '"]').value = next;
        });
      });
      table.edited = true;
      clearOutput();
      notice('table.edited');
    });
    event('save', 'click', () => save({
      label: 'table.exporting', folder: 'Excel_OCR', suffix: '-table', extension: 'xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      build: () => buildTableWorkbook(tables, page => tr('table.sheet', { page })), done: 'table.saved'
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
        if (!table) return;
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
  });
}
