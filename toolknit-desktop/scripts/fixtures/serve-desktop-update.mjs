import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { setTimeout } from 'node:timers/promises';

const [version, installer, portArgument, currentUserInstaller, ...extra] = process.argv.slice(2);
const port = Number(portArgument);
const delay = Number(process.env.TOOLKNIT_QA_UPDATE_CHUNK_DELAY ?? 15);
if (
  !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(version) ||
  !installer || extra.length || !Number.isInteger(port) || port < 1 || port > 65535 ||
  !Number.isInteger(delay) || delay < 0 || delay > 2000
) {
  throw new Error('Usage: node scripts/fixtures/serve-desktop-update.mjs VERSION INSTALLER PORT [CURRENT_USER_INSTALLER]');
}
const tag = `v${version}`;
const assets = new Map();
const installers = [{ file: installer, suffix: 'setup' }];
if (currentUserInstaller) installers.push({ file: currentUserInstaller, suffix: 'current-user-setup' });
for (const { file, suffix } of installers) {
  const details = await stat(file);
  if (!details.isFile()) throw new Error('Installer must be a file');
  const sha256 = createHash('sha256');
  for await (const chunk of createReadStream(file)) sha256.update(chunk);
  const name = `toolknit-desktop_${version}_x64-${suffix}.exe`;
  assets.set(`/release/${tag}/${name}`, {
    file,
    metadata: { name, size: details.size, state: 'uploaded', digest: `sha256:${sha256.digest('hex')}` }
  });
}
const releasePath = `/repos/ZihangDong/toolknit-desktop/releases/tags/${tag}`;
const tagPaths = [
  '/repos/ZihangDong/toolknit-desktop/tags',
  '/api/v5/repos/ZihangDong/toolknit-desktop/tags'
];
const tags = JSON.stringify([{ name: tag }]);
const metadata = JSON.stringify({
  tag_name: tag,
  draft: false,
  prerelease: false,
  published_at: '2026-12-08T00:00:00Z',
  assets: Array.from(assets.values(), asset => asset.metadata)
});

createServer(async (request, response) => {
  const path = request.url?.split('?', 1)[0];
  if (request.method !== 'GET') {
    response.writeHead(405).end();
  } else if (path === releasePath || tagPaths.includes(path)) {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(path === releasePath ? metadata : tags);
  } else if (assets.has(path)) {
    const asset = assets.get(path);
    console.log(JSON.stringify({ event: 'download', path, name: asset.metadata.name }));
    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': asset.metadata.size
    });
    try {
      const source = createReadStream(asset.file, { highWaterMark: 256 * 1024 });
      await pipeline(source, async function* (chunks) {
        for await (const chunk of chunks) {
          await setTimeout(delay);
          yield chunk;
        }
      }, response);
    } catch (error) {
      if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') response.destroy(error);
    }
  } else {
    response.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => {
  console.log(JSON.stringify({
    origin: `http://127.0.0.1:${port}`, tag, releasePath,
    assets: Array.from(assets, ([path, asset]) => ({ path, ...asset.metadata }))
  }));
});
