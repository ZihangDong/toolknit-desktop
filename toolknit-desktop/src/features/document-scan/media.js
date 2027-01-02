import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';
import { pdfjsDocumentOptions } from '../../shared/pdfjs-options.js';
import { createScanWriter } from '../../shared/scanned-pdf-writer.js';
import { readRasterDimensions } from '../../core/image-dimensions.js';
import { readImageResolution } from '../../core/image-resolution.js';
import { SCAN_LIMITS } from '../../core/pdf-scan.js';

function surface(width, height) {
  return new OffscreenCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
}

function draw(bitmap, rotation, scale) {
  const swap = rotation % 180;
  const canvas = surface((swap ? bitmap.height : bitmap.width) * scale, (swap ? bitmap.width : bitmap.height) * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(rotation * Math.PI / 180);
  const w = swap ? canvas.height : canvas.width, h = swap ? canvas.width : canvas.height;
  ctx.drawImage(bitmap, -w / 2, -h / 2, w, h);
  return canvas;
}

async function encode(canvas, type) {
  try { return await canvas.convertToBlob({ type, quality: .95 }); }
  finally { canvas.width = canvas.height = 0; }
}

export async function makePage(blob, label, deviceId = '', dpi = 96, paper = null) {
  const bitmap = await createImageBitmap(blob);
  try {
    const { width, height } = bitmap;
    if (width * height > 72_000_000 || Math.max(width, height) > 32768) throw new Error('limit');
    const thumb = await encode(draw(bitmap, 0, Math.min(1, 160 / Math.max(width, height))), 'image/jpeg');
    if (deviceId && blob.type !== 'image/png') blob = await encode(draw(bitmap, 0, 1), 'image/png');
    return { blob, thumb, label, deviceId, rotation: 0, checked: false, width, height,
      ptWidth: paper?.width ?? width * 72 / dpi, ptHeight: paper?.height ?? height * 72 / dpi };
  } finally { bitmap.close(); }
}

export async function importFile(file, available) {
  if (!available || file.size > SCAN_LIMITS.inputBytes) throw new Error('limit');
  if (/\.(png|jpe?g)$/i.test(file.name)) {
    const bytes = new Uint8Array(await file.arrayBuffer()), ext = file.name.split('.').pop().toLowerCase();
    const size = readRasterDimensions(bytes, ext);
    if (!size) throw new Error('read');
    if (size.width * size.height > 40_000_000 || Math.max(size.width, size.height) > 32768) throw new Error('limit');
    // Snapshot the file so an explicit overwrite cannot invalidate a later retry.
    const page = await makePage(new Blob([bytes], { type: ext === 'png' ? 'image/png' : 'image/jpeg' }), file.name);
    const { dpiX, dpiY } = readImageResolution(bytes, ext);
    if (dpiX && dpiY) {
      page.ptWidth = page.width * 72 / dpiX;
      page.ptHeight = page.height * 72 / dpiY;
    }
    return [page];
  }
  if (!/\.pdf$/i.test(file.name)) throw new Error('read');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const task = pdfjs.getDocument(pdfjsDocumentOptions({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }));
  try {
    const pdf = await task.promise;
    if (pdf.numPages > available) throw new Error('limit');
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const paper = page.getViewport({ scale: 1 });
      const scale = Math.min(200 / 72, SCAN_LIMITS.side / Math.max(paper.width, paper.height),
        Math.sqrt(SCAN_LIMITS.pixels / (paper.width * paper.height)));
      const viewport = page.getViewport({ scale });
      const canvas = surface(viewport.width, viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#fff' }).promise;
      pages.push(await makePage(await encode(canvas, 'image/png'), file.name, '', 200, paper));
      page.cleanup();
    }
    return pages;
  } finally { await task.destroy(); }
}

async function render(page, format) {
  const bitmap = await createImageBitmap(page.blob);
  try {
    const blob = await encode(draw(bitmap, page.rotation, 1), format === 'png' ? 'image/png' : 'image/jpeg');
    return new Uint8Array(await blob.arrayBuffer());
  } finally { bitmap.close(); }
}

export async function exportBytes({ pages, format }) {
  if (format !== 'pdf') return render(pages[0], format);
  const writer = await createScanWriter(pages.length);
  for (const page of pages) {
    const { ptWidth, ptHeight, rotation } = page;
    const [width, height] = rotation % 180 ? [ptHeight, ptWidth] : [ptWidth, ptHeight];
    await writer.add({ jpeg: await render(page, 'jpg'), width, height });
  }
  return writer.finish();
}
