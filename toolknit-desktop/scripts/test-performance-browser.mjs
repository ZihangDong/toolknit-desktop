import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { preview } from 'vite';
import { checkBrowser } from './lib/performance-budget.mjs';
import { trackBrowserFonts } from './lib/browser-font-measurement.mjs';
import { APPEARANCE_STORAGE_KEY, normalizeThemeConfig } from '../src/app/theme-palette.js';
const require=createRequire(process.env.TOOLKNIT_TEST_MODULES?path.join(process.env.TOOLKNIT_TEST_MODULES,'package.json'):import.meta.url);
const {chromium}=require('playwright');
await mkdir('tmp/test-runs',{recursive:true});
const output=process.env.TOOLKNIT_TEST_OUTPUT||await mkdtemp(path.resolve('tmp/test-runs/performance-browser-'));
await mkdir(output,{recursive:true});
const budget=JSON.parse(await readFile(new URL('./fixtures/performance-budget.json',import.meta.url),'utf8'));
const dist=process.env.TOOLKNIT_TEST_DIST||'dist';
const manifest=JSON.parse(await readFile(path.join(dist,'.vite/manifest.json'),'utf8'));
const toolPath='/'+manifest['src/features/pdf-editor/tool.js'].file;
const server=await preview({configFile:false,build:{outDir:dist},preview:{host:'127.0.0.1',port:0,open:false}});
const browser=await chromium.launch({headless:true,...(process.env.TOOLKNIT_TEST_BROWSER?{executablePath:process.env.TOOLKNIT_TEST_BROWSER}:{channel:process.platform==='win32'?'msedge':undefined})});
const report={kind:'real production browser navigation and first PDF editor open',browserVersion:browser.version(),samples:[],errors:[],failures:[],coldContext:true,reducedMotion:true,delayToolMs:Number(process.env.TOOLKNIT_PERF_DELAY_TOOL_MS||0),extraFont:Boolean(process.env.TOOLKNIT_PERF_EXTRA_FONT)};
async function settle(page) {
  await page.waitForFunction(()=>{const veil=document.querySelector('[data-tk-page-transition-veil]');return !veil||getComputedStyle(veil).visibility==='hidden';});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await page.waitForFunction(()=>!document.getAnimations().some(animation=>animation.playState==='running'&&Number.isFinite(animation.effect?.getComputedTiming().endTime)));
}
try {
  for(let sample=0;sample<3;sample++) {
    const context=await browser.newContext({viewport:{width:1100,height:760},reducedMotion:'reduce'});
    const page=await context.newPage();page.setDefaultTimeout(15000);
    page.on('pageerror',error=>report.errors.push(error.message));
    const measureFonts=trackBrowserFonts(page);
    let releaseExtraFont;
    if(report.extraFont) {
      const startupMeasured = new Promise(resolve => { releaseExtraFont = resolve; });
      await page.route('**/assets/performance-budget-extra.woff2',async route=>{await startupMeasured;await route.fulfill({contentType:'font/otf',body:await readFile('public/assets/fonts/Montserrat-Regular.otf')});});
      await page.addInitScript(()=>{window.__fontBudgetProbe=new FontFace('PerformanceBudgetProbe','url("/assets/performance-budget-extra.woff2")').load();});
    }
    await page.addInitScript(({key,appearance})=>localStorage.setItem(key,JSON.stringify(appearance)),{key:APPEARANCE_STORAGE_KEY,appearance:normalizeThemeConfig({mode:'light'})});
    // Explicit negative-test injection acts on the real production tool request.
    if(report.delayToolMs)await page.route('**'+toolPath,async route=>{await new Promise(resolve=>setTimeout(resolve,report.delayToolMs));await route.continue();});
    try {
      await page.goto(server.resolvedUrls.local[0],{waitUntil:'domcontentloaded'});
      await page.waitForFunction(()=>!document.querySelector('#appStartupMask')&&!document.querySelector('.app')?.inert&&document.querySelector('#homeToolGrid [data-home-tool]'));
      await settle(page);
      const startupMs=await page.evaluate(()=>performance.now());
      releaseExtraFont?.();
      const start=await page.evaluate(()=>performance.now());
      await page.keyboard.press('Control+k');await page.locator('#quickLauncherOverlay.visible').waitFor();
      await page.locator('[data-launcher-query]').fill('pdf-editor');
      await page.locator('[data-launcher-tool="pdf-editor"]').click();
      await page.locator('#pdfEditorOverlay.visible').waitFor();await settle(page);
      await page.waitForFunction(()=>!document.querySelector('#pdfEditorOverlay').inert&&document.querySelector('#pdfEditorOverlay button'));
      const firstToolMs=await page.evaluate(start=>performance.now()-start,start);
      const measuredFonts=await measureFonts(startupMs);
      const startupFontBytes=measuredFonts.bytes;
      report.samples.push({sample,startupMs,firstToolMs,startupFontBytes,startupFonts:measuredFonts.resources,resources:await page.evaluate(startupMs=>performance.getEntriesByType('resource').map(row=>({name:new URL(row.name).pathname,startTime:row.startTime,duration:row.duration,bytes:row.decodedBodySize,requestedBeforeStartupReady:row.startTime<=startupMs})),startupMs)});
      await page.screenshot({path:path.join(output,`sample-${sample}.png`)});
    }catch(error){await page.screenshot({path:path.join(output,`failure-${sample}.png`)}).catch(()=>{});throw error;}
    finally{releaseExtraFont?.();await context.close();}
  }
  Object.assign(report,checkBrowser(report.samples,budget));
  report.failures.push(...report.errors);
}catch(error){report.failures.push(error.stack||String(error));}
finally{await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));await browser.close();await new Promise(resolve=>server.httpServer.close(resolve));}
console.log(JSON.stringify({medians:report.medians,failures:report.failures,output}));
if(report.failures.length)process.exitCode=1;
