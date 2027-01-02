import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright';
await mkdir('tmp/test-runs',{recursive:true});
const output=path.resolve(process.env.TOOLKNIT_SMOKE_OUTPUT||await mkdtemp(path.resolve('tmp/test-runs/browser-smoke-')));
await mkdir(output,{recursive:true});
const dist=path.join(output,'dist');
const env={...process.env,TEMP:output,TMP:output,TMPDIR:output,TOOLKNIT_TEST_DIST:dist,
  TOOLKNIT_TEST_BROWSER:process.env.TOOLKNIT_TEST_BROWSER||chromium.executablePath()};
const report={productionBuild:dist,routes:[],failures:[]};
function run(label,script,args=[]) {
  const artifact=path.join(output,label);
  const timeout=label==='startup'?360000:240000;
  const child=spawnSync(process.execPath,[script,...args],{env:{...env,TOOLKNIT_TEST_OUTPUT:artifact},encoding:'utf8',timeout,windowsHide:true,maxBuffer:16*1024*1024});
  return {label,artifact,status:child.status,error:child.error?.message,log:(child.stdout||'')+(child.stderr||'')};
}
const stages=[['dependency-lock','scripts/check-dependency-lock.mjs'],['build','node_modules/vite/bin/vite.js','build','--outDir',dist],
  ['dist-budget','scripts/check-performance-budget.mjs'],['startup','scripts/test-startup-browser.mjs'],['home-weaving','scripts/test-home-weaving-browser.mjs'],['enhancements-language','scripts/test-enhancements-browser.mjs'],
  ['pdf-capacity','scripts/test-pdf-capacity-browser.mjs'],
  ['productivity-task-center','scripts/test-productivity-browser.mjs'],['theme','scripts/test-theme-browser.mjs'],['update-dialog','scripts/test-update-dialog-browser.mjs'],
  ['startup-loading','scripts/test-startup-loading-browser.mjs'],['browser-performance','scripts/test-performance-browser.mjs'],['performance-negative','scripts/test-performance-budget.mjs','--browser-negative'],
  ['content-index-migration','scripts/test-content-index-migration-browser.mjs'],['content-index-refresh','scripts/test-content-index-refresh-browser.mjs'],
  ['interface-fonts','scripts/test-interface-fonts-browser.mjs'],['markdown-loading','scripts/test-markdown-loading-browser.mjs'],['markdown-diagrams','scripts/test-markdown-diagrams-browser.mjs']];
for(const [label,script,...args] of stages) {
  const result=run(label,script,args);await writeFile(path.join(output,label+'.log'),result.log);
  report.routes.push({...result,log:undefined});
  console.log(`${result.status===0?'PASS':'FAIL'} ${label} (${result.artifact})`);
  if(result.status!==0){report.failures.push(label);if(label==='build'||label==='dependency-lock')break;}
}
await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));
console.log(`Browser smoke artifacts: ${output}`);
if(report.failures.length)process.exitCode=1;
