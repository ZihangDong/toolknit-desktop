import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { createSafeStorage, getLocalStorage } from '../src/platform/safe-storage.js';
import { createTaskCenter } from '../src/app/task-center.js';
import { createTrackedInvoke } from '../src/platform/tracked-invoke.js';
import { createBatchHistory, prepareBatchHistory, batchRecoveryArgs, sanitizeBatchHistory } from '../src/app/batch-conversion-history.js';
import { launcherFiles, launcherPath, handoffLauncherFiles } from '../src/features/workbench/launcher-files.js';
import { runPdfWorkflow, WORKFLOW_PRESETS } from '../src/features/productivity/workflow-core.js';
import { cryptoCopy, cryptoMessage } from '../src/features/crypto/copy.js';

const blocked = () => { throw new DOMException('Storage blocked', 'SecurityError'); };
const memory = createSafeStorage(blocked);
assert.equal(memory.getItem('lang'), null);
assert.equal(memory.setItem('lang','en'), false);
assert.equal(memory.getItem('lang'), 'en');
memory.removeItem('lang'); assert.equal(memory.getItem('lang'), null);
const descriptor = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
Object.defineProperty(globalThis,'localStorage',{ configurable:true,get:blocked });
assert.equal(getLocalStorage(), undefined);
if (descriptor) Object.defineProperty(globalThis,'localStorage',descriptor); else delete globalThis.localStorage;

let clock=0,sequence=0,writes=0,bytes=0,notifications=0;
const timers=new Map(),saved=new Map();
const storage={ getItem:key=>saved.get(key),setItem:(key,value)=>{ writes++;bytes+=Buffer.byteLength(value);saved.set(key,value); } };
const schedule=(callback,ms)=>{const id=++sequence;timers.set(id,{callback,at:clock+ms});return id;};
function advance(ms) {
  const end=clock+ms;
  while(true){const due=[...timers].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!due)break;clock=due[1].at;timers.delete(due[0]);due[1].callback();}
  clock=end;
}
const center=createTaskCenter({storage,schedule,unschedule:id=>timers.delete(id)});
for(let i=0;i<100;i++)center.begin({label:`Completed task ${i}`,tool:'image-convert'}).finish({outputs:[`D:/exports/${i}.png`]});
const task=center.begin({label:'Active conversion'});center.subscribe(()=>notifications++);
writes=0;bytes=0;notifications=0;
for(let i=0;i<1000;i++)task.progress(i%100,`Processing ${i}`);
assert.equal(writes,0);assert.equal(notifications,0);
assert.equal(center.list()[0].message,'Processing 999','in-memory state is immediately current');
center.flush();assert.equal(writes,1);assert.equal(notifications,1);
assert.equal(JSON.parse(saved.get('toolknit.tasks.v1'))[0].message,'Processing 999');
const burst={updates:1000,writes,notifications,serializedBytes:bytes};
writes=0;notifications=0;
for(let i=0;i<1000;i++){task.progress(i%100,String(i));advance(10);}
task.finish();
assert(writes<=35,`bounded saves during continuous progress: ${writes}`);
assert(notifications<=127);assert.equal(timers.size,0,'terminal updates cancel stale timers');
advance(1000);assert.equal(center.list()[0].state,'succeeded');center.dispose();

const args={inputPaths:['C:/input/a.png','C:/input/b.png','C:/input/c.png'],outputDir:'C:/output',targetFormat:'PNG'};
const recipe=await prepareBatchHistory(createBatchHistory('convert_image_batch',args),async(_,value)=>value.inputPaths.map(inputPath=>({inputPath,stamp:'12:34:56'})));
assert.equal(recipe.files.length,3);
assert.equal(sanitizeBatchHistory({...recipe,files:[recipe.files[0],recipe.files[0]]}),null);
assert.equal(sanitizeBatchHistory({...recipe,command:'read_file_bytes'}),null);
assert.equal(sanitizeBatchHistory({...recipe,outputDir:'relative'}),null);
assert.equal(sanitizeBatchHistory({...recipe,files:[{...recipe.files[0],stamp:'secret-token'}]}),null);
assert.equal('password' in sanitizeBatchHistory({...recipe,password:'secret'}),false);

let listener,stopped=0,conversions=0,changed=false;
const batchStorage=new Map(),batchStore={getItem:key=>batchStorage.get(key),setItem:(key,value)=>batchStorage.set(key,value)};
const batchCenter=createTaskCenter({storage:batchStore});
const invoke=async(command,value)=>{
  if(command==='inspect_conversion_sources')return value.inputPaths.map(inputPath=>({inputPath,stamp:changed?'99:34:56':'12:34:56'}));
  if(command==='prepare_conversion'||command==='release_conversion')return true;
  conversions++;
  assert(!('toolknitRecovery' in value),'internal history is never passed to native commands');
  listener({payload:{task_id:'another-task',current:2,total:3,file_name:'b.png',status:'done',progress:1}});
  if(conversions===1){
    listener({payload:{task_id:value.taskId,current:1,total:3,file_name:'a.png',status:'done',progress:1}});
    listener({payload:{task_id:value.taskId,current:2,total:3,file_name:'other.png',status:'done',progress:1}});
    return {success_count:1,fail_count:0,output_dir:value.outputDir}; // native cancellation may omit a flag
  }
  assert.deepEqual(value.inputPaths,args.inputPaths.slice(1),'restart skips completed files');
  return {success_count:2,fail_count:0,output_dir:value.outputDir};
};
const listen=async(name,fn)=>{assert.equal(name,'convert-task-progress');listener=fn;return()=>stopped++;};
const tracked=createTrackedInvoke({invoke,listen,center:batchCenter});
await tracked('convert_image_batch',args);
const interrupted=batchCenter.list()[0];
assert.equal(interrupted.state,'cancelled');assert.equal(interrupted.canRecover,true);
assert.deepEqual(interrupted.recovery.files.map(file=>file.status),['success','pending','pending']);
assert.deepEqual(batchRecoveryArgs(interrupted.recovery).inputPaths,args.inputPaths.slice(1));
const restart=createTaskCenter({storage:batchStore});createTrackedInvoke({invoke,listen,center:restart});
changed=true;await assert.rejects(restart.recover(interrupted.id),/Source changed/);assert.equal(conversions,1);
changed=false;await restart.recover(interrupted.id);assert.equal(conversions,2);
assert.equal(restart.list()[0].state,'succeeded');assert.equal(restart.list()[0].canRecover,false);assert.equal(stopped,2);
await assert.rejects(prepareBatchHistory(recipe,async()=>[],{restoring:true}),/Source unavailable/);
batchCenter.dispose();restart.dispose();

assert.equal(launcherPath('photo.png'),null);assert.equal(launcherPath('https://example.org/a.png'),null);
assert.equal(launcherPath('"C:\\photos\\a.png"'),'C:\\photos\\a.png');
assert.deepEqual(launcherFiles(['C:/a.png','relative'],{native:true}),[]);
const selected=launcherFiles(['C:/a.png'],{native:true});let received;
assert.equal(await handoffLauncherFiles({raw:{openFiles:value=>{received=value;}}},selected),true);
assert.equal(received[0].path,'C:/a.png');assert.equal(await handoffLauncherFiles({},selected),false);

const source=await PDFDocument.create();source.addPage([200,300]);source.addPage([400,500]);source.addPage([600,700]);
let output;
await runPdfWorkflow({files:[{name:'source.pdf',size:100}],options:WORKFLOW_PRESETS.find(p=>p.id==='reverse-pdf'),
  pdf:{PDFDocument,copyPages:(target,doc,indexes)=>target.copyPages(doc,indexes)},readFile:()=>source.save(),
  addNumbers:async(bytes,count,options)=>{assert.equal(count,3);assert.equal(options.start,1);return bytes;},write:bytes=>{output=bytes;return 'out.pdf';}});
assert.deepEqual((await PDFDocument.load(output)).getPages().map(page=>page.getWidth()),[600,400,200]);
assert.equal(cryptoCopy('请选择文件。','zh'),'请选择文件。');
assert.equal(cryptoCopy('文件密码','en'),'File password');
assert.equal(cryptoMessage('C:/文件/密钥.txt','en'),'C:/文件/密钥.txt','unknown errors and filenames are never translated');
assert.equal(cryptoCopy('当前 RSA 配置仅用于兼容验证','en'),'This RSA configuration is for compatibility only');

const release=await readFile(new URL('./run-release-tests.mjs',import.meta.url),'utf8');
for(const group of ['productivity','workbench','meeting','ocr-editor','disk-space','pdf-to-ppt','frontend-diagnostics','feature-diagnostics','desktop-diagnostics'])assert(release.includes(`'test:${group}'`),`${group} stays in release regression`);
console.log(JSON.stringify({passed:'storage faults, bounded task updates, correlated batch recovery, source changes, launcher handoff, reversed PDF, release coverage',burst}));
