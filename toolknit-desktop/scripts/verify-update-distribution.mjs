import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { stat } from 'node:fs/promises';

const [universalInstaller, currentUserInstaller, ...options] = process.argv.slice(2);
const verifyGithub = options.length === 1 && options[0] === '--published';
const name = universalInstaller && path.basename(universalInstaller);
const version = /^toolknit-desktop_((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))_x64-setup\.exe$/.exec(name)?.[1];
const currentUserName = `toolknit-desktop_${version}_x64-current-user-setup.exe`;
if (!version || !currentUserInstaller || path.basename(currentUserInstaller) !== currentUserName || (options.length && !verifyGithub)) {
  throw new Error('Usage: node scripts/verify-update-distribution.mjs UNIVERSAL_INSTALLER CURRENT_USER_INSTALLER [--published]');
}

const tag = `v${version}`;
const maxInstallerBytes = 512 * 1024 * 1024;

async function digestStream(stream, expectedBytes) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > expectedBytes) throw new Error('Installer is larger than the accepted build');
    hash.update(chunk);
  }
  if (bytes !== expectedBytes) throw new Error('Installer is smaller than the accepted build');
  return hash.digest('hex');
}

const reports = await Promise.all([universalInstaller, currentUserInstaller].map(async installer => {
  const name = path.basename(installer);
  const key = `release/${tag}/${name}`;
  const url = `https://toolknit-downloads-u1ll6equ.cdn.7caiyun.com/${key}`;
  const details = await stat(installer);
  if (!details.isFile() || details.size < 1 || details.size > maxInstallerBytes) {
    throw new Error(`Accepted installer must be a regular file within the desktop update size limit: ${name}`);
  }
  const sha256 = await digestStream(createReadStream(installer), details.size);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(180_000) });
  if (!response.ok || !response.body) throw new Error(`Qicaiyun download failed (HTTP ${response.status}) for ${key}`);
  if (await digestStream(response.body, details.size) !== sha256) {
    throw new Error(`Qicaiyun installer SHA-256 does not match the accepted build: ${name}`);
  }
  return { name, key, bytes: details.size, sha256 };
}));

if (verifyGithub) {
  const releaseResponse = await fetch(`https://api.github.com/repos/ZihangDong/toolknit-desktop/releases/tags/${tag}`, {
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers: { Accept: 'application/vnd.github+json' }
  });
  if (!releaseResponse.ok) throw new Error(`GitHub release metadata returned HTTP ${releaseResponse.status}`);
  const release = await releaseResponse.json();
  if (release.tag_name !== tag || release.draft !== false || release.prerelease !== false || !release.published_at) {
    throw new Error('Expected a published stable upstream GitHub release');
  }
  if (!Array.isArray(release.assets)) throw new Error('GitHub release metadata is missing its assets');
  for (const { name, bytes, sha256 } of reports) {
    const assets = release.assets.filter(asset => asset.name === name);
    if (
      assets.length !== 1 || assets[0].state !== 'uploaded' ||
      assets[0].size !== bytes || assets[0].digest !== `sha256:${sha256}`
    ) {
      throw new Error(`GitHub release asset does not match the accepted Qicaiyun installer: ${name}`);
    }
  }
}

console.log(JSON.stringify({ version, assets: reports, githubVerified: verifyGithub }));
