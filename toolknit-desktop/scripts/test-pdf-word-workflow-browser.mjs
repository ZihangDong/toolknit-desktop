import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { preview } from 'vite';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import JSZip from 'jszip';
import { createCanvas } from '@napi-rs/canvas';
const require = createRequire(process.env.TOOLKNIT_TEST_MODULES ? path.join(process.env.TOOLKNIT_TEST_MODULES, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const runs = path.resolve('tmp/test-runs');
await mkdir(runs, { recursive: true });
const out = await mkdtemp(path.join(runs, 'pdf-word-workflow-browser-'));
const pdf = await PDFDocument.create(), regular = await pdf.embedFont(StandardFonts.Helvetica), italic = await pdf.embedFont(StandardFonts.TimesRomanItalic);
for (let i = 1; i <= 4; i++) { const p = pdf.addPage([595,842]); p.drawText('Page '+i+' alpha', { x:50,y:760,size:12,font:regular }); p.drawText('italic sample', { x:170,y:760,size:12,font:italic,color:rgb(.8,0,0) }); p.drawText('Keep this paragraph', { x:50,y:680,size:12,font:regular }); }
const picture=createCanvas(80,50),paint=picture.getContext('2d');paint.fillStyle='#347cb4';paint.fillRect(0,0,80,50);paint.fillStyle='#ffc56e';paint.fillRect(15,10,30,30);
const image=await pdf.embedPng(picture.toBuffer('image/png'));pdf.getPage(0).drawImage(image,{x:50,y:510,width:90,height:55});
for(const x of [50,170,290])pdf.getPage(0).drawLine({start:{x,y:390},end:{x,y:470},thickness:.5});
for(const y of [390,430,470])pdf.getPage(0).drawLine({start:{x:50,y},end:{x:290,y},thickness:.5});
for(const [text,x,y] of [['Cell A',55,450],['Cell B',175,450],['Cell C',55,410],['Cell D',175,410]])pdf.getPage(0).drawText(text,{x,y,size:10,font:regular});
const input = { name:'workflow.pdf', mimeType:'application/pdf', buffer:Buffer.from(await pdf.save()) };
const shortPdf = await PDFDocument.create();
shortPdf.addPage().drawText('Short document page one');
shortPdf.addPage().drawText('Short document page two');
const shortInput = { name:'short.pdf', mimeType:'application/pdf', buffer:Buffer.from(await shortPdf.save()) };
const one = await PDFDocument.create();one.addPage([300,400]).drawText('Single page local conversion');
const singleInput={name:'single.pdf',mimeType:'application/pdf',buffer:Buffer.from(await one.save())};
const security=JSON.parse(await readFile('scripts/fixtures/pdf-word-security.json','utf8'));
const dist = process.env.TOOLKNIT_TEST_DIST || 'dist';
const manifest = JSON.parse(await readFile(path.join(dist,'.vite','manifest.json'),'utf8'));
const server = await preview({ configFile:false,logLevel:'error',
  build:{outDir:dist},preview:{host:'127.0.0.1',port:0,open:false} });
const url = 'http://127.0.0.1:'+server.httpServer.address().port+'/', browser = await chromium.launch({ channel:'msedge',headless:true });
  const errors = [], requests = [];
try {
  const context = await browser.newContext({ viewport:{width:1380,height:900},acceptDownloads:true });
  await context.route('**/*', route => { const request=route.request(); if(new URL(request.url()).origin===new URL(url).origin)return route.continue(); if(request.method()==='POST')requests.push(request.url()); return route.fulfill({contentType:'application/json',body:'{}'}); });
  await context.addInitScript(() => {
    localStorage.setItem('toolknit-lang','zh'); localStorage.setItem('toolknit.theme.v3','light');
    const Native=Worker; window.__workers=new Set(); window.__finished=[];
    const NativeObserver = IntersectionObserver;
    window.__selectorObservers = [];
    window.IntersectionObserver = class extends NativeObserver {
      constructor(callback, options) {
        super(callback, options);
        if (options?.root?.closest('#pdfWordSelector')) {
          window.__selectorObservers.push(entries => callback(entries, this));
        }
      }
    };
    window.Worker=class extends Native {
      constructor(...args) {
        super(...args);window.__workers.add(this);
        this.addEventListener('message',({data})=>{if(data.result?.schemaVersion&&data.result.pages)window.__scene=data.result;});
      }
      terminate(){window.__workers.delete(this);return super.terminate();}
      postMessage(data,...args){
        if(data.type==='finish') {
          window.__finished.push(structuredClone(data.document));
          if(window.__holdFinish) { window.__heldFinish = true; return; }
        }
        return super.postMessage(data,...args);
      }
    };
  });
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',error=>errors.push(error.message));await page.goto(url);
  const openConverter = async () => {
    await page.locator('[data-tool="pdf-to-word"]').first().evaluate(node=>node.click());
    await page.waitForSelector('#pdfWordOverlay.visible');
  };
  await openConverter();
  const pickButton = page.locator('#pdfWordEmptyPick');
  const fileInput = page.locator('#pdfWordFileInput');
  const cancelledChooser = page.waitForEvent('filechooser');
  await pickButton.click();
  assert.equal((await cancelledChooser).isMultiple(), false);
  assert(await pickButton.isDisabled(), 'the picker owns the import button until it settles');
  await fileInput.dispatchEvent('cancel');
  assert(await pickButton.isEnabled(), 'cancel restores the import button');
  assert(await pickButton.evaluate(button => button === document.activeElement), 'cancel restores focus');

  await fileInput.evaluate(element => {
    element.showPicker = () => { throw new DOMException('Test picker failure', 'NotAllowedError'); };
  });
  await pickButton.click();
  assert.match(await page.locator('#pdfWordStatus').innerText(), /无法打开文件选择窗口/);
  assert(await pickButton.isEnabled(), 'a picker failure allows an immediate retry');
  await fileInput.evaluate(element => { delete element.showPicker; });
  const retriedChooser = page.waitForEvent('filechooser');
  await pickButton.click();
  await (await retriedChooser).setFiles(input);
  await page.waitForSelector('#pdfWordPagesOverlay.visible');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#pdfWordPagesOverlay.visible', {state:'hidden'});
  assert(await pickButton.isEnabled(), 'a second import is available after choosing a PDF and returning');

  const abandonedChooser = page.waitForEvent('filechooser');
  await pickButton.click();
  const retiredInput = (await abandonedChooser).element();
  await page.keyboard.press('Escape');
  await page.waitForSelector('#pdfWordOverlay.visible', {state:'hidden'});
  await openConverter();
  assert(await pickButton.isEnabled(), 'reopening works even if the old picker has not sent a result');
  const currentChooser = page.waitForEvent('filechooser');
  await pickButton.click();
  const currentPicker = await currentChooser;
  await retiredInput.evaluate(element => {
    element.dispatchEvent(new Event('cancel', {bubbles:true}));
    const transfer = new DataTransfer();
    transfer.items.add(new File(['old picker result'], 'old.pdf', {type:'application/pdf'}));
    element.files = transfer.files;
    element.dispatchEvent(new Event('change', {bubbles:true}));
  });
  assert(await pickButton.isDisabled(), 'late events from the retired input cannot settle the current picker');
  assert.equal(await page.locator('#pdfWordProgressOverlay.visible').count(),0);
  await currentPicker.setFiles(input);
  await page.waitForSelector('#pdfWordPagesOverlay.visible');
  await page.keyboard.press('Escape');

  const load=async()=>{await page.locator('#pdfWordFileInput').setInputFiles(input);await page.waitForSelector('#pdfWordPagesOverlay.visible');};
  await load();await page.locator('#pdfWordSelectPages').click();await page.waitForSelector('#pdfWordSelector.visible');
  assert(await page.locator('#pdfWordSelectConfirm').isDisabled());
  assert.equal(await page.locator('#pdfWordSelector .is-selected').count(),0);
  await page.locator('#pdfWordSelectRange').fill('1-2');await page.locator('#pdfWordSelectForm').evaluate(form=>form.requestSubmit());
  assert.equal(await page.locator('#pdfWordSelectRange').inputValue(),'');
  await page.locator('#pdfWordSelectRange').fill('4');await page.locator('#pdfWordSelectForm').evaluate(form=>form.requestSubmit());
  assert.equal(await page.locator('#pdfWordSelector .is-selected').count(),3);
  await page.locator('#pdfWordSelectRange').fill('9-10');await page.locator('#pdfWordSelectForm').evaluate(form=>form.requestSubmit());
  assert.equal(await page.locator('#pdfWordSelector .is-selected').count(),3,'invalid range never changes selection');
  const settlePaint=()=>page.evaluate(async()=>{await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    await Promise.allSettled(document.getAnimations().filter(animation=>Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation=>animation.finished));});
  for(const theme of ['light','dark']) {
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);await settlePaint();
    const contrast=await page.locator('#pdfWordSelector [data-wb-zoom="fit"]').evaluate(node=>{
      const rgba=value=>{const n=value.match(/[\d.]+/g).map(Number);return [...n.slice(0,3),n[3]??1];};
      const over=(paint,base)=>paint.slice(0,3).map((channel,i)=>channel*paint[3]+base[i]*(1-paint[3]));
      const chain=[];for(let current=node;current;current=current.parentElement)chain.unshift(current);
      const bg=chain.reduce((color,current)=>over(rgba(getComputedStyle(current).backgroundColor),color),[255,255,255]);
      const fg=over(rgba(getComputedStyle(node).color),bg);
      const luminance=color=>color.map(channel=>channel/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
      const a=luminance(bg),b=luminance(fg);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    });
    assert(contrast>=4.5,`${theme} selector zoom label keeps readable contrast after theme transition`);
    await page.screenshot({path:path.join(out,'selector-'+theme+'.png')});
  }
  const confirmButton = page.locator('#pdfWordSelectConfirm');
  for (const viewport of [{width:1100,height:900}, {width:1100,height:480}, {width:720,height:480}]) {
    await page.setViewportSize(viewport);
    await settlePaint();
    const fit = await confirmButton.evaluate(button => {
      const {top, bottom, left, right, width, height} = button.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight && left >= 0 && right <= innerWidth &&
        button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    });
    assert(fit, `selection confirm remains visible and unobstructed at ${viewport.width} × ${viewport.height}`);
  }
  await page.setViewportSize({width:1380,height:900});
  const geometry=await page.evaluate(()=>{const r=s=>document.querySelector(s).getBoundingClientRect();return {preview:r('#pdfWordSelector .pdf-editor-preview').x,pages:r('#pdfWordSelector .pdf-editor-page-sidebar').x};});assert(geometry.preview<geometry.pages);
  const oldTile = await page.locator('#pdfWordSelector .pdf-editor-tile').last().elementHandle();
  await page.locator('#pdfWordSelector .settings-back').click();assert.equal(await page.locator('#pdfWordSelector.visible').count(),0);assert(await page.locator('#pdfWordEmptyPick').isEnabled());
  await fileInput.setInputFiles(shortInput);
  await page.waitForSelector('#pdfWordPagesOverlay.visible');
  await page.locator('#pdfWordSelectPages').click();
  assert.equal(await page.locator('#pdfWordSelector .pdf-editor-tile').count(),2);
  await page.waitForFunction(() => document.querySelectorAll('#pdfWordSelector .pdf-editor-tile-frame.is-ready').length === 2);
  assert.equal(await oldTile.evaluate(tile => {
    window.__selectorObservers[0]([{target:tile,isIntersecting:true}]);
    return tile.classList.contains('has-error');
  }), false, 'a queued thumbnail event cannot operate on a newer document');
  await oldTile.dispose();
  await page.locator('#pdfWordSelector .settings-back').click();
  await load();await page.locator('#pdfWordSelectPages').click();
  await page.locator('#pdfWordSelectAll').click();assert.equal(await page.locator('#pdfWordSelector .is-selected').count(),4);
  await page.locator('#pdfWordSelectInvert').click();assert.equal(await page.locator('#pdfWordSelector .is-selected').count(),0);
  await page.setViewportSize({width:720,height:480});
  await page.locator('#pdfWordSelectRange').fill('1,4');
  await page.locator('#pdfWordSelectForm button[type="submit"]').click();
  assert.equal(await page.locator('#pdfWordSelector .is-selected').count(),2);
  const selectedDownload=page.waitForEvent('download');await confirmButton.click();await page.waitForSelector('#pdfWordSuccessOverlay.visible');await(await selectedDownload).saveAs(path.join(out,'selected.docx'));
  assert.deepEqual(await page.evaluate(()=>window.__finished.at(-1).pages.map(p=>p.number)),[1,4]);
  await page.setViewportSize({width:1380,height:900});
  await page.locator('#pdfWordSuccessOk').click();assert(await page.locator('#pdfWordEmptyPick').isEnabled());
  await load();
  const abandonedDownload = page.waitForEvent('download');
  await page.locator('#pdfWordAllPages').click();
  await page.waitForSelector('#pdfWordSuccessOverlay.visible');
  await abandonedDownload;
  const targetUrl = url + manifest['src/features/pdf-editor/tool.js'].file;
  let releaseTarget;
  const targetBlocked = new Promise(resolve => { releaseTarget = resolve; });
  await page.route(targetUrl, async route => { await targetBlocked; await route.continue(); }, {times:1});
  const targetRequested = page.waitForRequest(targetUrl);
  await page.locator('#pdfWordEditDocument').click();
  await targetRequested;
  try {
    await page.keyboard.press('Escape');
    await page.waitForSelector('#pdfWordOverlay.visible', {state:'hidden'});
  } finally {
    releaseTarget();
  }
  await page.waitForFunction(()=>window.__workers.size===0 || document.querySelector('#wordDocumentOverlay.visible'));
  assert.equal(await page.locator('#wordDocumentOverlay.visible, #pdfEditorOverlay.visible').count(),0,'a source closed during target load cannot activate the editor');
  await openConverter();
  await load();const fullDownload=page.waitForEvent('download');await page.locator('#pdfWordAllPages').click();await page.waitForSelector('#pdfWordSuccessOverlay.visible');await(await fullDownload).saveAs(path.join(out,'all.docx'));
  await page.locator('#pdfWordEditDocument').click();await page.waitForSelector('#wordDocumentOverlay.visible');await page.waitForFunction(()=>document.querySelector('#wordDocumentOverlay [data-wb-canvas]').width>0);
  assert.equal(await page.locator('#pdfWordOverlay.visible').count(),0);assert.equal(await page.locator('#pdfEditorOverlay.visible').count(),0);
  const cellKey=await page.evaluate(()=>{const table=window.__scene.pages[0].blocks.find(block=>block.type==='table');return table&&'1/'+table.cells[0].blocks[0].id;});
  assert(cellKey,'fixture retains a native editable table');
  await page.locator('#wordDocumentRegions [data-key='+JSON.stringify(cellKey)+']').click();assert(await page.locator('#wordDocumentEdit').isVisible());assert(await page.locator('#wordDocumentReplace').isHidden(),'table text is selectable without deleting the table');
  const imageRegion=page.locator('#wordDocumentRegions [data-type="image"]').first(),imageCount=await page.locator('#wordDocumentRegions [data-type="image"]').count();
  await imageRegion.click();assert(await page.locator('#wordDocumentReplace').isVisible());await page.locator('#wordDocumentDelete').click();
  assert.equal(await page.locator('#wordDocumentRegions [data-type="image"]').count(),imageCount-1);await page.locator('#wordDocumentUndo').click();
  await imageRegion.click();await page.locator('#wordDocumentImageInput').setInputFiles({name:'replacement.png',mimeType:'image/png',buffer:picture.toBuffer('image/png')});
  await page.waitForFunction(()=>!document.querySelector('#wordDocumentReplace').disabled);
  assert(await page.locator('#wordDocumentUndo').isEnabled());await page.locator('#wordDocumentUndo').click();
  await page.locator('#wordDocumentRedo').click();
  assert(await page.locator('#wordDocumentReplace').isVisible(), 'redo restores the replaced image selection');
  await page.locator('#wordDocumentUndo').click();
  await page.locator('#wordDocumentImageInput').setInputFiles({name:'retry.png',mimeType:'image/png',buffer:picture.toBuffer('image/png')});
  await page.waitForFunction(()=>!document.querySelector('#wordDocumentReplace').disabled);
  assert(await page.locator('#wordDocumentRedo').isDisabled(), 'another replacement discards the old redo branch');
  await page.locator('#wordDocumentUndo').click();
  const region=page.locator('#wordDocumentRegions .pdf-word-region[data-type="text"]').first();await region.click();
  const regionBox=await region.boundingBox(),widthBefore=await page.locator('#wordDocumentOverlay [data-wb-canvas]').evaluate(c=>c.style.width);
  const regionHandle=await region.elementHandle();
  await page.mouse.move(regionBox.x+regionBox.width/2,regionBox.y+regionBox.height/2);await page.mouse.wheel(0,-90);
  await page.waitForFunction(width=>document.querySelector('#wordDocumentOverlay [data-wb-canvas]').style.width!==width,widthBefore);
  await page.waitForTimeout(250);
  assert(await regionHandle.evaluate(node=>node.isConnected),'zoom keeps live editing targets and their focus owner');await regionHandle.dispose();
  const before=await page.locator('#wordDocumentOverlay [data-wb-canvas]').evaluate(c=>c.toDataURL());await page.locator('#wordDocumentEdit').click();
  const text=await page.locator('#wordDocumentEditText').inputValue();await page.locator('#wordDocumentEditForm').evaluate(f=>f.requestSubmit());
  await page.waitForSelector('#wordDocumentEditOverlay.visible',{state:'hidden'});assert(await page.locator('#wordDocumentUndo').isDisabled());
  assert.equal(await page.locator('#wordDocumentOverlay [data-wb-canvas]').evaluate(c=>c.toDataURL()),before,'no-op save leaves every pixel unchanged');
  await region.click();await page.locator('#wordDocumentEdit').click();await page.locator('#wordDocumentEditText').fill(text+'123');await page.locator('#wordDocumentEditForm').evaluate(f=>f.requestSubmit());
  await page.waitForSelector('#wordDocumentEditOverlay.visible',{state:'hidden'});assert.equal(await page.locator('#wordDocumentEditError').innerText(),'');
  assert(await page.locator('#wordDocumentUndo').isEnabled());await page.locator('#wordDocumentUndo').click();assert(await page.locator('#wordDocumentRedo').isEnabled());await page.locator('#wordDocumentRedo').click();
  const exportDownload=page.waitForEvent('download');await page.locator('#wordDocumentExport').click();await(await exportDownload).saveAs(path.join(out,'edited.docx'));await page.waitForSelector('#wordDocumentSuccessOverlay.visible');
  const edited=await page.evaluate(()=>window.__finished.at(-1)),initial=await page.evaluate(()=>window.__scene);
  for(let i=1;i<initial.pages.length;i++)assert.deepEqual(edited.pages[i],initial.pages[i],'untouched pages retain exact scene data');
  const xml=await(await JSZip.loadAsync(await readFile(path.join(out,'edited.docx')))).file('word/document.xml').async('string');assert(xml.includes('123'));
  await page.locator('#wordDocumentSuccessOk').click();
  await page.evaluate(()=>{window.__holdFinish=true;});
  await page.locator('#wordDocumentExport').click();
  await page.waitForFunction(()=>window.__heldFinish);
  await page.locator('#wordDocumentCancel').click();
  await page.locator('#wordDocumentOverlay .settings-back').click();
  await page.waitForSelector('#pdfWordOverlay.visible');
  await page.evaluate(()=>{window.__holdFinish=false;});
  await load();
  const nextDocumentDownload = page.waitForEvent('download');
  await page.locator('#pdfWordAllPages').click();
  await page.waitForSelector('#pdfWordSuccessOverlay.visible');
  await nextDocumentDownload;
  await page.locator('#pdfWordEditDocument').click();
  await page.waitForSelector('#wordDocumentOverlay.visible');
  assert(await page.locator('#wordDocumentExport').isEnabled(),'closing a cancelled export releases the next document export button');
  await imageRegion.click();
  await page.evaluate(() => {
    const nativeArrayBuffer = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.name !== 'delayed-replacement.png') return nativeArrayBuffer.call(this);
      return new Promise(resolve => {
        window.__finishImageRead = () => resolve(nativeArrayBuffer.call(this));
      });
    };
  });
  await page.locator('#wordDocumentImageInput').setInputFiles({name:'delayed-replacement.png',mimeType:'image/png',buffer:picture.toBuffer('image/png')});
  await page.waitForFunction(()=>window.__finishImageRead);
  assert(await page.locator('#wordDocumentReplace').isDisabled());
  await page.locator('#wordDocumentOverlay .settings-back').click();
  await page.waitForSelector('#pdfWordOverlay.visible');
  await load();
  const replacementDownload = page.waitForEvent('download');
  await page.locator('#pdfWordAllPages').click();
  await page.waitForSelector('#pdfWordSuccessOverlay.visible');
  await replacementDownload;
  await page.locator('#pdfWordEditDocument').click();
  await page.waitForSelector('#wordDocumentOverlay.visible');
  await imageRegion.click();
  assert(await page.locator('#wordDocumentReplace').isEnabled(), 'a pending image read cannot disable replacement in a new document');
  await page.evaluate(()=>window.__finishImageRead());
  assert(await page.locator('#wordDocumentUndo').isDisabled(), 'decoding a retired image cannot edit a new document');
  await page.locator('#wordDocumentOverlay .settings-back').click();
  await page.waitForSelector('#pdfWordOverlay.visible');
  await page.evaluate(()=>document.documentElement.dataset.theme='light');await settlePaint();await page.screenshot({path:path.join(out,'converter-light.png')});
  await page.locator('#pdfWordFileInput').setInputFiles({name:'bad.pdf',mimeType:'application/pdf',buffer:Buffer.from('not a PDF')});await page.waitForFunction(()=>document.querySelector('#pdfWordStatus').classList.contains('is-error'));assert(await page.locator('#pdfWordEmptyPick').isEnabled());
  const securityInput=kind=>({name:kind+'.pdf',mimeType:'application/pdf',buffer:Buffer.from(security[kind],'base64')});
  await page.locator('#pdfWordFileInput').setInputFiles(securityInput('password'));await page.waitForSelector('#pdfWordPasswordOverlay.visible');
  const passwordHint=await page.locator('#pdfWordPasswordHint').innerText();
  await page.locator('#pdfWordPassword').fill('incorrect-fixture');await page.locator('#pdfWordPasswordForm').evaluate(f=>f.requestSubmit());
  await page.waitForFunction(hint=>document.querySelector('#pdfWordPasswordHint').textContent!==hint,passwordHint);
  await page.locator('#pdfWordPassword').fill('toolknit-fixture-only');await page.locator('#pdfWordPasswordForm').evaluate(f=>f.requestSubmit());
  await page.waitForSelector('#pdfWordPagesOverlay.visible');await page.keyboard.press('Escape');
  await page.waitForSelector('#pdfWordPagesOverlay.visible',{state:'hidden'});assert(await page.locator('#pdfWordEmptyPick').isEnabled());
  await page.locator('#pdfWordFileInput').setInputFiles(securityInput('restricted'));
  await page.waitForFunction(()=>document.querySelector('#pdfWordStatus').classList.contains('is-error'));
  assert((await page.locator('#pdfWordStatus').innerText()).includes('复制'));
  await page.locator('#pdfWordFileInput').setInputFiles(securityInput('password'));await page.waitForSelector('#pdfWordPasswordOverlay.visible');
  await page.locator('#pdfWordPasswordCancel').click();assert(await page.locator('#pdfWordEmptyPick').isEnabled());
  for(let i=0;i<2;i++){
    await load();await page.locator('#pdfWordAllPages').click();await page.waitForSelector('#pdfWordProgressOverlay.visible');
    await page.locator('#pdfWordCancel').click();await page.waitForTimeout(150);
    assert.equal(await page.locator('#pdfWordSuccessOverlay.visible').count(),0,'cancelled work cannot publish a late result');
    assert(await page.locator('#pdfWordEmptyPick').isEnabled());
  }
  const direct=page.waitForEvent('download');await page.locator('#pdfWordFileInput').setInputFiles(singleInput);
  await(await direct).saveAs(path.join(out,'single.docx'));await page.waitForSelector('#pdfWordSuccessOverlay.visible');
  assert.equal(await page.locator('#pdfWordPagesOverlay.visible').count(),0,'one page converts directly');
  await page.locator('#pdfWordSuccessOk').click();
  await page.waitForFunction(()=>window.__workers.size===0);
  assert.equal(await page.evaluate(()=>!!document.activeElement?.closest('[inert]')),false,'reset never leaves focus inside an inactive dialog');
  const finished = await page.evaluate(() => window.__finished.length);
  await page.locator('#pdfWordEditFirst').check();
  await load(); await page.locator('#pdfWordAllPages').click();
  const objects = page.locator('#wordDocumentObjects');
  await page.waitForSelector('#wordDocumentRegions [data-type=text]');
  assert.equal(await page.evaluate(() => window.__finished.length), finished, 'editing first must not publish a file');
  const target = await objects.locator('option').evaluateAll(options => options.find(o => o.textContent.includes('Page 1 alpha')).value);
  const pictureKey = await page.locator('#wordDocumentRegions [data-type=image]').first().getAttribute('data-key');
  await objects.selectOption(target);
  const selectedRegion = page.locator('#wordDocumentRegions [aria-pressed=true]');
  await page.locator('#wordDocumentMove').click();
  assert(await page.locator('#wordDocumentUndo').isDisabled(), 'applying displayed coordinates is a no-op');
  const initialX = Number(await page.locator('#wordDocumentX').inputValue());
  await selectedRegion.click();
  await page.locator('#wordDocumentOverlay [data-wb-zoom="fit"]').click();
  await page.keyboard.press('ArrowRight');
  assert(Math.abs(Number(await page.locator('#wordDocumentX').inputValue()) - initialX - 1) < .01);
  await page.keyboard.press('Shift+ArrowRight');
  assert(Math.abs(Number(await page.locator('#wordDocumentX').inputValue()) - initialX - 11) < .01);
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  assert(await page.locator('#wordDocumentReset').isDisabled(), 'moving back to the original point restores the paragraph');
  await page.locator('#wordDocumentX').focus();
  await page.keyboard.press('ArrowRight');
  assert(await page.locator('#wordDocumentReset').isDisabled(), 'arrow keys in the coordinate fields move the caret only');
  const regionStart = await selectedRegion.boundingBox();
  const fromX = regionStart.x + regionStart.width / 2, fromY = regionStart.y + regionStart.height / 2;
  await page.mouse.move(fromX, fromY); await page.mouse.down();
  await page.mouse.move(fromX + 10, fromY + 18, { steps: 3 }); await page.keyboard.press('Escape'); await page.mouse.up();
  assert(await page.locator('#wordDocumentReset').isDisabled(), 'Escape cancels a drag without moving the text');
  assert.equal(await selectedRegion.locator('canvas').count(), 0);
  await page.mouse.move(fromX, fromY); await page.mouse.down();
  await page.mouse.move(fromX + 14, fromY + 22, { steps: 3 });
  await page.evaluate(() => document.querySelector('#wordDocumentOverlay [data-wb-zoom="fit"]').click());
  assert(await selectedRegion.evaluate(node => node.classList.contains('is-moving')), 'repainting keeps the drag preview active');
  assert(Math.abs((await selectedRegion.boundingBox()).x - regionStart.x - 14) < 1);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.up();
  assert(await page.locator('#wordDocumentReset').isDisabled(), 'losing focus cancels a drag without adding history');
  assert.equal(await selectedRegion.locator('canvas').count(), 0);
  assert(Math.abs((await selectedRegion.boundingBox()).x - regionStart.x) < 1);
  await page.mouse.move(fromX, fromY); await page.mouse.down();
  await page.mouse.move(fromX + 20, fromY + 30, { steps: 4 }); await page.mouse.up();
  const dragged = await selectedRegion.boundingBox();
  assert(Math.abs(dragged.x - regionStart.x - 20) < 1 && Math.abs(dragged.y - regionStart.y - 30) < 1);
  await page.locator('#wordDocumentUndo').click(); assert.equal(await objects.inputValue(), target);
  assert(Math.abs((await selectedRegion.boundingBox()).x - regionStart.x) < 1);
  await page.locator('#wordDocumentRedo').click(); assert.equal(await objects.inputValue(), target);
  await page.locator('#wordDocumentX').fill('60'); await page.locator('#wordDocumentY').fill('290');
  await page.locator('#wordDocumentMove').click();
  await objects.selectOption(pictureKey); await page.locator('#wordDocumentFront').click();
  assert.equal(await objects.locator('option').nth(1).getAttribute('value'), pictureKey);
  await objects.selectOption(target); await page.locator('#wordDocumentX').fill('61');
  await page.locator('#wordDocumentMove').click();
  assert.equal(await objects.locator('option').nth(1).getAttribute('value'), pictureKey, 'a move must not override explicit front order');
  await page.locator('#wordDocumentX').fill('60'); await page.locator('#wordDocumentMove').click();
  await objects.selectOption(target); await page.locator('#wordDocumentFront').click();
  await objects.selectOption(pictureKey); await page.locator('#wordDocumentBackLayer').click();
  await objects.selectOption(target);
  assert.equal(await page.locator('#wordDocumentY').inputValue(), '290');
  const layoutDownload = page.waitForEvent('download');
  await page.locator('#wordDocumentExport').click();
  const layoutFile = path.join(out, 'layers.docx');
  await (await layoutDownload).saveAs(layoutFile);
  const layeredZip = await JSZip.loadAsync(await readFile(layoutFile));
  const layeredXml = await layeredZip.file('word/document.xml').async('string');
  const box = layeredXml.match(/<w:txbxContent>[\s\S]*?<\/w:txbxContent>/)?.[0];
  assert.equal(box?.replace(/<[^>]+>/g, ''), 'Page 1 alpha');
  assert.match(layeredXml, /behindDoc="1"/);
  assert.match(layeredXml, /behindDoc="0"/);
  const overlayText = await page.evaluate(() => window.__finished.at(-1).pages[0].blocks.find(b => b.layer > 0));
  assert.equal(overlayText.rect.x, 60); assert.equal(overlayText.rect.y, 290);
  assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
  await writeFile(path.join(out,'report.json'),JSON.stringify({checks:['file picker cancel and retry','retired picker isolation','empty selection','append ranges','all and invert','invalid range atomicity','readonly geometry','low-height actions','back destroys input','retired thumbnail observer isolation','selected source pages','result reset','structured handoff','close during delayed handoff','native table text hit target','image delete replace undo','hidden action visibility','no-op pixel stability','mixed style edits','undo redo','Word export','export cancel and reopen','image replacement read and reopen','untouched pages','corrupt input recovery','wrong password and retry','copy restriction','password cancel','conversion cancel and reopen','single page direct conversion','worker and focus release'],errors,requests},null,2));
  console.log('PDF Word workflow browser: selection, local conversion, reset, handoff, no-op pixels, editing, history and DOCX export passed.');
} finally {await browser.close();await new Promise(resolve=>server.httpServer.close(resolve));}
