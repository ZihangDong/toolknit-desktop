import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { listSourceFiles } from './lib/source-inventory.mjs';
import { assertReleaseFilePolicy, isPrivateSkillFile } from './lib/release-file-policy.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = file => readFile(path.join(root, file), 'utf8');
async function files(directory) {
  const result = [];
  for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
    const name = `${directory}/${entry.name}`;
    if (entry.isDirectory()) result.push(...await files(name));
    else if (entry.isFile()) result.push(name);
    else throw new Error(`Unexpected non-regular release asset: ${name}`);
  }
  return result;
}

const pkg = JSON.parse(await read('package.json'));
const config = JSON.parse(await read('src-tauri/tauri.conf.json'));
assert.equal(config.version, pkg.version);
assert.equal(config.build.frontendDist, '../dist');
assert.ok(config.app.windows.every(window => window.devtools === false));
assert.deepEqual(config.app.security.capabilities, ['default', 'main-window-drag', 'screenshot-windows', 'desktop-feedback', 'file-search-windows', 'recording-toolbar']);
const mainWindowDrag = JSON.parse(await read('src-tauri/capabilities/main-window-drag.json'));
assert.deepEqual(mainWindowDrag.windows, ['main']);
assert.deepEqual(mainWindowDrag.permissions, ['core:window:allow-cursor-position', 'core:window:allow-outer-size']);
const recordingToolbar = JSON.parse(await read('src-tauri/capabilities/recording-toolbar.json'));
assert.deepEqual(recordingToolbar.windows, ['screen-recording-toolbar']);
assert.deepEqual(recordingToolbar.permissions, ['core:window:allow-start-dragging']);
const fileSearchCapability = JSON.parse(await read('src-tauri/capabilities/file-search.json'));
assert.deepEqual(fileSearchCapability.windows, ['file-search-bar','file-search-results','file-search-menu']);
assert.deepEqual(fileSearchCapability.permissions, ['core:event:allow-listen','core:event:allow-unlisten']);
const feedbackCapability=JSON.parse(await read('src-tauri/capabilities/desktop-feedback.json'));
assert.deepEqual(feedbackCapability.windows,['screenshot-toast']);
assert.deepEqual(feedbackCapability.permissions,['core:event:allow-listen','core:event:allow-unlisten']);
assert.ok(config.app.windows.every(window => !/remote-debugging|auto-open-devtools/i.test(window.additionalBrowserArgs || '')));
const publicFiles = await files('public');
const distFiles = await files('dist');
assertReleaseFilePolicy([...publicFiles, ...distFiles, ...config.bundle.resources]);
const trackedFiles = execFileSync('git', ['ls-files', '-z'], {
  cwd: path.dirname(root), windowsHide: true
}).toString('utf8').split('\0').filter(Boolean);
assert.ok(!trackedFiles.some(isPrivateSkillFile), 'Private Skills must not be tracked in the repository');
const requiredAssets = ['logo.png', 'assets/spider.png', 'assets/backgrounds/default-dark-mountain.jpg',
  'assets/donate/ToolKnit-Alipay.png', 'assets/donate/ToolKnit-WeChat.png'];
for (const asset of requiredAssets) {
  assert.ok(publicFiles.includes(`public/${asset}`), `Required source asset missing: ${asset}`);
  assert.ok(distFiles.includes(`dist/${asset}`), `Required built asset missing: ${asset}`);
  const source = await readFile(path.join(root, 'public', asset));
  const built = await readFile(path.join(root, 'dist', asset));
  assert.ok(source.length > 0, `Required asset is empty: ${asset}`);
  assert.ok(source.equals(built), `Built asset differs from its original: ${asset}`);
}
const obsolete = /(?:^|\/)(?:controls\.html|home-web-preview\.png|INTER-OFL\.txt|inter-variable\.woff2|Fonarto-[^/]+|font-lab)(?:\/|$)/i;
assert.ok(!publicFiles.some(file => obsolete.test(file)), 'Obsolete assets must stay outside public');
assert.ok(!distFiles.some(file => obsolete.test(file)), 'Obsolete assets must not be copied to dist');
for (const file of ['controls.html', 'assets/openjpeg.wasm', 'assets/qcms_bg.wasm']) {
  assert.ok(!distFiles.includes(`dist/${file}`), `Unreferenced legacy asset must not ship: ${file}`);
}
for (const file of ['openjpeg.wasm', 'qcms_bg.wasm']) {
  assert.ok(distFiles.includes(`dist/assets/pdfjs/wasm/${file}`), `Version-matched PDF.js decoder missing: ${file}`);
}
const fonts = ['Alibaba-PuHuiTi-Bold.ttf', 'Alibaba-PuHuiTi-Medium.ttf', 'Montserrat-Bold.otf',
  'Montserrat-Regular.otf', 'NotoSansSC-Regular.ttf', 'NotoSansSC-Semibold.ttf'];
assert.deepEqual(distFiles.filter(file => /^dist\/assets\/fonts\/.*\.(?:ttf|otf|woff2?)$/.test(file))
  .map(file => path.basename(file)).sort(), fonts.sort());
for (const language of ['zh', 'en']) {
  const source = await read(`src/locales/${language}.json`);
  const names = [...source.matchAll(/^  "([^"]+)":\s*\{/gm)].map(match => match[1]);
  assert.equal(new Set(names).size, names.length, `${language}: duplicate top-level locale group`);
  assert.ok(JSON.parse(source).common.openLinkFailed);
}

const forbiddenMarkers = ['ai-doc-editor-demo', 'ai-table-demo', 'AI Table development fixture',
  'AI document editor development fixture', 'plugin:webview|internal_toggle_devtools', 'remote-debugging-port=9223'];
for (const file of distFiles.filter(file => /\.(?:js|html)$/.test(file))) {
  const text = await read(file);
  for (const marker of forbiddenMarkers) assert.ok(!text.includes(marker), `Development marker in ${file}: ${marker}`);
}
const hashes = new Map();
let publicBytes = 0;
for (const file of publicFiles) {
  const contents = await readFile(path.join(root, file));
  publicBytes += contents.length;
  const digest = createHash('sha256').update(contents).digest('hex');
  const matches = hashes.get(digest) || [];
  matches.push(file);
  hashes.set(digest, matches);
}
const nativeResources = [];
for (const file of config.bundle.resources) {
  assert.ok(!file.includes('office-kernel'), 'The Office runtime must be downloaded separately');
  const info = await stat(path.resolve(root, 'src-tauri', file));
  assert.ok(info.isFile() && info.size > 0, `Missing bundle resource: ${file}`);
  nativeResources.push({ file, bytes: info.size });
}
const bundledTaskbarArchives = {
  'x64.zip': '7c0007cc1a1a1f6a3124fee3551fc3653a301d3162aeba78ed9ecf4cdd16aea3',
  'arm64.zip': '1d35f909fad8d6619e0a42a78e221f92f84e98299ad4c0840293ef0343b12f22',
  'source.zip': '07ed1709e6ca5d4c858a307f56568346fed4837df3bbd8917372505fb3d79f36'
};
for (const [suffix, expected] of Object.entries(bundledTaskbarArchives)) {
  const file = `src-tauri/resources/taskbar-appearance/TranslucentTB-2026.4-${suffix}`;
  const bytes = await readFile(path.join(root, file));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, `Unexpected taskbar archive: ${file}`);
}
const sourceFiles = listSourceFiles(path.dirname(root))
  .filter(file => /^toolknit-desktop\/(?:src|scripts|cli)\/.*\.(?:m?js|cjs|css|html)$/.test(file));
const sources = (await Promise.all(sourceFiles.map(file => readFile(path.resolve(root, '..', file), 'utf8')))).join('\n');
const dependencyReferences = Object.keys(pkg.dependencies).map(name => ({ name, referenced: sources.includes(name) }));
const report = { version: pkg.version, checkedAt: new Date().toISOString(), devtoolsEnabledAtStartup: false,
  privateSkillFiles: 0, privateMaintenanceArtifacts: 0,
  publicFileCount: publicFiles.length, publicBytes, distFileCount: distFiles.length,
  duplicatePublicFiles: [...hashes.values()].filter(group => group.length > 1), fonts,
  dependencyReferences, nativeResources, checks: 'passed' };
await mkdir(path.join(root, 'tmp'), { recursive: true });
await writeFile(path.join(root, 'tmp/v3-release-artifact-audit.json'), JSON.stringify(report, null, 2));
console.log(`Release artifact audit passed: ${publicFiles.length} public files, ${distFiles.length} built files, ${nativeResources.length} native resources.`);
console.log(`Exact public duplicates: ${report.duplicatePublicFiles.length}; dependencies requiring review: ${dependencyReferences.filter(item => !item.referenced).map(item => item.name).join(', ') || 'none'}.`);
