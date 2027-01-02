import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { snapshotPage, snapshotFonts, renderPage, collectPageAssets } from '../src/features/pdf-to-word/adapters/pdfjs.js';
import { prepareWordScene } from '../src/features/pdf-to-word/adapters/scene.js';
import { inferDocument } from '../src/features/pdf-to-word/core/layout.js';
import { resultTargets } from '../src/features/pdf-to-word/core/result-edit.js';
import { createWordBytes } from '../src/features/pdf-to-word/adapters/docx.js';

// Version 1 symbol encoding "ToolKnit". Check every module in the packaged DOCX.
const rows = [
  '111111101111101111111', '100000101101101000001', '101110100111001011101',
  '101110100101101011101', '101110101000101011101', '100000101010001000001',
  '111111101010101111111', '000000001111000000000', '111001101111111110011',
  '010011001000010111101', '001001111110011010001', '010010000110100101000',
  '010011110100011101001', '000000001011011011110', '111111100011110010001',
  '100000101011011011000', '101110100111111001010', '101110100010000011100',
  '101110101010001011111', '100000101110100111000', '111111101010001101101'
];
const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
for (const [mode, unit] of [['cells', 1], ['runs', 3], ['bitmap', 2]]) {
  const page = pdf.addPage([400, 500]);
  page.drawText('Invoice number 42', { x: 40, y: 410, font, size: 12 });
  const side = rows.length * unit, image = createCanvas(side, side), ctx = image.getContext('2d');
  ctx.fillStyle = 'white'; ctx.fillRect(0, 0, side, side); ctx.fillStyle = 'black';
  rows.forEach((row, y) => {
    for (const match of row.matchAll(mode === 'runs' ? /1+/g : /1/g)) {
      const x = match.index * unit, width = match[0].length * unit;
      if (mode === 'bitmap') ctx.fillRect(x, y * unit, width, unit);
      else page.drawRectangle({ x: 280 + x, y: 350 + side - (y + 1) * unit, width, height: unit, color: rgb(0, 0, 0) });
    }
  });
  if (mode === 'bitmap') page.drawImage(await pdf.embedPng(image.toBuffer('image/png')), { x: 280, y: 350, width: side, height: side });
}
const task = getDocument({ data: await pdf.save(), fontExtraProperties: true, verbosity: 0,
  standardFontDataUrl: 'node_modules/pdfjs-dist/standard_fonts/' });
try {
  const doc = await task.promise;
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i), canvas = createCanvas(1, 1);
    const snapshot = await snapshotPage(page, OPS);
    await renderPage(page, canvas, {});
    snapshot.fonts = snapshotFonts(page, snapshot.fontIds);
    const scene = prepareWordScene(snapshot, { preserveGeometry: true, measurementContext: canvas.getContext('2d') });
    const assets = await collectPageAssets(scene, canvas, createCanvas);
    assert.equal(assets.length, 1, `page ${i} should contain one complete QR picture`);
    assert(scene.items.some(item => item.type === 'text' && item.text === 'Invoice number 42'));
    for (const preserveGeometry of [true, false]) {
      const layout = inferDocument([scene], { preserveGeometry });
      assert.equal(resultTargets(layout.pages[0]).filter(target => target.type === 'image').length, 1);
      const output = await createWordBytes(layout, assets, { preserveGeometry });
      const zip = await JSZip.loadAsync(output.bytes), pictures = zip.file(/^word\/media\/.*\.png$/);
      assert.equal(pictures.length, 1);
      assert.match(await zip.file('word/document.xml').async('string'), /<a:blip /);
      const image = await loadImage(await pictures[0].async('nodebuffer'));
      const ctx = createCanvas(image.width, image.height).getContext('2d');
      ctx.drawImage(image, 0, 0);
      // The PDF crop rounds its two pixel bounds outwards independently.
      const sx = image.width / rows.length, sy = image.height / rows.length;
      assert(Math.abs(image.width - image.height) <= 1);
      for (const [y, row] of rows.entries()) for (const [x, bit] of [...row].entries()) {
        const red = ctx.getImageData((x + .5) * sx, (y + .5) * sy, 1, 1).data[0];
        assert.equal(red < 128, bit === '1', `page ${i}, module ${x},${y}`);
      }
    }
    page.cleanup();
  }
} finally { await task.destroy(); }
console.log('PDF to Word retains complete vector and bitmap QR pictures in both layouts.');
