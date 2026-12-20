import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { preview } from 'vite';
import { APPEARANCE_STORAGE_KEY, normalizeThemeConfig } from '../src/app/theme-palette.js';
import { captureBrowserFailure } from './lib/browser-failure-evidence.mjs';

const require = createRequire(process.env.TOOLKNIT_TEST_MODULES ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
await mkdir('tmp/test-runs', { recursive: true });
const output = process.env.TOOLKNIT_TEST_OUTPUT || await mkdtemp(path.resolve('tmp/test-runs/startup-loading-browser-'));
await mkdir(output, { recursive: true });
const variants = [
  ...(process.env.TOOLKNIT_TEST_BASELINE_DIST ? [['baseline', process.env.TOOLKNIT_TEST_BASELINE_DIST]] : []),
  ['candidate', process.env.TOOLKNIT_TEST_DIST || 'dist']
];
const report = { scenarios: [], errors: [], styleDifferences: [], pendingCustom: [], parallelLoads: [] };
const browser = await chromium.launch({ headless: true, ...(process.env.TOOLKNIT_TEST_BROWSER
  ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER } : process.platform === 'win32' ? { channel: 'msedge' } : {}) });
const ready = page => page.waitForFunction(() => !document.querySelector('#appStartupMask') && document.querySelector('#homeCustomTools') && !document.querySelector('.app').inert);
async function settle(page) {
  await page.waitForFunction(() => { const veil = document.querySelector('[data-tk-page-transition-veil]'); return !veil || getComputedStyle(veil).visibility === 'hidden'; });
  // A modal's class changes before its own CSS transition starts. Sample only
  // after finite page/modal animations finish; decorative loops may continue.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running'
    && Number.isFinite(animation.effect?.getComputedTiming().endTime)));
}
const hasRule = (page, selector) => page.evaluate(selector => {
  const visit = rules => Array.from(rules).some(rule => rule.selectorText === selector || rule.cssRules && visit(rule.cssRules));
  return [...document.styleSheets].some(sheet => (!sheet.href || new URL(sheet.href).origin === location.origin) && visit(sheet.cssRules));
}, selector);
const styleSnapshot = (page, selectors) => page.evaluate(selectors => Object.fromEntries(selectors.map(selector => {
  const node = document.querySelector(selector); if (!node) return [selector, null];
  const css = getComputedStyle(node), rect = node.getBoundingClientRect();
  const props = ['display','position','grid-template-columns','grid-template-rows','gap','padding','color','background-color','border-color','border-width','font-family','font-size','line-height','overflow-x','overflow-y','opacity'];
  return [selector, { ...Object.fromEntries(props.map(key => [key, css.getPropertyValue(key)])), width: Math.round(rect.width * 10)/10, height: Math.round(rect.height * 10)/10 }];
})), selectors);
async function launchTool(page, tool, overlay) {
  await page.keyboard.press('Control+k'); await page.locator('#quickLauncherOverlay.visible').waitFor();
  await page.locator('[data-launcher-query]').fill(tool);
  await page.locator(`[data-launcher-tool="${tool}"]`).click();
  await page.locator(`${overlay}.visible`).waitFor(); await settle(page);
}
async function sample(page, action, selectors) {
  const since = await page.evaluate(() => performance.now());
  await action();
  const elapsedMs = await page.evaluate(since => performance.now()-since, since);
  return { elapsedMs, styles: await styleSnapshot(page, selectors), resources: await page.evaluate(since => performance.getEntriesByType('resource').filter(row => row.startTime >= since).map(row => ({ name:new URL(row.name).pathname,startTime:row.startTime-since,duration:row.duration,bytes:row.decodedBodySize })), since) };
}
const snapshots = new Map();
async function checkParallelLoads(baseUrl, dist) {
  const manifest = JSON.parse(await readFile(path.join(dist,'.vite/manifest.json'),'utf8'));
  const assets = ['src/features/pdf-editor/template.html?raw','src/features/pdf-editor/tool.js']
    .map(key => `/${manifest[key].file}`);
  const context = await browser.newContext({viewport:{width:1100,height:760},reducedMotion:'reduce'});
  const page = await context.newPage();page.setDefaultTimeout(15000);
  const releases = [], seen = [];
  for(const asset of assets) {
    let release, requested;
    const gate = new Promise(resolve => {release=resolve;});
    seen.push(new Promise(resolve => {requested=resolve;}));releases.push(release);
    await page.route(`**${asset}`,async route => {requested();await gate;await route.continue();});
  }
  let timer;
  try {
    await page.goto(baseUrl,{waitUntil:'domcontentloaded'});await ready(page);await settle(page);
    const opening = launchTool(page,'pdf-editor','#pdfEditorOverlay');
    await Promise.race([Promise.all(seen),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('template and module must both start before either responds')),10000);})]);
    clearTimeout(timer);
    assert.equal(await page.locator('#pdfEditorOverlay').count(),0,'no template mount or initialization before resources finish');
    const templateResponse = page.waitForResponse(response=>new URL(response.url()).pathname===assets[0]);
    releases[0]();await (await templateResponse).finished();
    assert.equal(await page.locator('#pdfEditorOverlay').count(),0,'template alone never initializes the tool');
    releases[1]();await opening;
    assert.equal(await page.locator('#pdfEditorOverlay').count(),1);
    report.parallelLoads.push({tool:'pdf-editor',assets,passed:true});
  } catch(error) {await captureBrowserFailure(browser,output,error,'failure-parallel-loads');throw error;}
  finally {clearTimeout(timer);releases.forEach(release=>release());await context.close();}
}
async function checkPendingCustom(baseUrl) {
  for (const action of ['escape', 'settings', 'retry']) {
    const context = await browser.newContext({viewport:{width:1100,height:760},reducedMotion:'reduce'});
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    let requested, release, requests = 0;
    const seen = new Promise(resolve => { requested = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(/\/assets\/custom-tools-[^/]+\.html$/,async route => {
      requests++; requested();
      if(action==='retry'&&requests===1) return route.abort();
      if(action!=='retry') await gate;
      return route.continue();
    });
    try {
      await page.goto(baseUrl,{waitUntil:'domcontentloaded'});await ready(page);await settle(page);
      await page.locator('#homeCustomTools').click();await seen;
      if(action==='retry') {
        await page.waitForFunction(()=>document.body.innerText.includes('打开失败')||document.body.innerText.includes('Could not open this dialog'));
        await page.locator('#homeCustomTools').click();await page.locator('#customToolsOverlay.visible').waitFor();
        assert.equal(requests,2,'a failed template fetch can be retried without reloading');
      } else {
        await page.locator('#homeCustomTools').click();assert.equal(requests,1,'repeated clicks share one pending fetch');
        if(action==='escape') await page.keyboard.press('Escape');
        else {await page.locator('#homeV2Settings').click();await page.locator('#settingsOverlay.visible').waitFor();await settle(page);}
        release();await page.locator('#customToolsOverlay').waitFor({state:'attached'});
        assert.equal(await page.locator('#customToolsOverlay').evaluate(node=>node.classList.contains('visible')),false,'cancelled loading never opens later');
        if(action==='settings'){await page.locator('#settingsBack').click();await settle(page);}
        await page.locator('#homeCustomTools').click();await page.locator('#customToolsOverlay.visible').waitFor();
        assert.equal(requests,1,'the prepared dialog is reused after cancelling a pending open');
      }
      assert.equal(await page.locator('#customToolsOverlay').count(),1);
      report.pendingCustom.push({action,requests,passed:true});
    } catch(error) {await captureBrowserFailure(browser,output,error,`failure-custom-${action}`);throw error;}
    finally { release(); await context.close(); }
  }
}
try {
  for (const [variant, dist] of variants) {
    const server = await preview({ configFile:false,build:{outDir:dist},preview:{host:'127.0.0.1',port:0,open:false} });
    try {
      const html = await readFile(path.join(dist,'index.html'),'utf8');
      const direct = [...new Set([...html.matchAll(/(?:src|href)="([^"?#]+\.(?:js|css))"/g)].map(match=>match[1]))];
      const sizes = await Promise.all(direct.map(async file=>({file,bytes:(await stat(path.join(dist,file.replace(/^\//,'')))).size})));
      if(variant==='candidate') {
        await checkPendingCustom(server.resolvedUrls.local[0]);
        await checkParallelLoads(server.resolvedUrls.local[0],dist);
      }
      for (const theme of ['dark','light']) for (const language of ['zh','en']) {
        const context = await browser.newContext({viewport:{width:1100,height:760},reducedMotion:'reduce'});
        const page = await context.newPage(); page.setDefaultTimeout(20000);
        await context.route('**/*',route=>['127.0.0.1','localhost'].includes(new URL(route.request().url()).hostname)?route.continue():route.abort());
        page.on('pageerror',error=>report.errors.push({variant,theme,language,message:error.message}));
        await page.addInitScript(({key,appearance,language})=>{localStorage.setItem(key,JSON.stringify(appearance));localStorage.setItem('toolknit-lang',language);},{key:APPEARANCE_STORAGE_KEY,appearance:normalizeThemeConfig({mode:theme}),language});
        await page.goto(server.resolvedUrls.local[0],{waitUntil:'domcontentloaded'}); await ready(page); await settle(page);
        const row = {variant,theme,language,directBytes:sizes.reduce((sum,row)=>sum+row.bytes,0),cssBytes:sizes.filter(row=>row.file.endsWith('.css')).reduce((sum,row)=>sum+row.bytes,0),pages:{},nodesAtStartup:await page.locator('*').count()};
        if (variant === 'candidate') {
          assert.equal(await page.locator('#customToolsOverlay,#legalOverlay').count(),0,'optional templates are absent at startup');
          assert.equal(await hasRule(page,'.help-overlay.v2-help .help-sidebar-sub'),false);
          assert.equal(await hasRule(page,'.pdf-editor-v2 .pdf-editor-v2-body'),false);
          assert.equal(await hasRule(page,'.ppt-text-toolbar'),false);
          assert.equal(await hasRule(page,'.hardware-overview-section'),false);
        }
        await page.locator('#homeCustomTools').click(); await page.locator('#customToolsOverlay.visible').waitFor();
        assert.equal(await page.locator('#customToolsTitle').innerText(),language==='zh'?'让工具适合你的工作':'Tools tailored to your work');
        await page.locator('#customToolsClose').click();
        assert.equal(await page.evaluate(()=>document.activeElement.id),'homeCustomTools');
        await page.locator('#homeCustomTools').click(); await page.locator('#customToolsOverlay.visible').waitFor();
        assert.equal(await page.locator('#customToolsOverlay').count(),1); await page.keyboard.press('Escape');
        await page.locator('#customToolsOverlay.visible').waitFor({state:'hidden'});
        await page.locator('#homeV2Settings').click(); await page.locator('#settingsOverlay.visible').waitFor(); await settle(page);
        row.pages.help = await sample(page,async()=>{await page.locator('#helpLink').click();await page.locator('#helpOverlay.visible').waitFor();await settle(page);},['#helpOverlay .help-v2-layout','#helpOverlay .help-sidebar','#helpContentBody']);
        assert.equal(await hasRule(page,'.help-overlay.v2-help .help-sidebar-sub'),true);
        await page.screenshot({path:path.join(output,`${variant}-${theme}-${language}-help.png`)});
        await page.locator('#helpBackBtn').click();await page.locator('#settingsOverlay.visible').waitFor();await settle(page);
        await page.locator('#helpLink').click();await page.locator('#helpOverlay.visible').waitFor();await settle(page);
        assert.equal(await page.locator('#helpOverlay').count(),1);await page.locator('#helpBackBtn').click();await settle(page);
        row.pages.legal = await sample(page,async()=>{await page.locator('#declarationLink').click();await page.locator('#legalOverlay.visible').waitFor();await settle(page);},['#legalOverlay .help-v2-layout','#legalSidebar','#legalContentBody']);
        assert((await page.locator('#legalContentBody').innerText()).length>100);
        await page.locator('#legalBackBtn').click();await settle(page);
        await page.locator('#usagePolicyLink').click();await page.locator('#legalOverlay.visible').waitFor();await settle(page);
        assert.equal(await page.locator('#legalOverlay').count(),1);
        await page.locator('#legalBackBtn').click();await settle(page);await page.locator('#settingsBack').click();await settle(page);
        for (const [name,tool,overlay,selectors] of [
          ['pdf','pdf-editor','#pdfEditorOverlay',['#pdfEditorOverlay .pdf-editor-v2-body','#pdfEditorCanvasScroll']],
          ['audio','convert','#audioConvertFeatureOverlay',['#audioConvertFeatureOverlay .pdf-merge-v2-workspace','#audioConvertFeatureOverlay .pdf-merge-v2-options']],
          ['ppt','ppt-outline','#pptOutlineOverlay',['#pptOutlineOverlay .ppt-outline-grid','#pptOutlineOverlay .ppt-outline-row']],
          ['hardware','hardware-overview','#hardwareOverviewOverlay',['#hardwareOverviewOverlay .hardware-overview-body','#hardwareOverviewOverlay .hardware-overview-error']]
        ]) {
          row.pages[name] = await sample(page,()=>launchTool(page,tool,overlay),selectors);
          assert(Object.values(row.pages[name].styles).every(Boolean),`${name} sampled elements must exist`);
          await page.screenshot({path:path.join(output,`${variant}-${theme}-${language}-${name}.png`)});
          await page.keyboard.press('Escape');await page.locator(`${overlay}.visible`).waitFor({state:'hidden'});await settle(page);
          await launchTool(page,tool,overlay);assert.equal(await page.locator(overlay).count(),1);
          assert.deepEqual(await styleSnapshot(page,selectors),row.pages[name].styles,`${name} styles remain stable on reopening`);
          await page.keyboard.press('Escape');await page.locator(`${overlay}.visible`).waitFor({state:'hidden'});await settle(page);
        }
        // Switch an already-open deferred page to the other language.
        await page.locator('#homeV2Settings').click();await page.locator('#settingsOverlay.visible').waitFor();await settle(page);
        const nextLanguage = language==='zh'?'en':'zh';await page.locator(`[data-lang="${nextLanguage}"]`).click();
        await page.waitForFunction(expected=>document.documentElement.lang===(expected==='zh'?'zh-CN':'en'),nextLanguage);
        await page.locator('#declarationLink').click();await page.locator('#legalOverlay.visible').waitFor();await settle(page);
        assert((await page.locator('#legalContentBody').innerText()).length>100);
        await page.locator('#legalBackBtn').click();await settle(page);await page.locator('#settingsBack').click();await settle(page);
        const key=`${theme}-${language}`;
        if(variant==='baseline')snapshots.set(key,row.pages);
        else if(snapshots.has(key))for(const [name,result]of Object.entries(row.pages)) {
          const baseline=snapshots.get(key)[name].styles;
          if(JSON.stringify(baseline)!==JSON.stringify(result.styles))report.styleDifferences.push({theme,language,page:name,baseline,candidate:result.styles});
        }
        report.scenarios.push(row);await context.close();
      }
    } finally { await server.close(); }
  }
  assert.equal(report.errors.length,0,JSON.stringify(report.errors));
  assert.equal(report.styleDifferences.length,0,'deferred resources preserve sampled computed styles and geometry');
} catch(error) {
  report.failure=error.stack||String(error);await captureBrowserFailure(browser,output,error);throw error;
} finally {
  await browser.close();await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));
}
console.log(`Startup loading browser checks passed: ${report.scenarios.length} scenarios; ${output}`);
