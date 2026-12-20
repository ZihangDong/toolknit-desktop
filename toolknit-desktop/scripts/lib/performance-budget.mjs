import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

// Vite's static imports are the startup closure. dynamicImports and asset URLs
// are reported separately: neither implies a startup network request.
export async function measureDist(dist) {
  const manifest = JSON.parse(await readFile(path.join(dist, '.vite/manifest.json'), 'utf8'));
  const closure = entry => {
    const seen = new Map();
    function visit(key, chain) {
      if (seen.has(key)) return;
      if (!manifest[key]) throw new Error(`Missing manifest dependency: ${key}`);
      seen.set(key, chain.concat(key));
      for (const imported of manifest[key].imports || []) visit(imported, chain.concat(key));
    }
    visit(entry, []);
    return seen;
  };
  const describe = async (entry, excluded = new Set()) => {
    const resources = new Map();
    for (const [key, importChain] of closure(entry)) {
      const chunk = manifest[key];
      for (const file of [chunk.file, ...(chunk.css || [])]) {
        if (!excluded.has(file)) resources.set(file, { file, source: chunk.src || key, importChain });
      }
    }
    const rows = await Promise.all([...resources.values()].map(async row => ({ ...row, bytes: (await stat(path.join(dist, row.file))).size })));
    return { entry, javascriptBytes: rows.filter(row => row.file.endsWith('.js')).reduce((sum,row)=>sum+row.bytes,0),
      cssBytes: rows.filter(row=>row.file.endsWith('.css')).reduce((sum,row)=>sum+row.bytes,0),
      totalBytes: rows.reduce((sum,row)=>sum+row.bytes,0), resources: rows.sort((a,b)=>b.bytes-a.bytes) };
  };
  const startup = await describe('index.html');
  const startupFiles = new Set(startup.resources.map(row=>row.file));
  const htmlBytes = (await stat(path.join(dist, 'index.html'))).size;
  startup.htmlBytes = htmlBytes; startup.totalBytes += htmlBytes;
  return { scope: 'Static JS/CSS import closure plus HTML. Dynamic imports, runtime-fetched fonts/images/templates and worker bodies are excluded from this byte gate; browser report lists actual resource requests before readiness separately.', startup,
    auxiliary: await Promise.all(Object.keys(manifest).filter(key=>manifest[key].isEntry && key!=='index.html').map(key=>describe(key))),
    lazy: await Promise.all(Object.keys(manifest).filter(key=>manifest[key].isDynamicEntry).map(key=>describe(key,startupFiles))) };
}

export function checkDist(measured, budget) {
  return ['javascriptBytes','cssBytes','htmlBytes','totalBytes'].flatMap(metric => {
    const value=measured.startup?.[metric],limit=budget.startup?.[metric];
    if(!Number.isFinite(value)||value<0||!Number.isFinite(limit)||limit<=0)return [`Invalid startup.${metric} measurement or limit`];
    return value>limit?[`startup.${metric}: ${value} > ${limit}; largest static dependencies: ${(measured.startup.resources||[]).slice(0,5).map(row=>`${row.source}=${row.bytes} via ${row.importChain.join(' -> ')}`).join('; ')}`]:[];
  });
}
export const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
export function checkBrowser(samples, budget) {
  const result = {};
  const failures = [];
  if(samples.length<3)failures.push('Browser budget requires at least 3 cold-context samples');
  for (const metric of ['startupMs','firstToolMs','startupFontBytes']) {
    const values = samples.map(row=>row[metric]);
    result[metric] = median(values);
    if (!Number.isFinite(budget.browser[metric])||budget.browser[metric]<=0||!values.length || values.some(value=>!Number.isFinite(value) || value<0)) failures.push(`Missing valid ${metric} measurement or limit`);
    else if(metric.endsWith('Bytes') && values.some(value=>value>budget.browser[metric])) failures.push(`${metric} sample maximum ${Math.max(...values)} B > ${budget.browser[metric]} B`);
    else if(result[metric]>budget.browser[metric]) failures.push(`${metric} median ${result[metric].toFixed(1)}${metric.endsWith('Bytes')?' B':'ms'} > ${budget.browser[metric]}`);
  }
  return { medians: result, failures };
}

export function checkNative(report, budget) {
  const failures=[];
  const within=(parent,child)=>{
    if(typeof parent!=='string'||typeof child!=='string')return false;
    // Rust canonicalize() returns extended Windows paths; these refer to the
    // same location as ordinary drive/UNC paths returned by builtin path IPC.
    const ordinary=value=>value.startsWith('\\\\?\\')
      ? (value.slice(4,8).toLowerCase()==='unc\\'?'\\\\'+value.slice(8):value.slice(4)) : value;
    parent=ordinary(parent);child=ordinary(child);
    const paths=path.win32.isAbsolute(parent)?path.win32:path;
    if(!paths.isAbsolute(parent)||!paths.isAbsolute(child))return false;
    const relative=paths.relative(parent,child);
    return relative!=='..'&&!relative.startsWith('..'+paths.sep)&&!paths.isAbsolute(relative);
  };
  if(!report.kind?.startsWith('real Tauri WebView2 IPC')) failures.push('Native budget requires a real Tauri WebView2 IPC report');
  if(report.errors?.length) failures.push(...report.errors.map(String));
  for(const band of budget.native) {
    for(const metric of ['minimumInputBytes','maximumInputBytes','readAndConvertMs','peakSampledNativeWorkingSetBytes','peakSampledWebviewWorkingSetBytes','peakSampledWebviewPrivateBytes'])if(!Number.isFinite(band[metric])||band[metric]<=0)failures.push(`${band.name}: invalid native budget ${metric}`);
    const row=report.cases?.find(row=>row.transport==='binary'&&row.bytes>=band.minimumInputBytes&&row.bytes<=band.maximumInputBytes);
    if(!row){failures.push(`Missing real binary case ${band.name}`);continue;}
    for(const metric of ['peakSampledNativeWorkingSetBytes','peakSampledWebviewWorkingSetBytes','peakSampledWebviewPrivateBytes']) {
      const value=row.memory?.[metric];
      if(!Number.isFinite(value)||value<=0||value>band[metric]) failures.push(`${band.name}.${metric}: ${value} > ${band[metric]} (or unavailable)`);
      const sampleMetric={peakSampledNativeWorkingSetBytes:'nativeWorkingSetBytes',peakSampledWebviewWorkingSetBytes:'webviewWorkingSetBytes',peakSampledWebviewPrivateBytes:'webviewPrivateBytes'}[metric];
      const max=Math.max(...(row.memory?.samples||[]).map(sample=>sample[sampleMetric]));
      if(max>value||max>band[metric])failures.push(`${band.name}.${sampleMetric}: sampled maximum ${max} exceeds reported peak ${value} or budget ${band[metric]}`);
    }
    if(!Number.isInteger(row.memory?.nativeProcessId)||row.memory.nativeProcessId<=0||!row.memory.webviewProcessIds?.length||row.memory.webviewProcessIds.some(pid=>!Number.isInteger(pid)||pid<=0))failures.push(`${band.name}: process IDs missing or invalid`);
    if(!row.memory?.samples?.length||row.memory.samples.some(sample=>!Number.isFinite(sample.elapsedMs)||sample.elapsedMs<0||['nativeWorkingSetBytes','webviewWorkingSetBytes','webviewPrivateBytes'].some(metric=>!Number.isFinite(sample[metric])||sample[metric]<=0)))failures.push(`${band.name}: missing or invalid process memory samples`);
    if(!Number.isFinite(row.readAndConvertMs)||row.readAndConvertMs<0||row.readAndConvertMs>band.readAndConvertMs)failures.push(`${band.name}.readAndConvertMs: ${row.readAndConvertMs} > ${band.readAndConvertMs} (or invalid)`);
    if(row.error||row.timeout)failures.push(`${band.name}: native case failed: ${row.error||row.timeout}`);
    const isolation=row.dataIsolation;
    if(!isolation||isolation.passed!==true||isolation.coreConfigVerified!==true||isolation.webviewProfileVerified!==true
      ||!within(isolation.temporary,isolation.root)||!within(isolation.root,isolation.coreConfigFile)||!within(isolation.root,isolation.webviewProfileDirectory)
      ||['config','data','localData','cache','log'].some(key=>!within(isolation.root,isolation.paths?.[key]))
      ||!isolation.logFiles?.some(file=>typeof file==='string'&&file.endsWith('.log')))failures.push(`${band.name}: verified temporary data/config/log/WebView isolation evidence missing or invalid`);
    if(['oversize','directory','invalidLimit','corruptBytePreservation'].some(key=>row.boundaryChecks?.[key]!==true))failures.push(`${band.name}: boundary checks missing or failed`);
    if(row.byteLength!==row.bytes||row.responseKind!=='ArrayBuffer'||!/^[a-f0-9]{64}$/.test(row.hash)||report.fixtureHashes?.[row.fixture]!==row.hash)failures.push(`${band.name}: byte identity evidence missing or mismatched`);
  }
  return failures;
}
