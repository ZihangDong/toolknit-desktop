import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, readFile, access, readdir } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';

assert(process.env.TEMP && process.env.TMP && path.resolve(process.env.TEMP) === path.resolve(process.env.TMP), 'Launch native QA with identical project TEMP/TMP');
const temp = path.resolve(process.env.TEMP), allowed = path.resolve('tmp/test-runs');
assert(!path.relative(allowed,temp).startsWith('..') && !path.isAbsolute(path.relative(allowed,temp)), 'TEMP/TMP must be within project tmp/test-runs');
const root = await mkdtemp(path.join(temp, 'binary-native-'));
const exe = path.resolve(process.env.TOOLKNIT_BINARY_QA_EXE || 'src-tauri/target/debug/toolknit-runtime-qa.exe');
await access(exe);
const modules = process.env.TOOLKNIT_TEST_MODULES;
const { chromium } = createRequire(modules ? path.join(modules,'package.json') : import.meta.url)('playwright');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const comparablePath = value => path.resolve(value.replace(/^\\\\\?\\/, '')).toLowerCase();
let nextDebugPort = 42719;
const compareJson = process.env.TOOLKNIT_BINARY_QA_COMPARE_JSON === '1';
const report = { executable: exe, kind:'real Tauri WebView2 IPC; one fresh app process per size/transport', compareJson,
  cases: [], fixtureHashes: {}, baselineFailures: [], errors: [] };
const fixtures = [];
for (const limit of [24 * 1024 * 1024, 150 * 1024 * 1024]) {
  const doc = await PDFDocument.create(); doc.addPage([200,200]).drawText('ToolKnit binary input acceptance');
  // A valid, uncompressed inert catalog stream makes byte size reproducible
  // without changing rendering or using invented PDF-sized arrays in the UI.
  const padding = new Uint8Array(limit - 8192).fill(32);
  doc.catalog.set(PDFName.of('ToolKnitAcceptancePayload'), doc.context.register(doc.context.stream(padding)));
  const bytes = await doc.save({ useObjectStreams: false });
  const file = path.join(root, `${limit / 1024 / 1024}MiB-valid.pdf`);
  await writeFile(file,bytes); assert(bytes.length <= limit); assert.equal((await PDFDocument.load(bytes)).getPageCount(),1);
  const hash = createHash('sha256').update(bytes).digest('hex');
  fixtures.push({ file, bytes:bytes.length, limit, hash }); report.fixtureHashes[file] = hash;
}
await writeFile(path.join(root,'corrupt.pdf'),Uint8Array.from([0,255,17,128,10]));
for (const fixture of fixtures) for (const transport of compareJson ? ['binary','json'] : ['binary']) {
  const prefix = path.join(root, `${fixture.limit / 1024 / 1024}MiB-${transport}`);
  const appData = `${prefix}-app-data`;
  await mkdir(appData, {recursive:true});
  const debugPort = nextDebugPort++, endpoint = `http://127.0.0.1:${debugPort}`;
  const item = { fixture:fixture.file, bytes:fixture.bytes, transport, debugPort };
  let app, browser, sampler, samplerDone;
  try {
    app = spawn(exe, [], { cwd:path.dirname(exe), windowsHide:true, stdio:'ignore', env:{...process.env,
      TOOLKNIT_QA_APP_DATA_DIR:appData, TOOLKNIT_QA_DEBUG_PORT:String(debugPort),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${debugPort} --remote-debugging-address=127.0.0.1 --enable-precise-memory-info` } });
    app.on('error', error => (transport === 'json' ? report.baselineFailures : report.errors).push(String(error)));
    for (let tries=0; tries<100; tries++) {
      assert.equal(app.exitCode,null,'QA application remains running');
      try { browser = await chromium.connectOverCDP(endpoint,{timeout:1000}); break; } catch { await sleep(200); }
    }
    assert(browser,'QA WebView CDP is reachable');
    let page;
    for(let tries=0;tries<100;tries++) {
      page = browser.contexts().flatMap(context => context.pages()).find(candidate => /tauri\.localhost/.test(candidate.url()));
      if(page) break; await sleep(100);
    }
    assert(page,'Native main WebView found');
    page.on('pageerror', error => (transport === 'json' ? report.baselineFailures : report.errors).push(error.message));
    await page.waitForFunction(() => !document.querySelector('#appStartupMask') && window.__TAURI_INTERNALS__, {timeout:30000});
    const nativePaths = await page.evaluate(async outputDir => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const paths = Object.fromEntries(await Promise.all(Object.entries({config:13,data:14,localData:15,cache:16,log:17})
        .map(async ([name,directory]) => [name,await invoke('plugin:path|resolve_directory',{directory})])));
      // This command writes through the separate core/security directory helper.
      await invoke('set_output_root',{outputDir});
      return {paths,outputRoot:await invoke('get_output_root')};
    },root);
    for(const [name,value] of Object.entries(nativePaths.paths)) {
      const expected = path.join(appData,name==='cache'?'caches':name==='log'?'logs':'');
      assert.equal(comparablePath(value),comparablePath(expected),`Native ${name} directory is isolated`);
    }
    assert.equal(comparablePath(nativePaths.outputRoot),comparablePath(root));
    const coreConfigFile = path.join(appData,'output-location.json');
    assert.equal(comparablePath(JSON.parse(await readFile(coreConfigFile,'utf8')).output_root),comparablePath(root));
    const logFiles = await readdir(nativePaths.paths.log);
    assert(logFiles.some(file=>file.endsWith('.log')),'Native logs are written inside the isolated directory');
    const webviewProfileDirectory = path.join(appData,'EBWebView');
    assert((await readdir(webviewProfileDirectory)).length>0,'WebView profile is written inside the isolated directory');
    item.dataIsolation = {root:appData,temporary:temp,paths:nativePaths.paths,coreConfigFile,coreConfigVerified:true,
      webviewProfileDirectory,webviewProfileVerified:true,logFiles,passed:true};
    assert.equal(await page.evaluate(file => window.__TAURI_INTERNALS__.invoke('get_file_size',{path:file}),fixture.file),fixture.bytes);
    sampler = spawn('powershell.exe', ['-NoProfile','-File',path.resolve('scripts/lib/sample-native-memory.ps1'),
      '-RootProcessId',String(app.pid),'-OutputPath',`${prefix}-memory.json`,'-ReadyPath',`${prefix}-ready.json`,'-StopPath',`${prefix}-stop`],
      {windowsHide:true,stdio:['ignore','pipe','pipe']});
    let samplerError=''; sampler.stderr.on('data',data=>{samplerError+=data;});
    samplerDone = new Promise(resolve => sampler.once('exit', code => resolve({code,error:samplerError})));
    for(let tries=0;tries<100;tries++){try{await access(`${prefix}-ready.json`);break;}catch{await sleep(100);}}
    await access(`${prefix}-ready.json`);
    const timeout = setTimeout(()=>{item.timeout=true;app.kill();},180000);
    try {
      Object.assign(item, await page.evaluate(async ({fixture,transport}) => {
        const before = performance.memory?.usedJSHeapSize ?? null, start=performance.now();
        const command = transport === 'binary' ? 'read_file_binary_limited' : 'read_file_bytes_limited';
        const response = await window.__TAURI_INTERNALS__.invoke(command,{path:fixture.file,maxBytes:fixture.limit});
        const bytes = transport === 'binary' ? new Uint8Array(response) : Uint8Array.from(response);
        const readAndConvertMs=performance.now()-start;
        const heapAfterRead=performance.memory?.usedJSHeapSize ?? null;
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
        return {readAndConvertMs,byteLength:bytes.length,responseKind:response instanceof ArrayBuffer?'ArrayBuffer':Array.isArray(response)?'Array':typeof response,hash,heapBeforeBytes:before,heapAfterReadBytes:heapAfterRead};
      },{fixture,transport}));
    } finally {clearTimeout(timeout);}
    assert.equal(item.byteLength,fixture.bytes);assert.equal(item.hash,fixture.hash);
    if(transport==='binary') {
      assert.equal(item.responseKind,'ArrayBuffer');
      item.boundaryChecks = await page.evaluate(async ({fixture,corrupt}) => {
        const invoke=window.__TAURI_INTERNALS__.invoke;
        const rejects = async args => {try{await invoke('read_file_binary_limited',args);return false;}catch{return true;}};
        const bytes = new Uint8Array(await invoke('read_file_binary_limited',{path:corrupt,maxBytes:24*1024*1024}));
        return {oversize:await rejects({path:fixture.file,maxBytes:fixture.bytes-1}),directory:await rejects({path:fixture.file.replace(/[\\/][^\\/]+$/,''),maxBytes:fixture.limit}),invalidLimit:await rejects({path:fixture.file,maxBytes:0}),corruptBytePreservation:Array.from(bytes).join(',')==='0,255,17,128,10'};
      },{fixture,corrupt:path.join(root,'corrupt.pdf')});
      assert(Object.values(item.boundaryChecks).every(Boolean));
    }
  } catch(error) {item.error=String(error);(transport === 'json' ? report.baselineFailures : report.errors).push(`${transport} ${fixture.bytes}: ${error}`);}
  finally {
    await writeFile(`${prefix}-stop`,'stop');
    if(samplerDone){const outcome=await samplerDone;assert.equal(outcome.code,0,outcome.error);item.memory=JSON.parse((await readFile(`${prefix}-memory.json`,'utf8')).replace(/^\uFEFF/,''));}
    await browser?.close().catch(()=>{});
    if(app?.exitCode===null&&app?.signalCode===null){const stopped=new Promise(resolve=>app.once('exit',resolve));app.kill();await stopped;}
    report.cases.push(item);await writeFile(path.join(root,'report.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({transport,bytes:fixture.bytes,readAndConvertMs:item.readAndConvertMs,error:item.error,nativePeak:item.memory?.peakSampledNativeWorkingSetBytes,webviewPeak:item.memory?.peakSampledWebviewWorkingSetBytes}));
    await sleep(500);
  }
}
console.log(`Native binary input report: ${path.join(root,'report.json')}`);
assert.equal(report.errors.length,0,JSON.stringify(report.errors));
