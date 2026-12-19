import { mkdtemp, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
await mkdir(path.join(desktop,'tmp/test-runs'),{recursive:true});
const output = await mkdtemp(path.join(desktop,'tmp/test-runs/content-index-migration-native-'));
await mkdir(path.join(output,'src'));
// Compile the production SQLite implementation directly, without linking the
// unrelated desktop capture/codec runtimes. Full-app Rust checks remain separate.
await writeFile(path.join(output,'Cargo.toml'),`[package]\nname="toolknit-index-migration-tests"\nversion="0.0.0"\nedition="2021"\n[dependencies]\nrusqlite={version="=0.41.1",features=["bundled","fallible_uint"]}\nserde_json="1"\n`);
const source = path.join(desktop,'src-tauri/src/native_runtime/workbench/documents/search.rs').replaceAll('\\','/');
await writeFile(path.join(output,'src/lib.rs'),`pub fn test_temp_dir()->std::path::PathBuf { std::path::PathBuf::from(std::env::var_os("TEMP").expect("TEMP configured by test runner")) }\n#[path=${JSON.stringify(source)}]\nmod production_search;\n`);
// Reuse the application's resolved dependency versions. Clean CI runners may
// fetch those locked crates; local repeat runs can explicitly request offline.
await copyFile(path.join(desktop,'src-tauri/Cargo.lock'),path.join(output,'Cargo.lock'));
const cargoArgs=['test',...(process.env.TOOLKNIT_TEST_CARGO_OFFLINE==='1'?['--offline']:[]),'--manifest-path',path.join(output,'Cargo.toml'),'--target-dir',path.join(desktop,'src-tauri/target')];
if(process.argv.includes('--benchmark'))cargoArgs.push('benchmark_old_index_file_migration_5000','--','--ignored','--nocapture','--test-threads=1');
else cargoArgs.push('--','--nocapture','--test-threads=1');
console.log(`Production content-index SQLite checks: ${output}`);
const result=spawnSync('cargo',cargoArgs,{cwd:desktop,env:{...process.env,TEMP:output,TMP:output},stdio:'inherit'});
if(result.error)throw result.error;
process.exitCode=result.status??1;
