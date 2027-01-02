import { MEBIBYTE } from './bytes.js';
import { appPdfPageLimit } from './pdf-capacity.js';

export const PDF_EDITOR_LIMITS = Object.freeze({
  maxInputBytes: 150 * MEBIBYTE,
  get maxPages() { return appPdfPageLimit('ordinary', 500); },
  maxMergeFiles: 25,
  maxImageAssetBytes: 128 * MEBIBYTE,
  maxMergeTotalBytes: 150 * MEBIBYTE
});

export const PDF_TO_IMAGE_LIMITS = Object.freeze({
  maxFiles: 1,
  maxInputBytes: 150 * MEBIBYTE,
  get maxPages() { return appPdfPageLimit('heavy', 200); },
  maxLongPages: 20,
  maxPagesPerLongImage: 5,
  minGridPages: 4,
  maxGridPages: 9,
  gridGap: 24,
  maxRenderSide: 16_384,
  maxRenderPixels: 40_000_000,
  maxLongImageSide: 32_767,
  maxLongImagePixels: 60_000_000,
  maxEstimatedWorkingBytes: 384 * MEBIBYTE
});

export const PDF_ENHANCE_LIMITS = Object.freeze({
  maxInputBytes: 50 * MEBIBYTE,
  get maxPages() { return appPdfPageLimit('heavy', 100); },
  maxRenderPixelsPerPage: 8_000_000,
  maxTotalRenderPixels: 240_000_000,
  maxRenderDimension: 8_192,
  maxOutputBytes: 100 * MEBIBYTE
});

export const PDF_TEXT_LIMITS = Object.freeze({
  maxDocumentBytes: 150 * MEBIBYTE,
  get maxPages() { return appPdfPageLimit('ordinary', 300); },
  maxItemsPerPage: 100_000,
  maxCharacters: 2_000_000
});

export const PDF_SCAN_LIMITS = Object.freeze({
  inputBytes: 64 * MEBIBYTE,
  outputBytes: 100 * MEBIBYTE,
  get pages() { return appPdfPageLimit('heavy', 100); },
  pixels: 16_000_000,
  side: 8_192,
  timeoutMs: 10 * 60 * 1000
});

export const IMAGE_PDF_LIMITS = Object.freeze({
  inputBytes: 64 * MEBIBYTE,
  totalInputBytes: 256 * MEBIBYTE,
  pages: 100,
  inputPixels: 40_000_000,
  inputSide: 32_768,
  renderPixels: 16_000_000,
  renderSide: 8_192,
  outputBytes: 100 * MEBIBYTE,
  timeoutMs: 10 * 60 * 1000
});

export const PDF_TO_WORD_LIMITS = Object.freeze({
  inputBytes: 64 * MEBIBYTE,
  outputBytes: 64 * MEBIBYTE,
  get documentPages() { return appPdfPageLimit('heavy', 300); },
  get selectedPages() { return appPdfPageLimit('heavy', 100); },
  itemsPerPage: 100_000,
  items: 400_000,
  characters: 2_000_000,
  operationsPerPage: 250_000,
  operations: 5_000_000,
  renderPixels: 16_000_000,
  renderSide: 8_192,
  assetBytes: 32 * MEBIBYTE,
  backgroundLayersPerPage: 16,
  estimatedWorkingBytes: 512 * MEBIBYTE,
  chunkBytes: 2 * MEBIBYTE,
  timeoutMs: 10 * 60_000,
  aiRegions: 8,
  aiSourceIds: 512,
  aiRequestBytes: 6 * MEBIBYTE,
  aiResponseBytes: 256 * 1024,
  aiRequestMs: 45_000,
  aiConcurrency: 2,
  aiTotalMs: 90_000
});
