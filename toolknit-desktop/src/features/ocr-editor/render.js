import { editCanvasFont, OCR_EDIT_LIMITS, editError, paintRegions, rotatedSize } from './core.js';
import { repairedRegion } from './repair.js';
export async function ensureEditFonts() {
  if (!document.fonts) return;
  try {
    const fonts = [400, 700].map(weight => `${weight} 16px "ToolKnit OCR Sans"`);
    const groups = await Promise.all(fonts.map(font => document.fonts.load(font)));
    if (groups.some((faces, index) => !faces.length || faces.some(face => face.status !== 'loaded') ||
      !document.fonts.check(fonts[index]))) throw editError('font');
  } catch { throw editError('font'); }
}
function linesFor(context, text, maxWidth) {
  const lines = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '';
    for (const char of Array.from(paragraph)) {
      if (line && context.measureText(line + char).width > maxWidth) { lines.push(line); line = ''; }
      line += char;
    }
    lines.push(line);
  }
  return lines;
}
export function layoutRegion(context, region) {
  context.font = editCanvasFont(region.font, region.size, region.bold);
  if (region.direction === 'vertical') {
    const lineHeight = region.size * 1.2, rows = Math.max(1, Math.floor(region.height / lineHeight));
    const columns = [];
    for (const paragraph of region.text.replace(/\r\n?/g, '\n').split('\n')) {
      const chars = Array.from(paragraph);
      if (!chars.length) columns.push([]);
      for (let i = 0; i < chars.length; i += rows) columns.push(chars.slice(i, i + rows));
    }
    const textWidth = columns.length * lineHeight, textHeight = Math.max(0, ...columns.map(column => column.length)) * lineHeight;
    const radians = region.angle * Math.PI / 180, cos = Math.abs(Math.cos(radians)), sin = Math.abs(Math.sin(radians));
    const glyphs = columns.flatMap((column, index) => column.map((text, row) => ({ text, x: textWidth - (index + 1) * lineHeight + (lineHeight - context.measureText(text).width) / 2, y: row * lineHeight })));
    return { lines: [], glyphs, lineHeight, textWidth, textHeight, overflow: !!region.text && (textWidth * cos + textHeight * sin > region.width + .5 || textWidth * sin + textHeight * cos > region.height + .5) };
  }
  const lines = linesFor(context, region.text, region.width), lineHeight = region.size * 1.2;
  const textWidth = Math.max(0,...lines.map(line => context.measureText(line).width)), textHeight = region.text ? lines.length * lineHeight : 0;
  const radians = region.angle * Math.PI / 180, cos = Math.abs(Math.cos(radians)), sin = Math.abs(Math.sin(radians));
  const overflow = !!region.text && (textWidth * cos + textHeight * sin > region.width + .5 || textWidth * sin + textHeight * cos > region.height + .5);
  return { lines, lineHeight, textWidth, textHeight, overflow };
}
export function replacementLayout(context, region) {
  const layout = layoutRegion(context, region);
  const x = region.angle ? -layout.textWidth / 2 : -region.width / 2;
  const y = region.angle ? -layout.textHeight / 2 : -region.height / 2;
  return { ...layout, x, y };
}
/** Every preview/export starts from immutable pixels, so editing never compounds erasure. */
export function renderEditedPage(page, { original = false, makeCanvas = () => document.createElement('canvas') } = {}) {
  const canvas = makeCanvas(), { width, height } = rotatedSize(page.source.width, page.source.height, page.rotation);
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d'); if (!context) throw editError('encode');
  context.fillStyle = '#ffffff'; context.fillRect(0,0,width,height);
  context.save();
  if (page.rotation === 90) { context.translate(width,0); context.rotate(Math.PI / 2); }
  else if (page.rotation === 180) { context.translate(width,height); context.rotate(Math.PI); }
  else if (page.rotation === 270) { context.translate(0,height); context.rotate(-Math.PI / 2); }
  context.drawImage(page.source,0,0);
  let repairPixels = 0;
  function repairBackground(region) {
    repairPixels += Math.ceil(region.width + 1) * Math.ceil(region.height + 1);
    if (repairPixels > OCR_EDIT_LIMITS.pagePixels) throw editError('repair-size');
    const repair = repairedRegion(page.source, region, makeCanvas);
    context.save(); context.beginPath(); context.rect(region.x, region.y, region.width, region.height); context.clip();
    context.drawImage(repair.canvas, repair.x, repair.y); context.restore();
    repair.canvas.width = repair.canvas.height = 1;
    return repair;
  }
  if (!original) for (const region of paintRegions(page.regions).filter(region => region.edited)) {
    let repair;
    if (region.repair === 'preserve' && region.sourceAreas) {
      for (const area of region.sourceAreas) {
        const x = Math.max(region.x, area.x), y = Math.max(region.y, area.y);
        const width = Math.min(region.x + region.width, area.x + area.width) - x;
        const height = Math.min(region.y + region.height, area.y + area.height) - y;
        if (width > 0 && height > 0) repairBackground({ ...area, x, y, width, height, repair:'preserve' });
      }
    } else if (region.repair !== 'preserve' || (region.eraseOriginal ?? Boolean(region.original))) {
      if ((region.repair && region.repair !== 'solid') || region.protect) {
        repair = repairBackground(region);
      } else { context.fillStyle = region.background; context.fillRect(region.x,region.y,region.width,region.height); }
    }
    context.save(); context.beginPath(); context.rect(region.x,region.y,region.width,region.height); context.clip();
    context.translate(region.x + region.width / 2,region.y + region.height / 2); context.rotate(region.angle * Math.PI / 180);
    const layout = replacementLayout(context, region); context.fillStyle = region.foreground; context.textBaseline = 'top';
    layout.glyphs?.forEach(glyph => context.fillText(glyph.text, layout.x + glyph.x, layout.y + glyph.y));
    layout.lines.forEach((line, i) => context.fillText(line, layout.x, layout.y + i * layout.lineHeight)); context.restore();
    if (repair?.mask) {
      context.save(); context.beginPath(); context.rect(region.x, region.y, region.width, region.height); context.clip();
      context.drawImage(repair.mask, repair.x, repair.y); context.restore();
      repair.mask.width = repair.mask.height = 1;
    }
  }
  context.restore(); return canvas;
}
export function canvasPng(canvas) { return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(editError('encode')), 'image/png')); }
export async function exportEditedPdf(pages, { searchable = false, check = () => {}, progress = () => {} } = {}) {
  const { PDFDocument } = await import('pdf-lib'); const pdf = await PDFDocument.create();
  let layer;
  if (searchable) {
    const { createSearchableLayer } = await import('./text-layer.js');
    check();
    layer = await createSearchableLayer(pdf, pages, { check, replacementLayout });
  }
  for (let index = 0; index < pages.length; index++) {
    check(); const canvas = renderEditedPage(pages[index]);
    try {
      const blob = await canvasPng(canvas); check(); const image = await pdf.embedPng(await blob.arrayBuffer());
      const sheet = pdf.addPage([canvas.width * .5,canvas.height * .5]); sheet.drawImage(image,{ x:0,y:0,width:sheet.getWidth(),height:sheet.getHeight() });
      layer?.write(sheet, index);
    } finally { canvas.width = canvas.height = 1; }
    progress((index + 1) / pages.length * 85); await new Promise(resolve => setTimeout(resolve,0));
  }
  check(); const bytes = await pdf.save(); check(); if (bytes.length > OCR_EDIT_LIMITS.outputBytes) throw editError('output'); return bytes;
}
