import assert from 'node:assert/strict';
import { copyFile,mkdir,mkdtemp,readFile,writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build,preview } from 'vite';
import { formatDiskBytes } from '../src/features/disk-space/core.js';
const require=createRequire(process.env.TOOLKNIT_TEST_MODULES?path.join(process.env.TOOLKNIT_TEST_MODULES,'package.json'):import.meta.url),{chromium}=require('playwright');
const testRuns=path.resolve('tmp/test-runs');await mkdir(testRuns,{recursive:true});
const root=await mkdtemp(path.join(testRuns,'disk-space-browser-'));
const output=path.join(root,'dist');
const fixture='scripts/fixtures/disk-space.html';
const nativeReport='tmp/disk-space-native/native-report.json';
await build({
 configFile:false,logLevel:'error',
 build:{outDir:output,rollupOptions:{input:fixture}},
});
if(process.env.TOOLKNIT_DISK_REAL)await copyFile(nativeReport,path.join(output,'scripts/fixtures/native-report.json'));
const server=await preview({configFile:false,logLevel:'error',build:{outDir:output},preview:{host:'127.0.0.1',port:0,open:false}});
if(process.env.TOOLKNIT_DISK_SERVE_ONLY){console.log(server.resolvedUrls.local[0]+'scripts/fixtures/disk-space.html?sample');await new Promise(()=>{});}
const browser=await chromium.launch({headless:true,channel:'msedge'}),page=await browser.newPage({viewport:{width:1440,height:900}}),report={checks:[],errors:[]};page.setDefaultTimeout(15000);page.on('pageerror',error=>report.errors.push(error.message));
const check=(value,message)=>{assert.ok(value,message);report.checks.push(message);},q=id=>page.locator('#diskSpace'+id),idle=()=>page.waitForFunction(()=>window.diskSpaceTest&&!window.diskSpaceTest.controller.busy),notice=()=>q('Status').textContent();
async function start(params=''){await page.goto(server.resolvedUrls.local[0]+'scripts/fixtures/disk-space.html?'+params);await page.waitForFunction(()=>window.diskSpaceTest);await idle();}
async function scan(){await q('Choose').click();await idle();}
async function selectName(name){await q('Rows').locator('button').filter({has:page.locator('span').filter({hasText:name})}).first().click();}
async function enterName(name){await selectName(name);await q('Enter').click();await idle();}
try{
 const warning=q('RemovalWarning');
 await start();check(await q('Results').isHidden(),'Initial screen has no fabricated disk data');
 check(await warning.isHidden(),'Idle screen hides the safe-eject warning');
 await page.evaluate(()=>window.diskSpaceTest.mode='hold');
 await q('Choose').click();
 await page.waitForFunction(()=>!!window.diskSpaceTest.resolveRun);
 check(await warning.isVisible(),'Active scan shows the safe-eject warning');
 await page.evaluate(()=>{window.diskSpaceTest.mode='normal';window.diskSpaceTest.resolveRun();window.diskSpaceTest.resolveRun=null;});
 await idle();
 check(await warning.isHidden(),'Completed scan hides the safe-eject warning');
 const initial=await page.evaluate(()=>window.diskSpaceTest.data.summary);check(await q('Total').textContent()===formatDiskBytes(initial.root.bytes),'Summary reconciles with logical sizes');check(await q('Files').textContent()===String(initial.files),'File-path count includes hard-link aliases');
 await q('Tiles').locator('button').first().waitFor();
 check(await q('Tiles').locator('button').count()===61,'Treemap bounds positive tiles and aggregates the remainder');check(await q('Rows').locator('tr').count()<=100,'Directory DOM is bounded to 100 rows');
 const geometry=await q('Map').evaluate(map=>{const bounds=map.getBoundingClientRect();const tiles=[...map.querySelectorAll('button')].map(button=>button.getBoundingClientRect());return{area:bounds.width*bounds.height,total:tiles.reduce((sum,tile)=>sum+tile.width*tile.height,0),within:tiles.every(tile=>tile.x>=bounds.x-.1&&tile.y>=bounds.y-.1&&tile.right<=bounds.right+.1&&tile.bottom<=bounds.bottom+.1)};});check(geometry.within&&Math.abs(geometry.total-geometry.area)<10,'Rendered treemap covers its plane without clipping');
 await q('Tiles').locator('[data-select]').first().click();check(!await q('Enter').isDisabled(),'Directory tile selects an enterable folder');await q('Enter').click();await idle();check(await q('Breadcrumbs').locator('button').count()===2,'Treemap selection enters the selected directory');
 await page.evaluate(()=>window.diskSpaceTest.failQuery=true);
 await q('Up').click();
 await idle();
 check(await q('Breadcrumbs').locator('button').count()===2&&(await notice()).includes('不在当前结果'),
  'Directory query failure retains the current usable view');
 await page.evaluate(()=>window.diskSpaceTest.failQuery=false);
 await q('Reveal').click();check(await page.evaluate(()=>window.diskSpaceTest.calls.some(call=>call.command==='open_path'&&call.args.path.includes('Media'))),'Reveal uses the selected full path');await q('Up').click();await idle();
 await enterName('文档资料');check(await q('Rows').locator('tr').count()===100,'Large directory shows the first 100 entries');check(!await q('Next').isDisabled(),'Additional entries have a next page');const firstName=await q('Rows').locator('button').first().textContent();await q('Next').click();await idle();check(await q('Rows').locator('tr').count()===25,'Second page contains the remaining 25 entries');check(await q('Next').isDisabled(),'Last page disables Next');await q('Previous').click();await idle();check(await q('Rows').locator('button').first().textContent()===firstName,'Paging back preserves descending order');
 await q('Breadcrumbs').locator('button').first().click();await idle();await selectName('alias.bin');check((await q('SelectedInfo').textContent()).includes('0 B')&&(await q('SelectedInfo').textContent()).includes('MiB'),'Hard-link alias shows zero attribution and original logical length');
 check(await q('Rows').locator('img').count()===0,'File names render as text without HTML execution');await enterName('空目录');check(await q('MapEmpty').isVisible()&&await q('ListEmpty').isVisible(),'Empty directories retain a truthful zero state');await q('Up').click();await idle();
 for(const width of [1440,1024,390])for(const theme of ['light','dark'])for(const lang of ['zh','en']){
  await page.setViewportSize({width,height:900});await page.evaluate(({theme,lang})=>{window.diskSpaceTest.theme(theme);return window.diskSpaceTest.lang(lang);},{theme,lang});
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`${width}/${theme}/${lang}: no horizontal page overflow`);
  check(await q('TableScroll').evaluate(node=>node.scrollWidth<=node.clientWidth+1),`${width}/${theme}/${lang}: table fits`);
  check((await q('Map').boundingBox()).height>=300,`${width}/${theme}/${lang}: treemap remains usable`);await page.screenshot({path:path.join(root,`${width}-${theme}-${lang}.png`),fullPage:true});
 }
 await page.setViewportSize({width:1440,height:900});await page.evaluate(()=>window.diskSpaceTest.lang('zh'));await page.evaluate(()=>window.diskSpaceTest.failReveal=true);await q('Reveal').click();check((await notice()).includes('无法定位'),'Removed-path reveal failure has a recovery message');await page.evaluate(()=>window.diskSpaceTest.failReveal=false);
 await page.evaluate(()=>window.diskSpaceTest.mode='error');await q('Rescan').click();await idle();check((await notice()).includes('目录不可读取')&&await q('Total').textContent()===formatDiskBytes(initial.root.bytes),'Invalid root retains previous usable results');
 await page.evaluate(()=>window.diskSpaceTest.mode='partial');await q('Rescan').click();await idle();check((await notice()).includes('不完整')&&await q('Issues').isVisible(),'Partial scan exposes exclusions');await q('Issues').locator('summary').click();check((await q('IssueList').textContent()).includes('权限不足'),'Permission failures have visible issue details');
 await page.evaluate(()=>{window.diskSpaceTest.holdListen=true;});
 await q('Rescan').click();
 await page.waitForFunction(()=>!!window.diskSpaceTest.finishListen);
 check(await warning.isVisible(),'Scan preparation already shows the safe-eject warning');
 await page.evaluate(()=>{
  const state=window.diskSpaceTest;
  state.listenFailure=true;
  state.finishListen();
 });
 await idle();
 check(await warning.isHidden()&&(await notice()).includes('操作失败'),'Early scan setup failure removes the warning and exposes the error');
 await page.evaluate(()=>{
  const state=window.diskSpaceTest;
  state.holdListen=false;
  state.listenFailure=false;
  state.mode='hold';
 });
 await q('Rescan').click();
 await page.waitForFunction(()=>!!window.diskSpaceTest.resolveRun);
 check(await warning.isVisible(),'A new scan after failure restores the warning');
 check(await q('Cancel').getAttribute('aria-describedby')==='diskSpaceRemovalWarning','Stop scan is associated with the warning');
 check((await q('Progress').textContent()).includes('6.83 KiB'),'Only progress for the active job is displayed');
 check(await q('Choose').isDisabled()&&await q('Clear').isDisabled(),'Active scan disables conflicting mutations');
 check(await page.evaluate(()=>window.diskSpaceTest.center.list()[0].progress===null),'Task Center retains indeterminate progress');
 for(const [theme,lang,copy] of [
  ['light','zh',/数据损坏或丢失.*停止扫描.*扫描结束.*安全弹出/],
  ['dark','en',/corrupt data.*Stop the scan and wait.*safely eject/],
 ]){
  await page.setViewportSize({width:390,height:900});
  await page.evaluate(({theme,lang})=>{window.diskSpaceTest.theme(theme);return window.diskSpaceTest.lang(lang);},{theme,lang});
  check(copy.test(await warning.textContent()),`${theme}/${lang}: warning explains stopping, waiting and safe ejection`);
  check(await warning.evaluate(node=>node.scrollWidth<=node.clientWidth),`${theme}/${lang}: warning wraps at 390 px`);
  await page.screenshot({path:path.join(root,`active-warning-${theme}-${lang}.png`)});
 }
 await page.setViewportSize({width:1440,height:900});
 await page.evaluate(()=>window.diskSpaceTest.lang('zh'));
 await page.evaluate(()=>window.diskSpaceTest.cancelFailure=true);
 await q('Cancel').click();
 await page.waitForFunction(()=>!document.getElementById('diskSpaceCancel').disabled);
 check((await notice()).includes('操作失败')&&await q('Cancel').isEnabled(),'Cancel transport failure allows retry while the scan remains active');
 check(await warning.isVisible(),'A failed stop request leaves the warning visible');
 await page.evaluate(()=>{
  const state=window.diskSpaceTest;
  state.cancelFailure=false;
  state.holdCancelCompletion=true;
 });
 await q('Cancel').click();
 await page.waitForFunction(()=>window.diskSpaceTest.cancelled);
 check(await q('Cancel').isDisabled()&&await warning.isVisible(),'An accepted stop retains the warning until scanning ends');
 await page.evaluate(()=>{
  const state=window.diskSpaceTest;
  state.holdCancelCompletion=false;
  state.resolveRun();
 });
 await idle();
 check(await warning.isHidden(),'Terminal cancellation removes the warning');
 check((await notice()).includes('停止前')&&await q('Results').isVisible(),'Stopping retains browsable partial results');
 check(await page.evaluate(()=>window.diskSpaceTest.center.list()[0].state==='cancelled'),'Stopped scan is recorded as cancelled');
 check(await page.evaluate(()=>window.diskSpaceTest.listeners.size===0),'Terminal scan releases event listeners');
 await page.evaluate(()=>{window.diskSpaceTest.mode='late';window.diskSpaceTest.resolveRun=null;});await q('Rescan').click();await page.waitForFunction(()=>!!window.diskSpaceTest.resolveRun);await page.evaluate(async()=>{const state=window.diskSpaceTest;state.controller.close();state.controller.open();state.resolveRun();await new Promise(resolve=>setTimeout(resolve,30));});check(await q('Results').isHidden()&&await q('Rows').locator('tr').count()===0,'Late scan completion cannot populate a reopened session');check(await page.evaluate(()=>window.diskSpaceTest.calls.some(call=>call.args?.request?.action==='release')),'Closing releases the native job and cached result');
 await page.evaluate(()=>window.diskSpaceTest.mode='normal');await scan();await page.evaluate(()=>window.diskSpaceTest.holdQuery=true);await selectName('文档资料');await q('Enter').click();await page.waitForFunction(()=>!!window.diskSpaceTest.resolveQuery);
 check(await warning.isHidden(),'Browsing a scanned directory does not show the removal warning');
 await page.evaluate(async()=>{const state=window.diskSpaceTest;state.controller.close();state.controller.open();state.holdQuery=false;state.resolveQuery();await new Promise(resolve=>setTimeout(resolve,30));});check(await q('Results').isHidden(),'Late directory query cannot alter a new session');
 await scan();const beforeCalls=await page.evaluate(()=>window.diskSpaceTest.calls.length);await page.evaluate(()=>window.diskSpaceTest.choosePath=null);await q('Choose').click();await idle();check(await page.evaluate(count=>window.diskSpaceTest.calls.length===count,beforeCalls),'Closing the folder picker preserves results without starting a task');
 check(await page.evaluate(()=>window.diskSpaceTest.calls.every(call=>['disk_space','open_path'].includes(call.command))),'Feature invokes only analysis and reveal commands');check(await page.evaluate(()=>!JSON.stringify(window.diskSpaceTest.center.list()).includes('root-file-')),'Task history does not persist file names or the directory tree');await q('Clear').click();check(await q('Results').isHidden(),'Clearing releases and hides the result');
 await page.evaluate(()=>{window.diskSpaceTest.choosePath='C:\\SyntheticDisk';window.diskSpaceTest.mode='bad';});await scan();check((await notice()).includes('数据格式无效')&&await q('Results').isHidden(),'Malformed scan results are rejected');check(await page.evaluate(()=>window.diskSpaceTest.cache===null),'Unadopted malformed results are released from native cache');
 await start('browser');check(await q('Choose').isDisabled()&&(await notice()).includes('桌面版'),'Browser entry clearly requires desktop scanning');
 if(process.env.TOOLKNIT_DISK_REAL){
  await start('real');await scan();const data=JSON.parse(await readFile(nativeReport,'utf8'));check(data.summary.files===5001,'Native acceptance snapshot contains 5001 real temporary file paths');check(await q('Total').textContent()===formatDiskBytes(data.summary.root.bytes),'Real native scan totals render correctly');check(await q('Files').textContent()==='5001','Real file count reaches the UI');const dir=data.nodes.filter(n=>n.kind==='directory'&&n.parent===0).sort((a,b)=>Number(b.bytes)-Number(a.bytes))[0];await enterName(dir.name);check(await q('Rows').locator('tr').count()===100,'Real native directory data paginates');await q('Next').click();await idle();check(await q('Rows').locator('tr').count()===25,'Real native tail page retains 25 entries');await page.screenshot({path:path.join(root,'native-data.png')});
 }
 check(report.errors.length===0,'No unhandled browser errors');console.log(`Disk space browser passed: ${report.checks.length} checks; actual UI/treemap and isolated native transport.`);
}finally{await writeFile(path.join(root,'report.json'),JSON.stringify(report,null,2));console.log(`Disk space browser evidence: ${root}`);await browser.close();await server.close();}
