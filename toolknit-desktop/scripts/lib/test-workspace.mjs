import { mkdirSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function ensureDirectory(url) {
  const directory = fileURLToPath(url);
  mkdirSync(directory, { recursive: true });
  return realpathSync(directory);
}

export function testTempDir() {
  return ensureDirectory(new URL('../../tmp/test-runs/', import.meta.url));
}

export function repositoryTestTempDir() {
  return ensureDirectory(new URL('../../../tmp/', import.meta.url));
}
