import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';

const runner = process.env.TOOLKNIT_TEST_OCR_RUNNER;
const modelDirectory = process.env.TOOLKNIT_OCR_MODEL_DIR;
assert(runner, 'Set TOOLKNIT_TEST_OCR_RUNNER to the local OCR model test executable.');
assert(modelDirectory, 'Set TOOLKNIT_OCR_MODEL_DIR to the installed local OCR model directory.');
await Promise.all([access(runner), access(modelDirectory)]);
await import('./test-pdf-to-excel-ocr-browser.mjs');
