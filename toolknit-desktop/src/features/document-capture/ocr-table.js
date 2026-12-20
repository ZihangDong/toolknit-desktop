import { MAX_TABLE_CELL_LENGTH } from './table-limits.js';

const maxRows = 1200;
const maxColumns = 50;
const maxCells = 1200;

function tokensFromResult(result) {
  if (!Array.isArray(result?.lines) || !(result.width > 0 && result.height > 0)) {
    throw new Error('capture:ocr-result');
  }
  return result.lines.flatMap(line => {
    const candidates = Array.isArray(line.words) && line.words.length ? line.words : [line];
    return candidates.filter(word => typeof word.text === 'string' && word.text.trim()
      && [word.x, word.y, word.width, word.height].every(Number.isFinite)
      && word.width > 0 && word.height > 0).map(word => ({
      text: word.text.trim(),
      x: word.x,
      y: word.y,
      width: word.width,
      height: word.height,
      centerY: word.y + word.height / 2
    }));
  }).sort((left, right) => left.centerY - right.centerY || left.x - right.x);
}

function groupRows(tokens) {
  const rows = [];
  for (const token of tokens) {
    let row = rows.at(-1);
    const tolerance = Math.max(6, Math.min(token.height, row?.height || token.height) * 0.65);
    if (!row || Math.abs(token.centerY - row.centerY) > tolerance) {
      row = { centerY: token.centerY, height: token.height, tokens: [] };
      rows.push(row);
    }
    row.tokens.push(token);
    row.centerY = row.tokens.reduce((sum, item) => sum + item.centerY, 0) / row.tokens.length;
    row.height = Math.max(row.height, token.height);
  }
  if (rows.length > maxRows) throw new Error('capture:grid-size');
  return rows.map(row => ({ ...row, tokens: row.tokens.sort((a, b) => a.x - b.x) }));
}

function segmentsFromRows(rows) {
  return rows.map(row => {
    const segments = [];
    for (const token of row.tokens) {
      const previous = segments.at(-1);
      const gap = previous ? token.x - previous.right : Infinity;
      if (!previous || gap > Math.max(18, row.height * 0.85)) {
        segments.push({ x: token.x, right: token.x + token.width, words: [token.text] });
      } else {
        previous.right = Math.max(previous.right, token.x + token.width);
        const previousWord = previous.words.at(-1);
        const previousIsSingleCharacter = Array.from(previousWord).length === 1;
        const currentIsSingleCharacter = Array.from(token.text).length === 1;
        previous.words.push(previousIsSingleCharacter && currentIsSingleCharacter
          ? token.text : ' ' + token.text);
      }
    }
    return segments.map(segment => ({ ...segment, text: segment.words.join('') }));
  });
}

function repeatedColumnAnchors(segments) {
  const entries = segments.flatMap((row, rowIndex) => row.map(segment => ({ x: segment.x, rowIndex })))
    .sort((left, right) => left.x - right.x);
  const clusters = [];
  for (const entry of entries) {
    const cluster = clusters.at(-1);
    if (cluster && entry.x - cluster.last <= 32) {
      cluster.total += entry.x;
      cluster.count += 1;
      cluster.last = entry.x;
      cluster.rows.add(entry.rowIndex);
    } else {
      clusters.push({ x: entry.x, last: entry.x, total: entry.x, count: 1, rows: new Set([entry.rowIndex]) });
    }
  }
  const anchors = clusters.filter(cluster => cluster.rows.size >= 2)
    .map(cluster => cluster.total / cluster.count);
  if (anchors.length > maxColumns) throw new Error('capture:grid-size');
  return anchors;
}

export function extractOcrTextTable(result) {
  const rows = groupRows(tokensFromResult(result));
  if (!rows.length) return { values: [], rows: [], columns: [] };
  const segments = segmentsFromRows(rows);
  const anchors = repeatedColumnAnchors(segments);
  const columns = anchors.length > 1 ? anchors : [0];
  if (rows.length * columns.length > maxCells) throw new Error('capture:grid-size');

  const values = segments.map(row => {
    const cells = Array.from({ length: columns.length }, () => '');
    if (columns.length === 1) {
      cells[0] = row.map(segment => segment.text).join(' ');
    } else {
      const boundaries = columns.slice(1).map((anchor, index) => (columns[index] + anchor) / 2);
      for (const segment of row) {
        const boundaryIndex = boundaries.findIndex(boundary => segment.x < boundary);
        const column = boundaryIndex < 0 ? columns.length - 1 : boundaryIndex;
        cells[column] = cells[column] ? `${cells[column]} ${segment.text}` : segment.text;
      }
    }
    return cells;
  });
  if (values.some(row => row.some(value => value.length > MAX_TABLE_CELL_LENGTH))) {
    throw new Error('capture:cell-size');
  }
  return { values, rows: [], columns: [] };
}
