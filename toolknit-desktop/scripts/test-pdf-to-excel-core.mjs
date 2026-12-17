import assert from 'node:assert/strict';
import { extractPdfTextTable, planPdfTableSections } from '../src/features/document-capture/pdf-table.js';
import { extractOcrTextTable } from '../src/features/document-capture/ocr-table.js';
import { MAX_TABLE_CELL_LENGTH } from '../src/features/document-capture/table-limits.js';
import { PDF_TO_EXCEL_MAX_INPUT_BYTES } from '../src/features/pdf-to-excel/limits.js';

assert.equal(PDF_TO_EXCEL_MAX_INPUT_BYTES, 50 * 1024 * 1024);

const item = (str, x, y, width = 48, height = 12) => ({
  str,
  width,
  height,
  transform: [height, 0, 0, height, x, y]
});

const table = extractPdfTextTable([
  item('Name', 40, 220), item('Amount', 190, 220),
  item('Books', 40, 200), item('12.50', 190, 200),
  item('Pens', 40, 180), item('3.00', 190, 180)
]);

assert.deepEqual(table.values, [
  ['Name', 'Amount'],
  ['Books', '12.50'],
  ['Pens', '3.00']
]);

const oneColumn = extractPdfTextTable([
  item('First line', 40, 120), item('Second line', 40, 100)
]);
assert.deepEqual(oneColumn.values, [['First line'], ['Second line']]);
const compactColumns = extractPdfTextTable([
  item('A', 40, 150, 7), item('B', 70, 150, 7),
  item('1', 40, 120, 7), item('2', 70, 120, 7)
]);
assert.deepEqual(compactColumns.values, [['A', 'B'], ['1', '2']]);

const rightAlignedRows = [
  ['Item', 'Qty', 'Amount'], ['Books', '2', '8'],
  ['Tables', '12', '1200'], ['Desks', '240', '1200000']
];
const rightAlignedItems = rightAlignedRows.flatMap((values, index) => {
  const y = 300 - 40 * index;
  const textWidth = (value, factor = 26) => value.length * factor;
  return [
    item(values[0], 45, y, textWidth(values[0])),
    item(values[1], 300 - textWidth(values[1]), y, textWidth(values[1])),
    item(values[2], 500 - textWidth(values[2]), y, textWidth(values[2]))
  ];
});
const rightAligned = extractPdfTextTable(rightAlignedItems);
assert.equal(rightAligned.values[0].length, 3);
assert.deepEqual(rightAligned.values, rightAlignedRows);
assert.equal(rightAligned.values.slice(1).reduce((sum, row) => sum + Number(row[2]), 0), 1201208);

const offsetRightCell = extractPdfTextTable([
  item('A', 40, 150, 7), item('B', 230, 150, 7),
  item('1', 40, 120, 7), item('2', 231, 121, 7),
  item('3', 40, 90, 7), item('4', 230, 90, 7)
]);
assert.deepEqual(offsetRightCell.values, [['A', 'B'], ['1', '2'], ['3', '4']]);

const sparseColumn = extractPdfTextTable([
  item('A', 40, 150, 7), item('B', 230, 150, 7), item('1', 40, 120, 7)
]);
assert.deepEqual(sparseColumn.values, [['A', 'B'], ['1', '']]);
const sparseExtra = extractPdfTextTable([
  item('A', 40, 160, 7), item('C', 230, 160, 7),
  item('1', 40, 130, 7), item('3', 230, 130, 7),
  item('4', 40, 100, 7), item('6', 230, 100, 7),
  item('5', 130, 70, 7)
]);
assert.deepEqual(sparseExtra.values, [['A', '', 'C'], ['1', '', '3'], ['4', '', '6'], ['', '5', '']]);
const mixedAlignment = [
  item('Item', 40, 160, 20), item('Qty', 205, 160, 20), item('Amount', 345, 160, 40),
  item('Books', 40, 130), item('2', 293, 130, 7), item('8', 493, 130, 7),
  item('Tables', 40, 100), item('1200', 472, 100, 28),
  item('Desks', 40, 70), item('240', 279, 70, 21), item('1200000', 451, 70, 49)
];
assert.deepEqual(extractPdfTextTable(mixedAlignment).values, [
  rightAlignedRows[0], rightAlignedRows[1], ['Tables', '', '1200'], rightAlignedRows[3]
]);
const separated = planPdfTableSections(mixedAlignment, { convertToViewportPoint: (x, y) => [x, y] },
  [], [], [[250, 50, 250, 170]]);
assert.deepEqual(separated.readNative()[0].table.values.slice(0, 2), [
  ['Item', 'Qty', '', 'Amount'], ['Books', '', '2', '8']
], 'a vertical ruling separates a sparse heading from an independent data column');
const shortInvoice = [item('Invoice 42', 40, 210), item('2026-12-01', 420, 210, 62), ...mixedAlignment.slice(0, 6)];
assert.deepEqual(extractPdfTextTable(shortInvoice).values, [
  ['Invoice 42', '', '2026-12-01'], rightAlignedRows[0], rightAlignedRows[1]
]);
const shortSparse = planPdfTableSections(shortInvoice, { convertToViewportPoint: (x, y) => [x, y] },
  [], [], [30, 185, 250, 325, 530].map(x => [x, 110, x, 180]));
assert.deepEqual(shortSparse.readNative()[0].table.values, [
  ['Invoice 42', '', '', '2026-12-01'], ['Item', 'Qty', '', 'Amount'], ['Books', '', '2', '8']
], 'a short invoice must not merge a heading across a divider');
const unanchored = shortInvoice.map(cell => cell.str === 'Books' ? item('Books', 95, 130) : cell);
assert.ok(extractPdfTextTable(unanchored).values[0].length > 3, 'a single unanchored row is not evidence of a table');
const nonNumeric = shortInvoice.map(cell => cell.str === '8' ? item('Ref8', 475, 130, 25) : cell);
assert.ok(extractPdfTextTable(nonNumeric).values[0].length > 3, 'a reference containing digits is not an amount');
const rotatedItems = mixedAlignment.map(({ transform: [, , , , x, y], ...cell }) =>
  ({ ...cell, transform: [0, 12, -12, 0, 200 - y, x] }));
const rotatedGrid = planPdfTableSections(rotatedItems, { convertToViewportPoint: (x, y) => [y, x] },
  [], [], [[30, 250, 150, 250]]);
assert.deepEqual(rotatedGrid.readNative()[0].table.values, separated.readNative()[0].table.values);
assert.deepEqual(extractPdfTextTable([]).values, []);
assert.throws(() => extractPdfTextTable([item('x'.repeat(MAX_TABLE_CELL_LENGTH + 1), 40, 120)]), /capture:cell-size/);

const nativePdfItems = [
  item('Name', 40, 150), item('Amount', 230, 150),
  item('Books', 40, 120), item('12', 230, 120)
];
const viewport = { width: 580, height: 255, convertToViewportPoint: (x, y) => [x, 255 - y] };
for (const box of [[40, 0, 70, 60], [40, 0, 195, 22]]) {
  const { scans, readNative } = planPdfTableSections(nativePdfItems, viewport, [box]);
  assert.equal(scans.length, 1, 'either short dimension can occur on a second table');
  assert.deepEqual(readNative()[0].table.values, [['Name', 'Amount'], ['Books', '12']]);
}
for (const box of [[40, 0, 160, 60], [40, 195, 160, 255]]) {
  const { scans, readNative } = planPdfTableSections(nativePdfItems, viewport, [box]);
  assert.equal(scans.length, 1, 'a scan in the header or footer can contain a second table');
  assert.deepEqual(readNative()[0].table.values, [['Name', 'Amount'], ['Books', '12']]);
}

const edgeText = [item('Inventory', 40, 230), item('2026', 430, 230),
  item('Internal', 40, 10), item('Page 1', 430, 10)];
const scanWithEdgeText = planPdfTableSections(edgeText, viewport, [[0, 0, 580, 255]]);
assert.equal(scanWithEdgeText.scans.length, 1);
assert.deepEqual(scanWithEdgeText.scans[0].crop, { x: 0, y: 0, width: 1, height: 1 },
  'a page-sized raster must request OCR even with native header and footer text');
const nativeOverBackground = planPdfTableSections(nativePdfItems, viewport, [[0, 0, 580, 255]], [
  [40, 96, 88, 103], [230, 96, 278, 103], [40, 125, 88, 133], [230, 125, 278, 133]
]);
assert.deepEqual(nativeOverBackground.readNative()[0].table.values, [['Name', 'Amount'], ['Books', '12']]);
const mixedNativeAndScan = planPdfTableSections(nativePdfItems, viewport, [[90, 80, 500, 225]]);
assert.equal(mixedNativeAndScan.scans.length, 1, 'a body scan beside native table text remains an OCR section');
assert.equal(mixedNativeAndScan.readNative().length, 1, 'native table text remains available beside a scanned table');

const cornerTiles = planPdfTableSections(nativePdfItems, viewport, [[0, 0, 200, 100], [200, 100, 400, 200]]);
assert.equal(cornerTiles.scans.length, 2);
assert.deepEqual(cornerTiles.readNative().flatMap(section => section.table.values),
  [['Name'], ['Books']], 'native cells in the gap must survive even if images touch at a corner');

const alignedTiles = planPdfTableSections([], viewport, [[0, 0, 290, 255], [290, 0, 580, 255]]);
assert.equal(alignedTiles.scans.length, 1);
assert.deepEqual(alignedTiles.scans[0].crop, { x: 0, y: 0, width: 1, height: 1 });

const ocrLine = (left, right, y, offset = 0) => ({
  text: left + ' ' + right,
  x: 50,
  y,
  width: 410,
  height: 16,
  words: [
    { text: left, x: 50 + offset, y, width: 70, height: 16 },
    { text: right, x: 390 + offset, y, width: 70, height: 16 }
  ]
});
assert.deepEqual(extractOcrTextTable({ width: 600, height: 300, lines: [
  ocrLine('Name', 'Amount', 40), ocrLine('Books', '12.50', 90, 28), ocrLine('Pens', '3.00', 140, -25)
]}).values, [
  ['Name', 'Amount'], ['Books', '12.50'], ['Pens', '3.00']
]);

const crowded = Array.from({ length: 52 }, (_, index) => item(`C${index}`, index * 100, 100));
assert.throws(() => extractPdfTextTable(crowded), /capture:grid-size/);

console.log('PASS PDF text extraction groups positioned content into reviewable Excel rows and columns');
