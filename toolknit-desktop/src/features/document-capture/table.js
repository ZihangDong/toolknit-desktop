import { captureError, makeCanvas, pixelBox, releaseCanvas } from './media.js';

const maxCells = 1200;

function lineRuns(ink, width, height, vertical) {
  const length = vertical ? height : width;
  const count = vertical ? width : height;
  // Ignore short strokes. A small gap tolerance covers light scan artifacts.
  const minRun = Math.max(28, length * .28);
  const lines = [];
  let band;
  for (let axis = 0; axis < count; axis++) {
    let first = -1;
    let last = -1;
    let best = 0;
    let start = 0;
    let end = 0;
    for (let position = 0; position < length; position++) {
      if (!ink[vertical ? position * width + axis : axis * width + position]) continue;
      if (position - last > 3 || first === -1) first = position;
      last = position;
      if (last - first + 1 > best) {
        best = last - first + 1;
        start = first;
        end = last;
      }
    }
    if (best < minRun) {
      band = null;
      continue;
    }
    if (!band) {
      band = { low: axis, high: axis, start, end };
      lines.push(band);
    } else {
      band.high = axis;
      if (best > band.end - band.start + 1) Object.assign(band, { start, end });
    }
  }
  return lines.filter(line => line.high - line.low < 12)
    .map(line => ({ ...line, at: Math.round((line.low + line.high) / 2) }));
}

function crosses(horizontal, vertical) {
  const tolerance = 4;
  return horizontal.start - tolerance <= vertical.at && horizontal.end + tolerance >= vertical.at
    && vertical.start - tolerance <= horizontal.at && vertical.end + tolerance >= horizontal.at;
}

function crossesTwo(horizontal, candidates) {
  let count = 0;
  return candidates.some(vertical => crosses(horizontal, vertical) && ++count === 2);
}

export function detectTableGrid({ data, width, height }) {
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < ink.length; i++) {
    const offset = i * 4;
    ink[i] = data[offset] * .2126 + data[offset + 1] * .7152 + data[offset + 2] * .0722 < 187;
  }
  const horizontal = lineRuns(ink, width, height, false);
  const vertical = lineRuns(ink, width, height, true);
  const rows = horizontal.filter(line => crossesTwo(line, vertical));
  const columns = vertical.filter(line => rows.filter(row => crosses(row, line)).length >= 2);
  if (rows.length < 2 || columns.length < 2 || (rows.length === 2 && columns.length === 2)) throw captureError('grid');
  if ((rows.length - 1) * (columns.length - 1) > maxCells || columns.length > 51) throw captureError('grid-size');
  if (!rows.every((line, index) => (!index || line.low - rows[index - 1].high >= 6)
    && crosses(line, columns[0]) && crosses(line, columns.at(-1)))
    || !columns.every((line, index) => (!index || line.low - columns[index - 1].high >= 6)
      && crosses(rows[0], line) && crosses(rows.at(-1), line))) throw captureError('grid');
  return { rows, columns };
}

function intervals(lines) {
  return lines.slice(1).map((line, index) => [lines[index].high + 1, line.low]);
}

function readOcrLines(result, canvas) {
  if (!Array.isArray(result?.lines) || !(result.width > 0 && result.height > 0)) throw captureError('ocr-result');
  const sx = canvas.width / result.width;
  const sy = canvas.height / result.height;
  return result.lines.filter(line => typeof line.text === 'string' && line.text.trim()
    && [line.x, line.y, line.width, line.height].every(Number.isFinite)).map(line => ({
    text: line.text.trim(), x: line.x * sx, y: line.y * sy, width: line.width * sx, height: line.height * sy
  }));
}

function matchingIntervals(origin, size, bounds) {
  return bounds.map(([start, end], index) => ({ index, amount: Math.min(origin + size, end) - Math.max(origin, start) }))
    .filter(item => item.amount >= Math.max(1, Math.min(size * .18, 10))).map(item => item.index);
}

function flattenLines(lines) {
  // Keep wrapped text together while preserving the reading order of adjacent fragments.
  const ordered = [...lines].sort((a, b) => a.y - b.y);
  const groups = [];
  for (const line of ordered) {
    const group = groups.at(-1);
    if (group && line.y - group[0].y < Math.min(line.height, group[0].height) * .55) group.push(line);
    else groups.push([line]);
  }
  return groups.map(group => group.sort((a, b) => a.x - b.x).map(line => line.text).join(' ')).join('\n');
}

export async function readTable(source, crop, ocr, operation, progress) {
  const area = crop ? pixelBox(crop, source.width, source.height) : { x: 0, y: 0, width: source.width, height: source.height };
  if (area.width < 40 || area.height < 40) throw captureError('grid');
  const canvas = makeCanvas(area.width, area.height);
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, area.x, area.y, area.width, area.height, 0, 0, area.width, area.height);
    const grid = detectTableGrid(ctx.getImageData(0, 0, area.width, area.height));
    const rows = intervals(grid.rows);
    const columns = intervals(grid.columns);
    const cells = rows.map(() => columns.map(() => []));
    const retry = new Set();
    ctx.fillStyle = '#fff';
    for (const line of grid.rows) ctx.fillRect(line.start, line.low, line.end - line.start + 1, line.high - line.low + 1);
    for (const line of grid.columns) ctx.fillRect(line.low, line.start, line.high - line.low + 1, line.end - line.start + 1);
    await ocr.ensure(operation.abort.signal);
    operation.check();
    progress(15);
    const result = await ocr.recognize(canvas.toDataURL('image/png'), operation.abort.signal);
    operation.check();
    for (const line of readOcrLines(result, canvas)) {
      const ys = matchingIntervals(line.y, line.height, rows);
      const xs = matchingIntervals(line.x, line.width, columns);
      if (ys.length === 1 && xs.length === 1) cells[ys[0]][xs[0]].push(line);
      else for (const row of ys) for (const column of xs) retry.add(row * columns.length + column);
    }
    // A text detector can join nearby values across a grid line. Re-read the
    // affected cells individually so their values land in the correct columns.
    let complete = 0;
    for (const item of retry) {
      operation.check();
      const row = Math.floor(item / columns.length);
      const column = item % columns.length;
      const [x, right] = columns[column];
      const [y, bottom] = rows[row];
      const w = right - x;
      const h = bottom - y;
      const zoom = Math.max(1, Math.min(3, 70 / h, 2800 / w));
      const cell = makeCanvas(Math.ceil(w * zoom) + 16, Math.ceil(h * zoom) + 16);
      try {
        const cellCtx = cell.getContext('2d');
        cellCtx.fillStyle = '#fff';
        cellCtx.fillRect(0, 0, cell.width, cell.height);
        cellCtx.drawImage(canvas, x, y, w, h, 8, 8, w * zoom, h * zoom);
        cells[row][column] = readOcrLines(await ocr.recognize(cell.toDataURL('image/png'), operation.abort.signal), cell);
      } finally {
        releaseCanvas(cell);
      }
      progress(45 + ++complete / retry.size * 55);
    }
    operation.check();
    return {
      values: cells.map(row => row.map(flattenLines)),
      rows: grid.rows.map(line => (line.at + area.y) / source.height),
      columns: grid.columns.map(line => (line.at + area.x) / source.width)
    };
  } finally {
    releaseCanvas(canvas);
  }
}

export function columnName(index) {
  let name = '';
  for (let value = index + 1; value; value = Math.floor((value - 1) / 26)) {
    name = String.fromCharCode(65 + (value - 1) % 26) + name;
  }
  return name;
}

function excelValue(value) {
  // Keep identifiers and OCR strings intact, including leading zeros, long
  // integers, and literal text beginning with Excel formula characters.
  const digits = value.replace(/[.-]/g, '');
  return /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/.test(value) && digits.length <= 15 ? Number(value) : value;
}

export async function buildTableWorkbook(tables, sheetName) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  for (const [index, table] of [...tables].sort(([a], [b]) => a - b)) {
    const sheet = workbook.addWorksheet(sheetName(index + 1));
    for (const row of table.values) sheet.addRow(row.map(excelValue));
    sheet.columns.forEach(column => {
      let longest = 8;
      column.eachCell(cell => {
        const length = Math.max(...String(cell.value ?? '').split('\n').map(line =>
          Array.from(line).reduce((size, char) => size + (char.codePointAt(0) > 255 ? 2 : 1), 0)));
        longest = Math.max(longest, length);
        cell.alignment = { vertical: 'middle', wrapText: true };
      });
      column.width = Math.min(50, longest + 3);
    });
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}
