import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { measureDist, checkDist, checkBrowser, checkNative } from './lib/performance-budget.mjs';
const budget=JSON.parse(await readFile(new URL('./fixtures/performance-budget.json',import.meta.url),'utf8'));
await mkdir('tmp/test-runs',{recursive:true});
const output=process.env.TOOLKNIT_TEST_OUTPUT||await mkdtemp(path.resolve('tmp/test-runs/performance-negative-'));
await mkdir(path.join(output,'.vite'),{recursive:true});
await writeFile(path.join(output,'index.html'),'<script type="module" src="/startup.js"></script>');
await writeFile(path.join(output,'startup.js'),'export const ready=true;');
await writeFile(path.join(output,'lazy.js'),'export const tool=true;');
await writeFile(path.join(output,'.vite/manifest.json'),JSON.stringify({'index.html':{file:'startup.js',isEntry:true,dynamicImports:['tool.js']},'tool.js':{file:'lazy.js',isDynamicEntry:true}}));
assert.deepEqual(checkDist(await measureDist(output),budget),[]);
assert.ok(checkDist({startup:{}},budget).length);
assert.ok(checkDist({startup:{javascriptBytes:NaN}},budget).length);
await appendFile(path.join(output,'lazy.js'),' '.repeat(budget.startup.totalBytes*2));
const lazy=await measureDist(output);assert.deepEqual(checkDist(lazy,budget),[]);assert.ok(lazy.lazy[0].totalBytes>budget.startup.totalBytes);
await appendFile(path.join(output,'startup.js'),' '.repeat(budget.startup.javascriptBytes));
const oversized=checkDist(await measureDist(output),budget);assert.ok(oversized.some(message=>message.includes('startup.javascriptBytes')&&message.includes('index.html')));
assert.ok(checkBrowser(Array(3).fill({startupMs:10,firstToolMs:budget.browser.firstToolMs+1}),budget).failures.some(message=>message.includes('firstToolMs')));
assert.deepEqual(checkBrowser(Array(3).fill({startupMs:10,firstToolMs:10,startupFontBytes:190000}),budget).failures,[]);
assert.ok(checkBrowser(Array(3).fill({startupMs:10,firstToolMs:10,startupFontBytes:budget.browser.startupFontBytes+1}),budget).failures.some(message=>message.includes('startupFontBytes')));
assert.ok(checkBrowser(Array(3).fill({startupMs:10,firstToolMs:10}),budget).failures.some(message=>message.includes('startupFontBytes')));
assert.ok(checkBrowser([{startupMs:10,firstToolMs:10,startupFontBytes:budget.browser.startupFontBytes+1},...Array(2).fill({startupMs:10,firstToolMs:10,startupFontBytes:1})],budget).failures.some(message=>message.includes('startupFontBytes')), 'one oversized font sample cannot hide behind a median');
// Synthetic data below tests the validator only; acceptance uses the native QA runner.
const hash='a'.repeat(64);
const isolationRoot=path.resolve(output,'app-data');
const dataIsolation={root:isolationRoot,temporary:path.resolve(output),paths:Object.fromEntries(['config','data','localData','cache','log'].map(key=>[key,isolationRoot])),coreConfigFile:path.join(isolationRoot,'output-location.json'),coreConfigVerified:true,webviewProfileDirectory:path.join(isolationRoot,'EBWebView'),webviewProfileVerified:true,logFiles:['test.log'],passed:true};
const native={kind:'real Tauri WebView2 IPC validator fixture',fixtureHashes:{fixture:hash},cases:budget.native.map(band=>({dataIsolation,fixture:'fixture',bytes:band.minimumInputBytes,byteLength:band.minimumInputBytes,transport:'binary',responseKind:'ArrayBuffer',hash,readAndConvertMs:10,boundaryChecks:{oversize:true,directory:true,invalidLimit:true,corruptBytePreservation:true},memory:{nativeProcessId:1,webviewProcessIds:[2],samples:[{elapsedMs:1,nativeWorkingSetBytes:1,webviewWorkingSetBytes:1,webviewPrivateBytes:1}],...Object.fromEntries(Object.keys(band).filter(key=>key.startsWith('peakSampled')).map(key=>[key,band[key]-1]))}})),errors:[]};
assert.deepEqual(checkNative(native,budget),[]);
for(const unc of [false,true]) {
  const extended=structuredClone(native), temporary=unc?'\\\\server\\share\\temporary':'D:\\temporary', root=temporary+'\\app-data';
  const prefix=value=>unc?'\\\\?\\UNC\\'+value.slice(2):'\\\\?\\'+value;
  for(const row of extended.cases)row.dataIsolation={...row.dataIsolation,temporary,root,paths:Object.fromEntries(['config','data','localData','cache','log'].map(key=>[key,prefix(root+'\\'+key)])),coreConfigFile:prefix(root+'\\output-location.json'),webviewProfileDirectory:prefix(root+'\\EBWebView')};
  assert.deepEqual(checkNative(extended,budget),[],'extended Windows drive/UNC paths remain inside the same directory');
  extended.cases[0].dataIsolation.paths.log=prefix(temporary+'\\outside');
  assert.ok(checkNative(extended,budget).length,'extended prefixes cannot conceal a directory outside the isolated root');
}
for(const mutate of [row=>delete row.dataIsolation,row=>row.dataIsolation.paths.log=path.resolve(output,'outside'),row=>delete row.readAndConvertMs,row=>row.readAndConvertMs=NaN,row=>row.error='timeout',row=>row.boundaryChecks.oversize=false,row=>row.hash='wrong',row=>row.memory.nativeProcessId=0,row=>row.memory.samples[0].nativeWorkingSetBytes=9e12,row=>row.memory.samples[0].webviewWorkingSetBytes=NaN,row=>row.memory.peakSampledWebviewPrivateBytes=budget.native[1].peakSampledWebviewPrivateBytes+1]) {
  const invalid=structuredClone(native);mutate(invalid.cases[1]);assert.ok(checkNative(invalid,budget).length,'malformed/over-budget native evidence must fail');
}
assert.ok(checkNative({kind:'mock IPC',cases:[]},budget).length);
if(process.argv.includes('--browser-negative')) {
  const child=spawnSync(process.execPath,['scripts/test-performance-browser.mjs'],{env:{...process.env,TOOLKNIT_TEST_OUTPUT:path.join(output,'slow-real-tool'),TOOLKNIT_PERF_DELAY_TOOL_MS:String(budget.browser.firstToolMs+1000)},encoding:'utf8',timeout:90000,windowsHide:true});
  await writeFile(path.join(output,'slow-real-tool.log'),child.stdout+child.stderr);
  const report=JSON.parse(await readFile(path.join(output,'slow-real-tool/report.json'),'utf8'));
  assert.equal(child.status,1,'delayed real production tool must exit nonzero');
  assert.deepEqual(report.errors,[],'the negative control must not hide application errors');
  assert.equal(report.samples.length,3,'the delayed interaction must finish all real samples');
  assert.equal(report.failures.length,1,'only the intended interaction budget should fail');
  assert.ok(report.failures.some(message=>message.includes('firstToolMs median')),'must fail the interaction budget, not an unrelated timeout');
  const extra=spawnSync(process.execPath,['scripts/test-performance-browser.mjs'],{env:{...process.env,TOOLKNIT_TEST_OUTPUT:path.join(output,'extra-real-font'),TOOLKNIT_PERF_EXTRA_FONT:'1',TOOLKNIT_PERF_DELAY_TOOL_MS:'0'},encoding:'utf8',timeout:90000,windowsHide:true});
  await writeFile(path.join(output,'extra-real-font.log'),extra.stdout+extra.stderr);
  const fonts=JSON.parse(await readFile(path.join(output,'extra-real-font/report.json'),'utf8'));
  assert.equal(extra.status,1,'production homepage with an extra valid font must exit nonzero');
  assert.deepEqual(fonts.errors,[]);
  assert.equal(fonts.samples.length,3);
  assert.equal(fonts.failures.length,1);
  assert.ok(fonts.failures[0].includes('startupFontBytes'));
  for(const sample of fonts.samples) {
    const probe=sample.startupFonts.find(font=>font.url.endsWith('/assets/performance-budget-extra.woff2'));
    assert.ok(probe && probe.bytes===93516 && probe.status===200,'count a valid font outside assets/fonts');
    assert.ok(probe.startTime<sample.startupMs,'extra font starts before readiness');
    assert.ok(sample.resources.some(row=>row.name.endsWith('/performance-budget-extra.woff2')&&row.startTime+row.duration>sample.startupMs),'extra font finishes after readiness');
    assert.equal(sample.startupFontBytes,280484,'font URLs are deduplicated and all completed bodies are counted');
  }

}
await writeFile(path.join(output,'report.json'),JSON.stringify({passed:true,startupInflationRejected:true,lazyInflationExcluded:true,memoryRegressionRejected:true,slowRealToolRejected:process.argv.includes('--browser-negative')},null,2));
console.log(`Performance budget negative controls passed: ${output}`);
