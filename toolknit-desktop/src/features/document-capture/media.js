import { readLimitedBinaryFile } from '../../platform/binary-input.js';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';
import { pdfjsDocumentOptions } from '../../shared/pdfjs-options.js';
import { readRasterDimensions } from '../../core/image-dimensions.js';

export const inputLimit = 24 * 1024 * 1024;
export const pageLimit = 40;
const maxPixels = 12_000_000;
const maxSide = 8000;

export const captureError = code => new Error('capture:' + code);
export const releaseCanvas = canvas => { if (canvas) canvas.width = canvas.height = 1; };

async function readInput(file, invoke, check, { maxPdfBytes = inputLimit, pdfSizeErrorCode = 'size' } = {}) {
  if (!/\.(pdf|png|jpe?g|webp)$/i.test(file.name)) throw captureError('type');
  const isPdf = /\.pdf$/i.test(file.name);
  const maxBytes = isPdf ? maxPdfBytes : inputLimit;
  const sizeErrorCode = isPdf ? pdfSizeErrorCode : 'size';
  const size = file.path ? await invoke('get_file_size', { path: file.path }) : file.size;
  check();
  if (!(size > 0 && size <= maxBytes)) throw captureError(sizeErrorCode);
  let bytes;
  try {
    bytes = file.path
      ? await readLimitedBinaryFile(invoke, { path: file.path, maxBytes })
      : new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    if (/exceeds the requested size limit/i.test(String(error?.message || error))) {
      throw captureError(sizeErrorCode);
    }
    throw error;
  }
  check();
  if (!bytes.length || bytes.length > maxBytes) throw captureError(sizeErrorCode);
  return bytes;
}

export async function openPdf(bytes, operation) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  operation.check();
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const task = pdfjs.getDocument(pdfjsDocumentOptions({
    data: bytes.slice(), isEvalSupported: false, stopAtErrors: true, enableXfa: false
  }));
  operation.loadingTask = task;
  let encrypted = false;
  task.onPassword = () => {
    encrypted = true;
    void task.destroy().catch(() => {});
  };
  try {
    const pdf = await task.promise;
    operation.check();
    if (!pdf.numPages || pdf.numPages > pageLimit) throw captureError('pages');
    return pdf;
  } catch (error) {
    await task.destroy().catch(() => {});
    throw encrypted ? captureError('password') : error;
  } finally {
    operation.loadingTask = null;
  }
}

function validateDimensions(width, height) {
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= maxSide)
    || width * height > maxPixels) throw captureError('dimensions');
}

export function makeCanvas(width, height) {
  validateDimensions(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function pngBytes(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob) return reject(captureError('encode'));
      blob.arrayBuffer().then(buffer => resolve(new Uint8Array(buffer)), reject);
    }, 'image/png');
  });
}

export async function openCapture(file, invoke, operation, inputOptions) {
  const bytes = await readInput(file, invoke, operation.check, inputOptions);
  if (/\.pdf$/i.test(file.name)) {
    const pdf = await openPdf(bytes, operation);
    return { pdf, count: pdf.numPages, close: () => pdf.loadingTask.destroy() };
  }
  const dimensions = readRasterDimensions(bytes, file.name.split('.').pop().toLowerCase());
  if (!dimensions) throw captureError('type');
  validateDimensions(dimensions.width, dimensions.height);
  const bitmap = await createImageBitmap(new Blob([bytes]), { imageOrientation: 'from-image' });
  try {
    operation.check();
    validateDimensions(bitmap.width, bitmap.height);
    return { bitmap, count: 1, close: () => bitmap.close() };
  } catch (error) {
    bitmap.close();
    throw error;
  }
}

export function pageViewport(page) {
  const { width, height } = page.getViewport({ scale: 1 });
  if (![width, height].every(n => Number.isFinite(n) && n >= 1 && n <= 14400)) {
    throw captureError('dimensions');
  }
  const scale = Math.min(2.5, Math.sqrt(maxPixels * .98 / (width * height)), (maxSide - 1) / width, (maxSide - 1) / height);
  return page.getViewport({ scale });
}

export async function capturePage(source, index, operation) {
  operation.check();
  if (!source.pdf) {
    const { bitmap } = source;
    const canvas = makeCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    return { canvas, width: bitmap.width * .75, height: bitmap.height * .75 };
  }
  const page = await source.pdf.getPage(index + 1);
  operation.check();
  const viewport = pageViewport(page);
  const canvas = makeCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  try {
    operation.renderTask = page.render({
      canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff', annotationMode: 0
    });
    await operation.renderTask.promise;
    operation.check();
    return { canvas, width: viewport.width / viewport.scale, height: viewport.height / viewport.scale };
  } catch (error) {
    releaseCanvas(canvas);
    throw error;
  } finally {
    operation.renderTask = null;
    page.cleanup();
  }
}

export function paintCanvas(original, canvas) {
  canvas.width = original.width;
  canvas.height = original.height;
  canvas.getContext('2d').drawImage(original, 0, 0);
}

export function normalizedBox(x1, y1, x2, y2, width, height) {
  const x = Math.max(0, Math.min(x1, x2)) / width;
  const y = Math.max(0, Math.min(y1, y2)) / height;
  const right = Math.min(width, Math.max(x1, x2)) / width;
  const bottom = Math.min(height, Math.max(y1, y2)) / height;
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

export function pixelBox(box, width, height) {
  const x = Math.floor(box.x * width);
  const y = Math.floor(box.y * height);
  return {
    x, y,
    width: Math.min(width, Math.ceil((box.x + box.width) * width)) - x,
    height: Math.min(height, Math.ceil((box.y + box.height) * height)) - y
  };
}
