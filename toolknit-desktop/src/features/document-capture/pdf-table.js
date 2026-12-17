import { MAX_TABLE_CELL_LENGTH } from './table-limits.js';

const MAX_ROWS = 1200;
const MAX_COLUMNS = 50;
const COLUMN_ALIGNMENT = 8;

function textFragments(items) {
  return items.flatMap(item => {
    if (typeof item?.str !== 'string' || !item.str.trim() || !Array.isArray(item.transform)) return [];
    const [a, b, c, d, x, y] = item.transform;
    const angle = Math.atan2(b, a);
    const height = Math.hypot(c, d) || Number(item.height) || 10;
    const width = Number(item.width);
    if (![x, y, angle, height, width].every(Number.isFinite) || height <= 0 || width < 0) return [];
    return [{ text: item.str.trim(), x, y, angle, height, width }];
  });
}

function rowRotation(fragments) {
  const turns = [0, 0, 0, 0];
  for (const { angle } of fragments) {
    const quarterTurn = Math.round(angle / (Math.PI / 2));
    if (Math.abs(angle - quarterTurn * Math.PI / 2) < Math.PI / 36) {
      turns[(quarterTurn + turns.length) % turns.length]++;
    }
  }
  return turns.indexOf(Math.max(...turns));
}

function groupRows(fragments) {
  const rows = [];
  for (const fragment of fragments.sort((left, right) => right.y - left.y || left.x - right.x)) {
    let row = rows.at(-1);
    const tolerance = Math.max(2, fragment.height * 0.35);
    if (!row || Math.abs(row.y - fragment.y) > tolerance) {
      row = { y: fragment.y, height: fragment.height, fragments: [] };
      rows.push(row);
    }
    row.fragments.push(fragment);
    row.height = Math.max(row.height, fragment.height);
  }
  return rows;
}

function splitCells(row) {
  const cells = [];
  for (const fragment of row.fragments.sort((left, right) => left.x - right.x)) {
    const previous = cells.at(-1);
    const gap = previous ? fragment.x - (previous.x + previous.width) : Infinity;
    // PDF text extraction can place adjacent table cells closer than the
    // previous word-grouping threshold. Keep the threshold tied to the glyph
    // height so right-aligned numeric cells remain separate while ordinary
    // words on the same line still combine.
    if (!previous || gap > Math.max(12, row.height)) {
      cells.push({ text: fragment.text, x: fragment.x, width: fragment.width });
    } else {
      previous.text += ` ${fragment.text}`;
      previous.width = Math.max(previous.x + previous.width, fragment.x + fragment.width) - previous.x;
    }
  }
  return cells;
}

function alignmentDistance(cell, column) {
  const centerOffset = Math.abs(cell.x + cell.width / 2 - (column.left + column.right) / 2);
  // Centered numbers have neither edge in common. Use a tighter tolerance
  // for their centers so close, staggered columns do not collapse.
  return Math.min(Math.abs(cell.x - column.left), Math.abs(cell.x + cell.width - column.right),
    centerOffset <= 2 ? centerOffset : Infinity);
}

function columnDistance(cell, column) {
  return Math.min(alignmentDistance(cell, column),
    column.label ? alignmentDistance(cell, column.label) : Infinity);
}

function columnAnchors(rows) {
  const cells = rows.flatMap((row, rowIndex) => row.cells.map(cell => ({
    ...cell, rowIndex, right: cell.x + cell.width
  })));
  const anchors = [];
  for (const cell of cells) {
    const match = anchors.find(anchor => alignmentDistance(cell, anchor) <= COLUMN_ALIGNMENT);
    if (match) {
      match.cells.push(cell);
      match.left = match.cells.reduce((sum, item) => sum + item.x, 0) / match.cells.length;
      match.right = match.cells.reduce((sum, item) => sum + item.right, 0) / match.cells.length;
    } else {
      anchors.push({ left: cell.x, right: cell.right, cells: [cell] });
    }
  }
  // Merge columns only when their left and right edges both agree. This keeps
  // right-aligned numbers together while leaving sparse and narrow columns intact.
  for (let index = 0; index < anchors.length; index++) {
    for (let next = index + 1; next < anchors.length;) {
      const first = anchors[index];
      const second = anchors[next];
      if (Math.abs(first.left - second.left) <= COLUMN_ALIGNMENT
        && Math.abs(first.right - second.right) <= COLUMN_ALIGNMENT) {
        first.cells.push(...second.cells);
        first.left = first.cells.reduce((sum, item) => sum + item.x, 0) / first.cells.length;
        first.right = first.cells.reduce((sum, item) => sum + item.right, 0) / first.cells.length;
        anchors.splice(next, 1);
      } else next++;
    }
  }
  return anchors.sort((a, b) => a.left - b.left).map(anchor => ({
    left: anchor.left, right: anchor.right,
    center: (anchor.left + anchor.right) / 2,
    cells: anchor.cells
  }));
}

function areNeighboringRows(upper, lower) {
  return upper.y - lower.y <= 5 * Math.max(upper.height, lower.height);
}

function supportsSingleDetail(heading, detail, dividers) {
  const headers = heading.cells;
  const values = detail.cells;
  // A ruled table can include empty columns. Leave the decision about
  // individual separators to matchHeading, even when the text is numeric.
  const lines = dividers.filter(([, bottom, top]) => bottom <= detail.y && top >= heading.y);
  if (lines.length) {
    const left = Math.min(headers[0].x, values[0].x);
    const right = Math.max(...[headers.at(-1), values.at(-1)].map(cell => cell.x + cell.width));
    if (lines.some(([x]) => x <= left) && lines.some(([x]) => x >= right)
      && lines.some(([x]) => x > left && x < right)) return true;
  }
  // Without a grid or repeated data, require a shared first-column anchor
  // and numeric detail fields in the same order as the labels.
  return Math.abs(headers[0].x - values[0].x) <= COLUMN_ALIGNMENT
    && headers.slice(1).every((label, index) => /\p{Letter}/u.test(label.text)
      && /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(values[index + 1].text));
}

// Invoice metadata may be as close to the headings as the detail rows.
// Retry a conflicting first candidate only when the rest supports a table.
function headingLayout(rows, dividers) {
  let end = rows.length;
  while (end > 1 && rows[end - 1].cells.some(isPageNumber)
    && (rows[end - 1].cells.length === 1 || !areNeighboringRows(rows[end - 2], rows[end - 1]))) end--;
  const start = rows.findIndex((row, i) => i + 1 < end && row.cells.length > 1 && areNeighboringRows(row, rows[i + 1]));
  if (start < 0) return null;
  const layout = matchHeading(rows, dividers, start, end);
  if (layout) return layout;
  const remaining = rows.slice(start + 1, end);
  const width = Math.max(...remaining.map(row => row.cells.length));
  if (width > MAX_COLUMNS) throw new Error('capture:grid-size');
  const complete = remaining.filter(row => row.cells.length === width);
  if (width < 2 || complete.length < 2) return null;
  if (complete.length === 2 && (remaining.length !== 2
    || !supportsSingleDetail(complete[0], complete[1], dividers))) return null;
  const candidate = rows.indexOf(complete[0], start + 1);
  if (!areNeighboringRows(rows[candidate], rows[candidate + 1])) return null;
  return matchHeading(rows, dividers, candidate, end);
}

function matchHeading(rows, dividers, start, end) {
  const heading = rows[start];
  const first = rows[start + 1];
  const headers = heading.cells;
  const body = rows.slice(start + 1, end);
  // Subtotals can align with a label instead of the numbers below it.
  // Prefer repeated complete rows, then map the partial rows to both edges.
  const width = Math.max(headers.length, ...body.map(row => row.cells.length));
  if (width > MAX_COLUMNS) throw new Error('capture:grid-size');
  const fullRows = body.filter(row => row.cells.length === width);
  const data = columnAnchors(fullRows.length >= 2 ? fullRows : body);
  if (!data.length || data.length > width) return null;
  const lines = dividers.filter(([, bottom, top]) => bottom <= first.y && top >= heading.y).map(([x]) => x);
  const anchored = Math.abs(headers[0].x - data[0].left) <= COLUMN_ALIGNMENT;
  const columns = [];
  let previousRight = -Infinity;
  let next = 0;
  for (const [index, cell] of headers.entries()) {
    const label = { left: cell.x, right: cell.x + cell.width, heading: cell.text };
    if (label.left <= previousRight) return null;
    // Repeated values may occupy a column whose header was left blank.
    while (data.length - next > headers.length - index && data[next].right < label.left - COLUMN_ALIGNMENT) {
      columns.push(data[next++]);
    }
    const column = data[next];
    // A header with no values still occupies a column. If there are spare
    // labels, skip one only when the next data falls under a later label.
    const following = headers[index + 1];
    if (!column || (data.length - next < headers.length - index && following
      && column.right >= following.x - COLUMN_ALIGNMENT && column.left > label.right)) {
      columns.push(label);
      previousRight = label.right;
      continue;
    }
    next++;
    const support = new Set(column.cells.map(item => item.rowIndex));
    if (support.size !== column.cells.length) return null;
    const left = Math.min(cell.x, ...column.cells.map(item => item.x));
    const right = Math.max(label.right, ...column.cells.map(item => item.right));
    if (left <= previousRight) return null;
    previousRight = right;
    const aligned = alignmentDistance(cell, column) <= COLUMN_ALIGNMENT;
    const separated = lines.some(x => x > left && x < right);
    const bounded = lines.some(x => x <= left) && lines.some(x => x >= right);
    // A single numeric entry can be the only amount on an invoice. Require
    // a grid or another aligned field before inferring its column by order.
    const numeric = /\p{Number}/u.test(column.cells[0].text) && /\p{Letter}/u.test(cell.text);
    if (separated || (support.size === 1 && !aligned && !bounded && !(numeric && anchored))) {
      if (cell.x < column.left) columns.push(label, column);
      else columns.push(column, label);
    } else columns.push({ ...column, heading: cell.text, label });
  }
  columns.push(...data.slice(next));
  // A partial row may be the only evidence of a separate sparse column.
  // Keep that evidence in the ordinary all-row inference when it disagrees.
  if (fullRows.length >= 2 && body.some(row => row.cells.length < width
    && row.cells.some(cell => !columns.some(column => columnDistance(cell, column) <= COLUMN_ALIGNMENT)))) return null;
  return { heading, columns };
}

function pdfRows(items, viewport, rulings = []) {
  const fragments = textFragments(items);
  const turn = rowRotation(fragments);
  // Apply the same reading direction to the text and the cell boundaries.
  const point = (x, y) => {
    if (turn === 1) return [y, -x];
    if (turn === 2) return [-x, -y];
    if (turn === 3) return [-y, x];
    return [x, y];
  };
  for (const fragment of fragments) {
    if (viewport) fragment.box = fragmentBox(viewport, fragment);
    if (turn) [fragment.x, fragment.y] = point(fragment.x, fragment.y);
  }
  const dividers = [];
  for (const [x1, y1, x2, y2] of rulings) {
    const [x, y] = point(x1, y1);
    const [endX, endY] = point(x2, y2);
    if (Math.abs(endX - x) < 0.1 && y !== endY) dividers.push([x, Math.min(y, endY), Math.max(y, endY)]);
  }
  const rows = groupRows(fragments).map(row => ({ ...row, cells: splitCells(row) }));
  return { rows, dividers };
}

function extractRows(rows, dividers = []) {
  if (!rows.length) return { values: [], rows: [], columns: [] };
  if (rows.length > MAX_ROWS) throw new Error('capture:grid-size');

  const layout = headingLayout(rows, dividers);
  const anchors = layout?.columns ?? columnAnchors(rows);
  if (anchors.length > MAX_COLUMNS) throw new Error('capture:grid-size');
  const columns = anchors.length ? anchors : [{ left: 0, right: 0, center: 0, cells: [] }];
  if (rows.length * columns.length > MAX_ROWS) throw new Error('capture:grid-size');
  const values = rows.map(row => {
    if (row === layout?.heading) return columns.map(column => column.heading ?? '');
    const cells = Array.from({ length: columns.length }, () => '');
    for (const cell of row.cells) {
      const column = columns.reduce((best, anchor, index) =>
        columnDistance(cell, anchor) < columnDistance(cell, columns[best]) ? index : best, 0);
      cells[column] = cells[column] ? `${cells[column]} ${cell.text}` : cell.text;
    }
    return cells;
  });
  if (values.some(row => row.some(value => value.length > MAX_TABLE_CELL_LENGTH))) throw new Error('capture:cell-size');
  return { values, rows: [], columns: [] };
}

export function extractPdfTextTable(items) {
  return extractRows(pdfRows(items).rows);
}

function fragmentBox(viewport, { x, y, width, height, angle }) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const corners = [0, width].flatMap(dx => [-height * 0.25, height].map(dy =>
    viewport.convertToViewportPoint(x + cos * dx - sin * dy, y + sin * dx + cos * dy)));
  const xs = corners.map(point => point[0]);
  const ys = corners.map(point => point[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function normalizeBox([left, top, right, bottom], viewport) {
  return {
    x: left / viewport.width, y: top / viewport.height,
    width: (right - left) / viewport.width, height: (bottom - top) / viewport.height
  };
}

function boxArea(box) {
  return (box[2] - box[0]) * (box[3] - box[1]);
}

function joinedImageBounds(images) {
  const regions = [];
  for (const image of images) {
    let bounds = image;
    // Neighboring tiles can make up a single scanned table.
    for (let i = regions.length - 1; i >= 0; i--) {
      const other = regions[i];
      if (bounds[0] > other[2] + 1 || bounds[1] > other[3] + 1
        || other[0] > bounds[2] + 1 || other[1] > bounds[3] + 1) continue;
      const joined = [Math.min(bounds[0], other[0]), Math.min(bounds[1], other[1]),
        Math.max(bounds[2], other[2]), Math.max(bounds[3], other[3])];
      const overlap = Math.max(0, Math.min(bounds[2], other[2]) - Math.max(bounds[0], other[0]))
        * Math.max(0, Math.min(bounds[3], other[3]) - Math.max(bounds[1], other[1]));
      // A bounding rectangle around diagonal images can swallow unrelated native cells.
      if (boxArea(bounds) + boxArea(other) - overlap < boxArea(joined) * 0.9) continue;
      bounds = joined;
      regions.splice(i, 1);
      i = regions.length;
    }
    regions.push(bounds);
  }
  return regions;
}

function isPageNumber(fragment) {
  return /^(?:page\s+\d+(?:\s+of\s+\d+)?|第\s*\d+\s*页)$/iu.test(fragment.text);
}

function sharesColumns(row, next) {
  return row.cells.filter(cell => next.cells.some(candidate => Math.abs(cell.x - candidate.x) <= COLUMN_ALIGNMENT
    || Math.abs(cell.x + cell.width - candidate.x - candidate.width) <= COLUMN_ALIGNMENT)).length >= 2;
}

function marginFragments(rows, viewport) {
  const blocks = [];
  for (const row of rows) {
    const previous = blocks.at(-1);
    if (previous && areNeighboringRows(previous.at(-1), row)) previous.push(row);
    else blocks.push([row]);
  }
  const margins = new Set();
  const tables = new Set();
  for (const block of blocks) {
    const fragments = block.flatMap(row => row.fragments);
    const edge = viewport.height * 0.25;
    if (!fragments.every(({ box }) => box[3] <= edge) && !fragments.every(({ box }) => box[1] >= viewport.height - edge)) continue;
    const isTable = !fragments.some(isPageNumber)
      && block.some((row, index) => block[index + 1] && sharesColumns(row, block[index + 1]));
    for (const fragment of fragments) {
      margins.add(fragment);
      if (isTable) tables.add(fragment);
    }
  }
  return { margins, tables };
}

function overlaps([left, top, right, bottom], box) {
  return left < box[2] && right > box[0] && top < box[3] && bottom > box[1];
}

function containsCenter([scanLeft, scanTop, scanRight, scanBottom], [left, top, right, bottom]) {
  const x = (left + right) / 2;
  const y = (top + bottom) / 2;
  return x >= scanLeft && x <= scanRight && y >= scanTop && y <= scanBottom;
}

function nativeSections(rows, scans, viewport, paintedText, skipped, dividers) {
  const { margins, tables } = marginFragments(rows, viewport);
  const isPainted = fragment => paintedText.some(box => overlaps(box, fragment.box));
  const body = skipped.size && rows.some(row => row.fragments.some(fragment => !margins.has(fragment) && isPainted(fragment)));
  const skippedBounds = [...skipped].map(section => section.bounds);
  const native = [];
  for (const [rowIndex, row] of rows.entries()) {
    const fragments = row.fragments.filter(fragment => {
      if (!scans.some(section => containsCenter(section.bounds, fragment.box))) return true;
      // A paint operation verifies text over a raster background. Invisible OCR
      // layers still belong to the scan. Recover visible edge tables or titles
      // when the user skips the raster, since it may be a page background.
      if (!isPainted(fragment)) return false;
      return !margins.has(fragment) || (!isPageNumber(fragment) && (body || tables.has(fragment))
        && skippedBounds.some(bounds => containsCenter(bounds, fragment.box)));
    });
    if (!fragments.length) continue;
    const above = rows[rowIndex - 1];
    const below = rows[rowIndex + 1];
    const isolated = !(above && areNeighboringRows(above, row)) && !(below && areNeighboringRows(row, below));
    if (isolated && fragments.length === 1 && margins.has(fragments[0]) && isPageNumber(fragments[0])) continue;
    const [x, y] = fragments[0].box;
    const nativeRow = { ...row, cells: splitCells({ ...row, fragments }) };
    const previous = native.at(-1);
    if (!previous || scans.some(({ bounds }) => bounds[1] >= previous.lastY && bounds[3] <= y)) {
      native.push({ x, y, lastY: y, rows: [nativeRow] });
    } else {
      previous.rows.push(nativeRow);
      previous.lastY = y;
    }
  }
  return native.map(({ x, y, rows }) => ({ x, y, table: extractRows(rows, dividers) }));
}

export function planPdfTableSections(items, viewport, imageBoxes = [], paintedText = [], rulings = []) {
  const { rows, dividers } = pdfRows(items, viewport, rulings);
  const scans = joinedImageBounds(imageBoxes).map(bounds => ({
    y: bounds[1], x: bounds[0], bounds, crop: normalizeBox(bounds, viewport)
  }));
  if (scans.length > MAX_COLUMNS) throw new Error('capture:grid-size');
  return {
    scans: scans.sort((a, b) => a.y - b.y || a.x - b.x),
    readNative: (skipped = new Set()) => scans.length
      ? nativeSections(rows, scans, viewport, paintedText, skipped, dividers)
      : [{ x: 0, y: 0, table: extractRows(rows, dividers) }]
  };
}

export function combinePdfTables(tables) {
  if (tables.length === 1) return tables[0];
  const values = tables.flatMap(table => table.values);
  if (values.length > MAX_ROWS) throw new Error('capture:grid-size');
  const columns = Math.max(0, ...values.map(row => row.length));
  if (values.length * columns > MAX_ROWS) throw new Error('capture:grid-size');
  return {
    values: values.map(row => [...row, ...Array(columns - row.length).fill('')]),
    rows: [],
    columns: []
  };
}
