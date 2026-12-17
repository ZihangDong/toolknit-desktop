import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { preview, createServer } from 'vite';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import sharp from 'sharp';
import { captureBrowserFailure } from './lib/browser-failure-evidence.mjs';
const require=createRequire(process.env.TOOLKNIT_TEST_MODULES?path.join(process.env.TOOLKNIT_TEST_MODULES,'package.json'):import.meta.url);
const {chromium}=require('playwright');
await mkdir('tmp/test-runs',{recursive:true});
const output=process.env.TOOLKNIT_TEST_OUTPUT||await mkdtemp(path.resolve('tmp/test-runs/enhancements-browser-'));
await mkdir(output,{recursive:true});
const dist=process.env.TOOLKNIT_TEST_DIST||'dist';
const production=await preview({configFile:false,build:{outDir:dist},preview:{host:'127.0.0.1',port:0,open:false}});
const dev=await createServer({configFile:false,cacheDir:path.join(output,'vite-cache'),optimizeDeps:{entries:['scripts/fixtures/enhancements-browser.html']},server:{host:'127.0.0.1',port:0,open:false,watch:{ignored:['**/tmp/**','**/cli/**','**/src-tauri/**']}}});await dev.listen();
const browser=await chromium.launch({headless:true,...(process.env.TOOLKNIT_TEST_BROWSER?{executablePath:process.env.TOOLKNIT_TEST_BROWSER}:{channel:process.platform==='win32'?'msedge':undefined})});
const report={startup:[],screenshots:[],errors:[]};
const ready=page=>page.waitForFunction(()=>!document.querySelector('#appStartupMask')&&document.querySelectorAll('#homeToolGrid [data-home-tool]').length>0&&Boolean(window.toolknitCustomBackground),null,{timeout:12000});
const settle=page=>page.waitForFunction(()=>{const veil=document.querySelector('[data-tk-page-transition-veil]');return !veil||getComputedStyle(veil).visibility==='hidden';});
const localeRequests = page => page.evaluate(() => performance.getEntriesByType('resource')
  .map(item => new URL(item.name).pathname.match(/\/assets\/(en|zh)-[^/]+\.js$/)?.[1]).filter(Boolean));
const hasStyleRule = (page, selector) => page.evaluate(selector => {
  const hasRule = rules => Array.from(rules).some(rule =>
    rule.selectorText === selector || (rule.cssRules && hasRule(rule.cssRules)));
  return Array.from(document.styleSheets).some(sheet =>
    (!sheet.href || new URL(sheet.href).origin === location.origin) && hasRule(sheet.cssRules));
}, selector);
try{
  for(const mode of ['normal','language-read','storage-getter','storage-quota']){
    const context=await browser.newContext({viewport:{width:1100,height:760}});const page=await context.newPage();
    await context.route('**/*',route=>['127.0.0.1','localhost'].includes(new URL(route.request().url()).hostname)?route.continue():route.abort());
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    if(mode==='normal')await page.addInitScript(()=>localStorage.setItem('toolknit-lang','en'));
    if(mode!=='normal')await page.addInitScript(mode=>{
      if(mode==='storage-getter')Object.defineProperty(window,'localStorage',{get(){throw new DOMException('blocked','SecurityError');}});
      else if(mode==='language-read'){const original=Storage.prototype.getItem;Storage.prototype.getItem=function(key){if(key==='toolknit-lang')throw new DOMException('blocked','SecurityError');return original.call(this,key);};}
      else Storage.prototype.setItem=function(){throw new DOMException('full','QuotaExceededError');};
    },mode);
    await page.goto(production.resolvedUrls.local[0],{waitUntil:'domcontentloaded'});await ready(page);
    const startupLanguage = mode === 'normal' ? 'en' : 'zh';
    assert.deepEqual(await localeRequests(page), [startupLanguage], `${mode} loads only the active locale`);
    assert.equal(errors.length,0,`${mode} startup errors: ${errors}`);
    report.startup.push({mode,initialized:true,tools:await page.locator('#homeToolGrid [data-home-tool]').count(),errors});
    if(mode==='normal'){
      await page.locator('#homeV2Settings').click();
      await page.locator('[data-lang="zh"]').click();
      await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');
      assert.deepEqual(await localeRequests(page), ['en', 'zh']);
      await page.locator('[data-lang="en"]').click();
      await page.waitForFunction(() => document.documentElement.lang === 'en');
      assert.deepEqual(await localeRequests(page), ['en', 'zh'], 'switching back reuses the loaded language');
      const requested=[];page.on('request',request=>requested.push(request.url()));
      const resourceNames = () => page.evaluate(() => performance.getEntriesByType('resource').map(item => item.name));
      const deferredHelp = /\/assets\/help(?:-data)?-[^/]+\.js$/;
      const deferredSupport = /\/assets\/(?:donation-controller-[^/]+\.js|donate\/ToolKnit-(?:Alipay|WeChat)\.png)$/;
      assert.equal(await page.locator('#helpOverlay, #donationOverlay').count(), 0);
      assert(!(await resourceNames()).some(name => deferredHelp.test(name) || deferredSupport.test(name)),
        'help and support resources are absent before opening either page');
      await page.locator('#helpLink').click();
      await page.locator('#helpOverlay.visible').waitFor();
      assert(requested.some(name => /\/assets\/help-[^/]+\.js$/.test(name)), 'help template loads on demand');
      assert(requested.some(name => /\/assets\/help-data-/.test(name)), 'help content loads on demand');
      assert((await page.locator('#helpContentBody').innerText()).length > 100);
      assert.equal(await page.locator('#helpBackBtn span').innerText(), 'Back');
      await page.locator('#helpSearchInput').fill('toolknit_no_matching_help_topic');
      await page.locator('#helpContentBody .help-search-empty').waitFor();
      await page.locator('#helpSearchInput').fill('');
      await page.locator('#helpNav [data-help-section="pdf-to-scan"]').click();
      assert.match(await page.locator('#helpContentTitle').innerText(), /Scanned PDF/);
      await page.locator('#helpBackBtn').click();
      await page.locator('#settingsOverlay.visible').waitFor();
      await page.locator('#settingsBack').click();
      await settle(page);
      assert(!(await resourceNames()).some(name => deferredSupport.test(name)), 'opening help does not load support');
      await page.locator('.app .home-v2-support-top').click();
      await page.locator('#donationOverlay.visible').waitFor();
      await page.waitForFunction(() => {
        const codes = [...document.querySelectorAll('.donation-qr-card img')];
        return codes.length === 2 && codes.every(image => image.complete && image.naturalWidth > 0);
      });
      await page.waitForFunction(() => document.querySelector('#donationJournalReaderTitle')?.textContent.trim());
      assert.equal(requested.filter(name => deferredSupport.test(name)).length, 3, 'support module and two QR images load together');
      await page.keyboard.press('Escape');
      await page.locator('#donationOverlay.visible').waitFor({ state: 'hidden' });
      await page.locator('.app .home-v2-support-top').click();
      await page.locator('#donationOverlay.visible').waitFor();
      assert.equal(await page.locator('#donationOverlay').count(), 1, 'support reuses its mounted page');
      assert.equal(requested.filter(name => deferredSupport.test(name)).length, 3, 'support resources are reused');
      await page.keyboard.press('Escape');
      await page.locator('#donationOverlay.visible').waitFor({ state: 'hidden' });
      await settle(page);
      // Synthetic input only. Do not convert the ID to Number in the fixture.
      const claims = '{"loginid":393012345678906098,"items":[-9007199254740993,"00042"]}';
      const token = `e30.${Buffer.from(claims).toString('base64url')}.`;
      await page.locator('.audio-list-item[data-tool="jwt"]').evaluate(node => node.click());
      const toolbox = page.locator('#developerToolboxOverlay.visible');
      await toolbox.locator('[data-dev-input]').fill(token);
      await page.waitForFunction(() => document.querySelector('[data-jwt-payload]')?.textContent.includes('loginid'));
      assert.equal((await toolbox.locator('[data-jwt-payload]').textContent()).replace(/\s/g, ''), claims);
      await toolbox.locator('[data-dev-close]').click();
      await toolbox.waitFor({ state: 'hidden' });
      await settle(page);
      // Feature rules must arrive with the tool, after startup and launcher setup.
      for (const [tool, overlay, rule] of [
        ['ppt-compress', '#pptCompressOverlay', '.pdf-merge-v2 .ppt-file-workspace'],
        ['bg-removal', '#bgRemovalOverlay', '.bg-removal-overlay.visible'],
        ['document-compare', '#documentWorkbenchOverlay', '.workbench-sheet .wb-document-inputs']
      ]) {
        assert.equal(await hasStyleRule(page, rule), false, `${tool} CSS is absent before opening`);
        await page.keyboard.press('Control+k');
        await page.locator('#quickLauncherOverlay.visible').waitFor();
        await page.locator('[data-launcher-query]').fill(tool);
        await page.locator(`[data-launcher-tool="${tool}"]`).click();
        await page.locator(`${overlay}.visible`).waitFor();
        assert.equal(await hasStyleRule(page, rule), true, `${tool} CSS is loaded when visible`);
        await settle(page);
        await page.keyboard.press('Escape');
        await page.locator(`${overlay}.visible`).waitFor({ state: 'hidden' });
        await settle(page);
      }
      // Real File handoff through the production launcher into the existing image queue.
      await page.keyboard.press('Control+k');await page.locator('#quickLauncherOverlay.visible').waitFor();
      await page.evaluate(()=>{const dt=new DataTransfer();dt.items.add(new File([new Uint8Array([1,2,3])],'handoff.png',{type:'image/png'}));document.querySelector('#quickLauncherOverlay').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}));});
      await page.locator('[data-launcher-tool="image-convert"]').click();
      await page.waitForFunction(()=>[...document.querySelectorAll('[id*="imageConvert"],[data-image-batch-files]')].some(node=>node.textContent.includes('handoff.png')));
      await settle(page);
      await page.screenshot({path:path.join(output,'launcher-image-handoff.png')});
      await page.keyboard.press('Control+k');await page.locator('#quickLauncherOverlay.visible').waitFor();
      await page.locator('[data-launcher-query]').fill('hash-crypto');await page.locator('[data-launcher-tool="hash-crypto"]').click();
      await page.locator('#cryptoToolOverlay.visible').waitFor();
      assert(!/[\u4e00-\u9fff]/.test(await page.locator('#cryptoToolOverlay').innerText()),'production crypto starts in English');
      await settle(page);
      await page.screenshot({path:path.join(output,'crypto-production-en.png')});
    }
    assert.equal(errors.length,0,`${mode} feature errors: ${errors}`);
    await page.screenshot({path:path.join(output,`startup-${mode}.png`)});await context.close();
  }
  const fallbackPage = await browser.newPage();
  await fallbackPage.route('**/assets/en-*.js', route => route.abort());
  await fallbackPage.addInitScript(() => localStorage.setItem('toolknit-lang', 'en'));
  await fallbackPage.goto(production.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
  await ready(fallbackPage);
  assert.equal(await fallbackPage.locator('html').getAttribute('lang'), 'zh-CN', 'failed locale assets fall back at startup');
  await fallbackPage.close();
  const page=await browser.newPage({viewport:{width:1440,height:900}});page.on('pageerror',error=>report.errors.push(error.message));
  await page.goto(`${dev.resolvedUrls.local[0]}scripts/fixtures/enhancements-browser.html`);await page.waitForFunction(()=>window.enhancements);
  await page.evaluate(async()=>{await enhancements.setLang('en');enhancements.workspace.open('task-center');window.testTask=enhancements.center.begin({label:'Stable row',cancel:()=>{}});});
  await page.locator('.productivity-task').waitFor();
  await page.evaluate(()=>{window.savedRow=document.querySelector('.productivity-task');savedRow.querySelector('button').focus();testTask.progress(42,'Processing');enhancements.center.flush();});
  assert(await page.evaluate(()=>savedRow===document.querySelector('.productivity-task')&&savedRow.contains(document.activeElement)),'progress preserves row nodes and keyboard focus');
  await page.evaluate(()=>{enhancements.workspace.close();window.mutations=0;window.observer=new MutationObserver(records=>window.mutations+=records.length);observer.observe(document.querySelector('[data-task-rows]'),{childList:true,subtree:true,characterData:true,attributes:true});testTask.progress(60,'Hidden progress');enhancements.center.flush();});
  await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>window.mutations),0,'hidden task center does no row work');
  await page.evaluate(()=>{observer.disconnect();testTask.finish();enhancements.workspace.open('tool-workflows');});
  assert.equal(await page.locator('[name="preset"] option').count(),4);
  await page.locator('[name="preset"]').selectOption('grayscale-pdf');assert(await page.locator('[name="grayscale"]').isChecked());
  const png=await sharp({create:{width:64,height:48,channels:3,background:'#d73721'}}).png().toBuffer();
  await page.locator('[data-flow-input]').setInputFiles({name:'color.png',mimeType:'image/png',buffer:png});
  const download=page.waitForEvent('download');await page.locator('[data-action="run-flow"]').click();
  const pdfPath=path.join(output,'grayscale-workflow.pdf');await (await download).saveAs(pdfPath);
  const pdf=await PDFDocument.load(await readFile(pdfPath));
  const resources=pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  const embedded=pdf.context.lookup(resources.get(resources.keys()[0]));assert(embedded instanceof PDFRawStream);
  const pixels=await sharp(embedded.contents).removeAlpha().raw().toBuffer();
  for(let i=0;i<pixels.length;i+=3)assert(Math.max(pixels[i],pixels[i+1],pixels[i+2])-Math.min(pixels[i],pixels[i+1],pixels[i+2])<=2,'exported image pixels are grayscale');
  await page.screenshot({path:path.join(output,'workflow-new-presets.png')});
  await page.evaluate(()=>{enhancements.workspace.close();enhancements.cryptoTool.open();});
  const crypto=page.locator('#cryptoToolOverlay');
  for(const id of ['md2','md4','md5','sha','sm3','blake','file-hash','hmac-md5','aes','des','3des','sm4','rc4','chacha20','trivium','rsa','sm2']){
    await crypto.locator(`[data-crypto-tool="${id}"]`).click();
    const visible=await crypto.innerText();
    assert(!/[\u4e00-\u9fff]/.test(visible),`English crypto copy in ${id}: ${visible.match(/[^\n]*[\u4e00-\u9fff][^\n]*/g)?.join(' | ')}`);
  }
  await crypto.locator('[data-crypto-tool="aes"]').click();
  await crypto.locator('[data-crypto-input]').fill('密钥 is user text');await crypto.locator('[data-crypto-key]').fill('secret');
  await page.evaluate(()=>{window.originalInput=document.querySelector('[data-crypto-input]');return enhancements.setLang('zh');});
  assert.equal(await crypto.locator('[data-crypto-input]').inputValue(),'密钥 is user text');assert.equal(await crypto.locator('[data-crypto-key]').inputValue(),'secret');
  await page.evaluate(()=>enhancements.setLang('en'));
  assert(await page.evaluate(()=>originalInput===document.querySelector('[data-crypto-input]')));
  await crypto.locator('[data-run]').click();await page.waitForFunction(()=>/Operation failed:/.test(window.lastMessage||''));
  assert(!/[\u4e00-\u9fff]/.test(await page.evaluate(()=>window.lastMessage)));
  for(const theme of ['light','dark']){
    await page.evaluate(theme=>enhancements.setTheme(theme),theme);
    await crypto.locator('.crypto-workspace').evaluate(node=>node.scrollTop=0);
    await page.screenshot({path:path.join(output,`crypto-aes-${theme}.png`)});
  }
  await page.setViewportSize({width:1100,height:760});await crypto.locator('[data-crypto-tool="rsa"]').click();
  await crypto.locator('.crypto-workspace').evaluate(node=>node.scrollTop=0);
  await page.screenshot({path:path.join(output,'crypto-rsa-en.png')});
  assert.equal(report.errors.length,0,report.errors.join('\n'));
  report.runtime=['task row reuse and focus','hidden task center','real grayscale PDF export pixels','new workflow presets','17 crypto modules in English','locale changes preserve secret fields','localized worker error','production launcher File handoff','production crypto English','feature CSS loaded when opening PPT, background removal and document workbench','deferred help template, localized search and return to Settings','deferred support journal and both QR images, no duplicate loading'];
  const html=await readFile(path.join(dist,'index.html'),'utf8');
  const assets=[...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"?]+\.(?:js|css))"/g)].map(match=>match[1]))];
  report.directAssets={count:assets.length,bytes:(await Promise.all(assets.map(file=>stat(path.join(dist,file.slice(1)))))).reduce((sum,item)=>sum+item.size,0)};
  console.log(JSON.stringify(report,null,2));
}catch(error){report.failure=error.stack||String(error);await captureBrowserFailure(browser,output,error);throw error;}
finally{await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));await browser.close();await dev.close();await new Promise(resolve=>production.httpServer.close(resolve));}
