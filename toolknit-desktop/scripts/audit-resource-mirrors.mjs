// Explicit public HTTPS verification. Never consumes application credentials.
import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, stat, writeFile, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
const run = promisify(execFile), root = path.resolve('tmp/dependency-mirrors-2026-11-23');
const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
const prepare = process.argv.includes('--prepare-config');
const rangesOnly = process.argv.includes('--ranges-only');
if (prepare) {
  const routes = manifest.files.map(file => `location = /toolknit-mirror/${file.path} {\n    alias /srv/toolknit-mirror/resources-20261123/${file.path};\n    default_type application/octet-stream;\n    max_ranges 1;\n    limit_rate 4m;\n    add_header Link '</toolknit-mirror/licenses/Download-Models-Notice.txt>; rel="describedby"';\n}\n`);
  for (const name of ['Download-Models-Notice.txt', 'Download-Whisper-MIT.txt', 'Download-Mozilla-MPL-2.0.txt', 'Apache-2.0.txt']) routes.push(`location = /toolknit-mirror/licenses/${name} {\n    alias /srv/toolknit-mirror/resources-20261123/licenses/${name};\n    default_type text/plain;\n}\n`);
  routes.push('location = /toolknit-mirror/resource-manifest.json {\n    alias /srv/toolknit-mirror/manifest.json;\n    default_type application/json;\n}\n');
  await writeFile(path.join(root, 'resources-mirror.conf'), routes.join('\n'));
  console.log('Prepared exact-path mirror configuration.');
} else {
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'public-'));
  const report = { measuredAt: new Date().toISOString(), checks: [], failures: [] };
  const prepared = rangesOnly ? JSON.parse(await readFile(path.join(root, 'prepared-verification.json'), 'utf8')).files : null;
  let next = 0;
  async function worker() {
    while (next < manifest.files.length) {
      const file = manifest.files[next++], started = performance.now();
      const url = `https://hqyx.website/toolknit-mirror/${file.path}`, target = path.join(directory, path.basename(file.path));
      try {
        const options = ['--disable', '--fail', '--silent', '--show-error', '--proto', '=https', '--connect-timeout', '12', '--max-time', rangesOnly ? '90' : '1800'];
        const firstBytes = Math.min(1048576, file.bytes);
        const range = await run('curl.exe', [...options, '--range', `0-${firstBytes - 1}`, '--output', target, '--write-out', '%{http_code}', url], { windowsHide: true, timeout: 1805000 });
        assert.equal(range.stdout, '206'); assert.equal((await stat(target)).size, firstBytes);
        if (rangesOnly) {
          const identity = prepared.find(item => item.path === file.path);
          assert.equal(identity?.sha256, file.sha256);
          assert.equal(createHash('sha256').update(await readFile(target)).digest('hex'), identity.firstRangeSha256);
          const start = Math.max(0, file.bytes - 65536);
          const last = await run('curl.exe', [...options, '--range', `${start}-${file.bytes - 1}`, '--output', target, '--write-out', '%{http_code}', url], { windowsHide: true, timeout: 95000 });
          assert.equal(last.stdout, '206');
          assert.equal(createHash('sha256').update(await readFile(target)).digest('hex'), identity.lastRangeSha256);
          report.checks.push({ path: file.path, range: 206, firstAndLastRangesVerified: true, fullBodyOnThisClient: false });
          console.log(`Verified public ranges: ${file.path}`);
          continue;
        }
        if (firstBytes < file.bytes) {
          const resumed = await run('curl.exe', [...options, '--continue-at', '-', '--output', target, '--write-out', '%{http_code}', url], { windowsHide: true, timeout: 1805000 });
          assert.equal(resumed.stdout, '206');
        }
        assert.equal((await stat(target)).size, file.bytes);
        const digest = createHash('sha256'); for await (const chunk of createReadStream(target)) digest.update(chunk);
        assert.equal(digest.digest('hex'), file.sha256);
        report.checks.push({ path: file.path, bytes: file.bytes, sha256: file.sha256, range: 206, resumed: firstBytes < file.bytes, seconds: +((performance.now() - started) / 1000).toFixed(2) });
        console.log(`Verified public mirror: ${file.path}`);
      } catch (error) {
        report.failures.push({ path: file.path, code: typeof error.code === 'number' ? error.code : 'verification-failed' });
        console.error(`Mirror verification failed: ${file.path}`);
      } finally { await rm(target, { force: true }); await writeFile(path.join(root, rangesOnly ? 'public-range-verification.json' : 'public-verification.json'), JSON.stringify(report, null, 2)); }
    }
  }
  try { await Promise.all([worker(), worker(), worker()]); }
  finally { await rm(directory, { recursive: true, force: true }); }
  if (report.failures.length || report.checks.length !== manifest.files.length) process.exitCode = 1;
}
