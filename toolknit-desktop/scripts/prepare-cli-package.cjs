const { execFileSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const cli = path.join(root, 'cli');
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('Prepare the CLI package through npm.');
const run = args => execFileSync(process.execPath, args, { cwd: cli, stdio: 'inherit', windowsHide: true, timeout: 240000 });
run([path.join(__dirname, 'stage-cli-resources.cjs')]);
// A library's overrides do not apply in a consumer project. Bundle the locked
// ExcelJS dependency tree so the audited versions also reach npm users.
run([npmCli, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund']);
run([path.join(__dirname, 'patch-office-archive.cjs'), cli]);
console.log('Prepared locked ExcelJS dependencies for npm bundling.');
