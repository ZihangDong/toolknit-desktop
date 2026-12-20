import { mkdir, mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { checkNative } from './lib/performance-budget.mjs';
await mkdir('tmp/test-runs',{recursive:true});
const output=await mkdtemp(path.resolve('tmp/test-runs/native-memory-budget-'));
const env={...process.env,TEMP:output,TMP:output,TMPDIR:output,TOOLKNIT_BINARY_QA_COMPARE_JSON:'0'};
const run=(script,args,timeout=240000)=>{const result=spawnSync(process.execPath,[script,...args],{env,encoding:'utf8',timeout,windowsHide:true,maxBuffer:16*1024*1024});return result;};
if(!process.argv.includes('--no-build')) {
  const build=run('node_modules/vite/bin/vite.js',['build','--outDir',path.join(output,'dist')]);
  await writeFile(path.join(output,'frontend.log'),(build.stdout||'')+(build.stderr||''));if(build.status!==0)throw new Error(`Native budget frontend build failed: ${output}; ${build.error||build.status}`);
  const config=JSON.parse(await readFile('src-tauri/tauri.test.conf.json','utf8'));
  Object.assign(config,{mainBinaryName:'toolknit-runtime-qa',productName:'ToolKnit Runtime QA',identifier:'com.toolknit.runtimeqa',build:{frontendDist:path.relative(path.resolve('src-tauri'),path.join(output,'dist')).replaceAll('\\','/'),beforeBuildCommand:''}});
  // CDP is supplied per fresh process by the QA harness. Opening the
  // DevTools UI adds renderer processes unrelated to the file-input budget.
  config.app.windows[0].devtools=false;
  const configFile=path.join(output,'tauri.json');await writeFile(configFile,JSON.stringify(config,null,2));
  const native=run('node_modules/@tauri-apps/cli/tauri.js',['build','--debug','--no-bundle','--features','qa-devtools','--config',configFile],1200000);
  await writeFile(path.join(output,'native-build.log'),(native.stdout||'')+(native.stderr||''));if(native.status!==0)throw new Error(`Native budget QA build failed: ${output}; ${native.error||native.status}`);
}
const qa=run('scripts/qa-binary-input-native.mjs',[]);await writeFile(path.join(output,'native.log'),(qa.stdout||'')+(qa.stderr||''));
const reports=(await readdir(output)).filter(name=>name.startsWith('binary-native-'));
if(qa.status!==0||reports.length!==1)throw new Error(`Real native QA failed (${qa.status}); ${output}`);
const report=JSON.parse(await readFile(path.join(output,reports[0],'report.json'),'utf8'));
const budget=JSON.parse(await readFile(new URL('./fixtures/performance-budget.json',import.meta.url),'utf8'));
const failures=checkNative(report,budget);await writeFile(path.join(output,'budget.json'),JSON.stringify({failures,budget,report:path.join(output,reports[0],'report.json')},null,2));
console.log(`Native memory budget ${failures.length?'FAILED':'passed'}: ${output}`);
if(failures.length){console.error(failures.join('\n'));process.exitCode=1;}
