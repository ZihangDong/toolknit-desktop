import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { testTempDir } from './lib/test-workspace.mjs';

// Optional argument tests the tree installed by an npm consumer.
const target = path.resolve(process.argv[2] || '.');
const require = createRequire(path.join(target, 'package.json'));
const excelPath = require.resolve('exceljs');
const officeRequire = createRequire(excelPath);
const ExcelJS = officeRequire(excelPath);
const { ZipArchive } = officeRequire('archiver');
const JSZip = officeRequire('jszip');
const archiverRequire = createRequire(officeRequire.resolve('archiver'));
const globRequire = createRequire(archiverRequire.resolve('readdir-glob'));
assert.equal(globRequire('minimatch/package.json').version, '11.0.10');
assert.equal(officeRequire('unzipper/package.json').version, '0.12.5');
const root = await mkdtemp(path.join(testTempDir(), 'toolknit-archive-qa-'));
try {
  await mkdir(path.join(root, 'nested'));
  for (const file of ['a.txt', '.secret.txt', 'nested/中文 b.txt', 'nested/skip.bin']) {
    await writeFile(path.join(root, file), file);
  }
  for (const [options, expected] of [
    [{}, ['a.txt', 'nested/中文 b.txt']],
    [{ ignore: ['nested/**'], dot: true }, ['.secret.txt', 'a.txt']]
  ]) {
    const archive = new ZipArchive();
    const chunks = [];
    const done = new Promise((resolve, reject) => {
      archive.on('data', chunk => chunks.push(chunk));
      archive.on('error', reject); archive.on('end', resolve);
    });
    archive.glob('**/*.txt', { cwd: root, ...options });
    await Promise.all([archive.finalize(), done]);
    const zip = await JSZip.loadAsync(Buffer.concat(chunks));
    assert.deepEqual(Object.values(zip.files).filter(file => !file.dir).map(file => file.name).sort(), expected);
  }
  const book = new ExcelJS.Workbook();
  book.addWorksheet('数据').addRow(['Chinese 中文', 17, { formula: 'B1*2', result: 34 }]);
  const bytes = await book.xlsx.writeBuffer();
  const roundTrip = new ExcelJS.Workbook(); await roundTrip.xlsx.load(bytes);
  assert.equal(roundTrip.getWorksheet('数据').getCell('A1').value, 'Chinese 中文');
  assert.equal(roundTrip.getWorksheet('数据').getCell('C1').value.result, 34);
  const streamPath = path.join(root, 'stream.xlsx');
  const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: streamPath });
  writer.addWorksheet('数据').addRow(['中文', 17, { formula: 'B1*2', result: 34 }]).commit();
  await writer.commit();
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(streamPath);
  const rows = [];
  for await (const sheet of reader) for await (const row of sheet) rows.push(row.values.slice(1));
  assert.deepEqual(rows, [['中文', 17, { formula: 'B1*2', result: 34 }]]);
  console.log('Audited Office archive dependencies: ignored paths, dotfiles, Unicode ZIP and buffered/streaming Excel round-trips passed.');
} finally { await rm(root, { recursive: true, force: true }); }
