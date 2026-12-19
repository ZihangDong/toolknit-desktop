const { createRequire } = require('node:module');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const resolve = createRequire(path.join(root, 'package.json'));
const manifestPath = resolve.resolve('exceljs/package.json');
const excelRequire = createRequire(manifestPath);
const manifest = excelRequire(manifestPath);
const versions = { archiver: '8.0.0', unzipper: '0.12.5', uuid: '11.1.1' };
if (manifest.version !== '4.4.0') throw new Error('Review the archive patch for the new ExcelJS version.');
const dependencyManifest = (requireFrom, name) => {
  let directory = path.dirname(requireFrom.resolve(name));
  while (path.basename(directory) !== name) {
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error(`Cannot find the manifest for ${name}.`);
    directory = parent;
  }
  return path.join(directory, 'package.json');
};
for (const [name, version] of Object.entries(versions)) {
  if (excelRequire(dependencyManifest(excelRequire, name)).version !== version) {
    throw new Error(`ExcelJS must resolve ${name} ${version}.`);
  }
  if (process.argv[2]) manifest.dependencies[name] = version;
}
const archiverRequire = createRequire(excelRequire.resolve('archiver'));
const globManifestPath = dependencyManifest(archiverRequire, 'readdir-glob');
const globManifest = archiverRequire(globManifestPath);
const globRequire = createRequire(globManifestPath);
const matcherVersion = '11.0.10';
if (globManifest.version !== '3.0.0' || globRequire('minimatch/package.json').version !== matcherVersion) {
  throw new Error('Review the bundled readdir-glob version and matcher range.');
}

const writerPath = path.join(path.dirname(manifestPath), 'lib/stream/xlsx/workbook-writer.js');
let writer = readFileSync(writerPath, 'utf8');
for (const [before, after] of [
  ["const Archiver = require('archiver');", "const {ZipArchive} = require('archiver');\nconst {PassThrough} = require('node:stream');"],
  ["Archiver('zip', this.zipOptions)", 'new ZipArchive(this.zipOptions)'],
  ['this.zip.append(stream, {name: path});', 'const zipStream = new PassThrough({highWaterMark: 65536});\n    stream.pipe(zipStream);\n    this.zip.append(zipStream, {name: path});']
]) {
  const source = writer.replaceAll('\r\n', '\n');
  if (source.includes(after)) continue;
  if (source.split(before).length !== 2) throw new Error('Unexpected ExcelJS writer source.');
  writer = source.replace(before, after);
}
writeFileSync(writerPath, writer);

if (process.argv[2]) {
  // npm applies overrides from the consumer root only. Record the versions
  // shipped inside the tarball so consumers can validate their installed tree.
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  globManifest.dependencies.minimatch = matcherVersion;
  writeFileSync(globManifestPath, JSON.stringify(globManifest, null, 2) + '\n');
}
console.log('Prepared ExcelJS for Archiver 8.');
