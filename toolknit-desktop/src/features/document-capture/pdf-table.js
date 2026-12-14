import { MAX_TABLE_CELL_LENGTH } from './table-limits.js';

const MAX_ROWS = 1200;
const MAX_COLUMNS = 50;
const COLUMN_ALIGNMENT = 8;
const MIN_SCAN_WIDTH = 48;
const MIN_SCAN_HEIGHT = 24;
const SMALL_DECORATION_RATIO = 0.25;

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

function columnAnchors(rows) {
  const cells = rows.flatMap((row, rowIndex) => row.cells.map(cell => ({
    ...cell, rowIndex, right: cell.x + cell.width
  })));
  const anchors = [];
  for (const cell of cells) {
    const match = anchors.find(anchor => Math.abs(anchor.left - cell.x) <= COLUMN_ALIGNMENT
      || Math.abs(anchor.right - cell.right) <= COLUMN_ALIGNMENT);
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

function hasNativeCells(rows) {
  return rows.some((row, index) => {
    const next = rows[index + 1];
    return row.cells.length > 1 || (next && areNeighboringRows(row, next)
      && Math.abs(row.cells[0].x - next.cells[0].x) <= COLUMN_ALIGNMENT);
  });
}

function pdfRows(items, viewport) {
  const fragments = textFragments(items);
  const turn = rowRotation(fragments);
  for (const fragment of fragments) {
    const { x, y } = fragment;
    if (viewport) fragment.box = fragmentBox(viewport, fragment);
    // Keep the reading direction of the text, independent of the PDF's coordinate system.
    if (turn === 1) Object.assign(fragment, { x: y, y: -x });
    if (turn === 2) Object.assign(fragment, { x: -x, y: -y });
    if (turn === 3) Object.assign(fragment, { x: -y, y: x });
  }
  return groupRows(fragments).map(row => ({ ...row, cells: splitCells(row) }));
}

function extractRows(rows) {
  if (!rows.length) return { values: [], rows: [], columns: [] };
  if (rows.length > MAX_ROWS) throw new Error('capture:grid-size');

  const anchors = columnAnchors(rows);
  if (anchors.length > MAX_COLUMNS) throw new Error('capture:grid-size');
  const columns = anchors.length ? anchors : [{ left: 0, right: 0, center: 0, cells: [] }];
  if (rows.length * columns.length > MAX_ROWS) throw new Error('capture:grid-size');
  const values = rows.map(row => {
    const cells = Array.from({ length: columns.length }, () => '');
    for (const cell of row.cells) {
      const column = columns.reduce((best, anchor, index) => {
        const leftDistance = Math.abs(cell.x - anchor.left);
        const rightDistance = Math.abs(cell.x + cell.width - anchor.right);
        const distance = Math.min(leftDistance, rightDistance);
        const bestAnchor = columns[best];
        const bestDistance = Math.min(Math.abs(cell.x - bestAnchor.left),
          Math.abs(cell.x + cell.width - bestAnchor.right));
        return distance < bestDistance ? index : best;
      }, 0);
      cells[column] = cells[column] ? `${cells[column]} ${cell.text}` : cell.text;
    }
    return cells;
  });
  if (values.some(row => row.some(value => value.length > MAX_TABLE_CELL_LENGTH))) throw new Error('capture:cell-size');
  return { values, rows: [], columns: [] };
}

export function extractPdfTextTable(items) {
  return extractRows(pdfRows(items));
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

function marginFragments(rows, viewport) {
  const blocks = [];
  for (const row of rows) {
    const previous = blocks.at(-1);
    if (previous && areNeighboringRows(previous.at(-1), row)) previous.push(row);
    else blocks.push([row]);
  }
  return new Set(blocks.flatMap(block => {
    const fragments = block.flatMap(row => row.fragments);
    const boxes = fragments.map(fragment => fragment.box);
    const edge = viewport.height * 0.25;
    return boxes.every(box => box[3] <= edge) || boxes.every(box => box[1] >= viewport.height - edge)
      ? fragments : [];
  }));
}

function pageSections(rows, scans, viewport) {
  const margins = marginFragments(rows, viewport);
  const decorations = [...margins].map(fragment => fragment.box);
  const sections = scans.map(bounds => ({
    y: bounds[1], x: bounds[0], crop: normalizeBox(bounds, viewport),
    masks: decorations.filter(box => box[0] < bounds[2] && box[2] > bounds[0]
      && box[1] < bounds[3] && box[3] > bounds[1]).map(box => normalizeBox(box, viewport))
  }));
  const native = [];
  for (const [rowIndex, row] of rows.entries()) {
    const outside = row.fragments.filter(fragment => {
      const [left, top, right, bottom] = fragment.box;
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;
      return !scans.some(box => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]);
    });
    if (!outside.length) continue;
    const above = rows[rowIndex - 1];
    const below = rows[rowIndex + 1];
    const isolated = !(above && areNeighboringRows(above, row)) && !(below && areNeighboringRows(row, below));
    if (isolated && outside.length === 1 && margins.has(outside[0])
      && /^(?:page\s+\d+(?:\s+of\s+\d+)?|第\s*\d+\s*页)$/iu.test(outside[0].text)) continue;
    const [x, y] = outside[0].box;
    const nativeRow = { ...row, cells: splitCells({ ...row, fragments: outside }) };
    const previous = native.at(-1);
    if (!previous || scans.some(box => box[1] >= previous.lastY && box[3] <= y)) {
      native.push({ x, y, lastY: y, rows: [nativeRow] });
    } else {
      previous.rows.push(nativeRow);
      previous.lastY = y;
    }
  }
  sections.push(...native.map(({ x, y, rows }) => ({ x, y, table: extractRows(rows) })));
  return sections.sort((a, b) => a.y - b.y || a.x - b.x);
}

export function planPdfTableSections(items, viewport, imageBoxes = [], {
  ignoreSmallMarginDecorations = false
} = {}) {
  const rows = pdfRows(items, viewport);
  const images = joinedImageBounds(imageBoxes);
  // A page number alone cannot rule out a small scanned table.
  const hasNativeTable = hasNativeCells(rows);
  const nativeTableRows = rows.filter((row, index) => row.cells.length > 1
    || (rows[index + 1] && areNeighboringRows(row, rows[index + 1])
      && Math.abs(row.cells[0]?.x - rows[index + 1].cells[0]?.x) <= COLUMN_ALIGNMENT));
  const nativeRowBounds = nativeTableRows.map(row => ({
    top: Math.min(...row.fragments.map(fragment => fragment.box[1])),
    bottom: Math.max(...row.fragments.map(fragment => fragment.box[3]))
  }));
  const scans = images.filter(box => {
    if (!hasNativeTable) return true;
    const centerY = (box[1] + box[3]) / 2;
    const inPageMargin = centerY <= viewport.height * 0.25 || centerY >= viewport.height * 0.75;
    const separateFromTable = nativeRowBounds.every(row =>
      box[3] < row.top - MIN_SCAN_HEIGHT || box[1] > row.bottom + MIN_SCAN_HEIGHT);
    const smallDecoration = (box[2] - box[0]) <= viewport.width * SMALL_DECORATION_RATIO
      && (box[3] - box[1]) <= viewport.height * SMALL_DECORATION_RATIO;
    // Small header/footer artwork must not force OCR of an otherwise native
    // table. Larger scans in the same margin still need to be recognized.
    if (ignoreSmallMarginDecorations && inPageMargin && separateFromTable && smallDecoration) return false;
    return (box[2] - box[0] >= MIN_SCAN_WIDTH && box[3] - box[1] >= MIN_SCAN_HEIGHT);
  });
  if (scans.length > MAX_COLUMNS) throw new Error('capture:grid-size');
  return scans.length ? pageSections(rows, scans, viewport) : [{ table: extractRows(rows) }];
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
