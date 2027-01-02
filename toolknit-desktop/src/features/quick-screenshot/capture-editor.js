import { matchesShortcut } from '../../app/shortcuts.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { createSnapshotHistory } from '../../shared/snapshot-history.js';
import { createAiRequestRuntime } from '../../app/ai-request-runtime.js';
import { tauriCorePromise } from '../../platform/tauri-runtime.js';
import { createLocalTranslationRuntime } from '../../platform/local-translation-runtime.js';
import { createLocalOcrRuntime } from '../../platform/local-ocr-runtime.js';
import { enhanceToolSelect } from '../../tool-custom-select.js';
import { t } from '../../i18n.js';
import { clamp, rectangle, contains, moveRect, handlePoints, resizeRect, resizeAnnotation, windowAt, formatOcrText, ocrLines, fitText, tightenTextAnnotation, isPaintStroke, MAX_ANNOTATIONS, MAX_POINTS, MAX_TOTAL_POINTS, errorKey } from './core.js';
import { translationBlocks, layoutTranslations } from './translation.js';
import { renderEditor, composeScreenshot, createPaintScratch } from './renderer.js';
import { loadCaptureSource, waitForCaptureStage } from './capture-source.js';

export async function createController(services, data) {
  const { runtime, tr, q, notify, showDialog, getContext } = services;
  const scope = createLifecycleScope(), canvas = q('Canvas'), source = q('Desktop');
  const toolbar = q('Toolbar'), toolbarGrip = q('ToolbarGrip');
  const regionMode = data.recordingRegion === true;
  const sampler = document.createElement('canvas'), scratch = createPaintScratch();
  scope.use(()=>{sampler.width=sampler.height=scratch.pixels.width=scratch.pixels.height=scratch.mask.width=scratch.mask.height=1;});
  try {
  const state = { width: data.desktop.bounds.width, height: data.desktop.bounds.height, crop: null, candidate: null, items: [], selected: null, original: false };
  let disposed = false, closing = false, tool = 'select', drag = null, frame = 0, nextId = 0, busy = false, taskRevision = 0, abort = null, pointer = null;
  let canvasBounds, pendingHover, capturedPointer = null, originalPointer = null, originalButton, lastActions;
  let toolbarPosition = null, toolbarDrag = null;
  let zoomStep = 0;
  const strokeWidths = { arrow: 5, other: Number(q('Stroke').value) };
  const zoom = () => 2 ** (zoomStep / 4);
  // Transform both display layers together. Export, OCR and history stay in source pixels.
  function setZoom(step, clientX = innerWidth / 2, clientY = innerHeight / 2) {
    const old = canvas.getBoundingClientRect();
    zoomStep = clamp(step, -8, 8);
    const scale = zoom();
    const offset = (anchor, start, span, size) => {
      const edge = size * (1 - scale);
      return clamp(anchor - (anchor - start) * size * scale / span, Math.min(0, edge), Math.max(0, edge));
    };
    const x = offset(clientX, old.left, old.width, innerWidth);
    const y = offset(clientY, old.top, old.height, innerHeight);
    for (const layer of [source, canvas]) {
      layer.style.transformOrigin = zoomStep ? '0 0' : '';
      layer.style.transform = zoomStep ? `translate(${x}px, ${y}px) scale(${scale})` : '';
    }
    canvasBounds = canvas.getBoundingClientRect();
  }
  scope.use(() => {
    q('Stroke').value = strokeWidths.other;
    for (const layer of [source, canvas]) {
      layer.style.transformOrigin = '';
      layer.style.transform = '';
    }
  });
  let ocrCache = null, activeAiProvider = null;
  const localTranslation = createLocalTranslationRuntime({isTauri: services.isTauri, session: data.session});
  const localOcr = createLocalOcrRuntime({isTauri: services.isTauri, session: data.session});
  let languageSelect;
  function stage(key, vars) { q('Busy').querySelector('[data-i18n]').textContent = tr(key, vars); }
  const snapshot = () => structuredClone({ crop: state.crop, items: state.items });
  const history = createSnapshotHistory({ capture: snapshot, apply(value) { Object.assign(state, structuredClone(value)); state.selected = null; draw(); }, equals: (a, b) => JSON.stringify(a) === JSON.stringify(b), onChange: () => updateActions(), limit: 30, measure: value => JSON.stringify(value).length*2, maxBytes: 8*1024*1024 });
  const requestAi = createAiRequestRuntime({ isTauri: services.isTauri, getConfig: () => getContext().provider,
    getApiKey: async () => (await tauriCorePromise).invoke('load_ai_api_key'), translate: t });
  await loadCaptureSource({source,data,runtime,scope,signal:services.signal,isCurrent:()=>!scope.disposed&&(services.isCurrent?.()??true)});
  services.mark?.('decode');
  if (regionMode) {
    q('Editor').setAttribute('data-recording-region', '');
    q('RegionHint').hidden = false;
    q('RegionActions').hidden = false;
    canvas.setAttribute('data-i18n-aria-label', 'home.screenRecording.regionHint');
    scope.use(() => {
      q('Editor').removeAttribute('data-recording-region');
      q('RegionHint').hidden = true;
      q('RegionActions').hidden = true;
      canvas.setAttribute('data-i18n-aria-label', 'home.quickScreenshot.annotations');
    });
  }
  const sample = sampler.getContext('2d', { willReadFrequently: true });
  let sampled = false;
  function ensureSample() {
    if(sampled)return;
    sampler.width=state.width;sampler.height=state.height;
    sample.drawImage(source,0,0);sampled=true;
  }
  if (!regionMode) {
    languageSelect = enhanceToolSelect(q('Language'));
    scope.use(() => languageSelect?.dispose());
    q('Language').value = 'zh-Hans';
    languageSelect?.refresh();
  }
  function currentPoint(e) { const r = canvasBounds || canvas.getBoundingClientRect(); return { x: clamp((e.clientX-r.left)*state.width/r.width, 0, state.width-1), y: clamp((e.clientY-r.top)*state.height/r.height, 0, state.height-1) }; }
  function physicalScale() { return { x: canvas.width/state.width, y: canvas.height/state.height }; }
  function queueDraw() { if (!frame) frame = requestAnimationFrame(() => {
    frame = 0;if(disposed||closing)return;
    const hover=pendingHover;pendingHover=null;
    if(hover&&!drag&&!busy){const p=currentPoint(hover);pointer=p;if(!state.crop&&!regionMode){state.candidate=windowAt(data.desktop,p);magnify(hover,p);}}
    draw();
  }); }
  function monitorArea(point) {
    const origin = data.desktop.bounds;
    const x = point.x + origin.x, y = point.y + origin.y;
    // The centre of a spanning selection can fall in a gap between displays.
    let area, nearest = Infinity;
    for (const r of data.desktop.monitors ?? []) {
      const distance = Math.hypot(x - clamp(x, r.x, r.x + r.width - 1), y - clamp(y, r.y, r.y + r.height - 1));
      if (distance < nearest) { area = r; nearest = distance; }
    }
    const sx = innerWidth/state.width, sy = innerHeight/state.height;
    return area ? { x: (area.x-origin.x)*sx, y: (area.y-origin.y)*sy, width: area.width*sx, height: area.height*sy } : { x: 0, y: 0, width: innerWidth, height: innerHeight };
  }
  let overlayArea;
  function positionOverlays(area) {
    if (area === overlayArea) return;
    const style = document.body.style;
    for (const key of ['x', 'y', 'width', 'height']) {
      if (area?.[key] === overlayArea?.[key]) continue;
      const name = `--shot-monitor-${key}`;
      if (area) style.setProperty(name, `${area[key]}px`);
      else style.removeProperty(name);
    }
    overlayArea = area;
  }
  scope.use(() => positionOverlays(null));
  function displayCrop() {
    const r = state.crop;
    const sx = canvasBounds.width / state.width, sy = canvasBounds.height / state.height;
    return { x: canvasBounds.left + r.x * sx, y: canvasBounds.top + r.y * sy,
      width: r.width * sx, height: r.height * sy };
  }
  function screenPoint(x, y) {
    return { x: x * state.width / innerWidth, y: y * state.height / innerHeight };
  }
  function cropCenter() {
    const { x, y, width, height } = displayCrop();
    return screenPoint(clamp(x + width / 2, 0, innerWidth - 1), clamp(y + height / 2, 0, innerHeight - 1));
  }
  function positionToolbar(cropArea) {
    const r = displayCrop();
    const area = toolbarPosition ? monitorArea(toolbarPosition.monitorPoint) : (cropArea ?? monitorArea(cropCenter()));
    toolbar.style.maxWidth = `${Math.max(160, area.width - 16)}px`;
    const w = toolbar.offsetWidth, h = toolbar.offsetHeight;
    const below = r.y + r.height + 12;
    const defaultTop = below + h < area.y + area.height ? below : r.y - h - 12;
    const x = clamp(toolbarPosition?.x ?? r.x, area.x + 8, Math.max(area.x + 8, area.x + area.width - w - 8));
    const y = clamp(toolbarPosition?.y ?? defaultTop, area.y + 8, Math.max(area.y + 8, area.y + area.height - h - 8));
    toolbar.style.left = `${x}px`;
    toolbar.style.top = `${y}px`;
    if (toolbarPosition) Object.assign(toolbarPosition, { x, y });
  }
  function positionTools() {
    const r = state.crop; toolbar.hidden = !r;
    if (regionMode) q('RegionHint').hidden = Boolean(r);
    q('Dimensions').hidden = !r;
    if (!r) { positionOverlays(null); return; }
    const view = displayCrop(), area = monitorArea(cropCenter());
    positionOverlays(area);
    positionToolbar(area);
    q('Dimensions').textContent = `${Math.round(r.width)} × ${Math.round(r.height)}` + (zoomStep ? ` · ${Math.round(zoom()*100)}%` : '');
    q('Dimensions').style.left = `${clamp(view.x,area.x+8,area.x+area.width-140)}px`;
    q('Dimensions').style.top = `${clamp(view.y-30,area.y+8,area.y+area.height-32)}px`;
  }
  function updateActions() {
    const signature=[busy,closing,tool,history?.canUndo(),history?.canRedo(),state.original].join(':');
    if(signature===lastActions)return;
    lastActions=signature;
    toolbar.querySelectorAll('[data-shot-action]').forEach(b => {
      const a = b.dataset.shotAction;
      b.disabled = closing || busy || (a==='undo'&&!history?.canUndo()) || (a==='redo'&&!history?.canRedo());
      if (b.hasAttribute('data-shot-tool')) b.setAttribute('aria-pressed', String(a===tool));
    });
    toolbar.querySelectorAll('input,select').forEach(input => { input.disabled = busy; });
    languageSelect?.refresh();
    toolbar.querySelector('[data-shot-action="original"]').setAttribute('aria-pressed', String(state.original));
    q('Busy').hidden = !busy;
  }
  function draw() {
    if (!state.crop && zoomStep) setZoom(0);
    renderEditor(canvas,state,source,scratch,physicalScale(),tool==='select'); positionTools(); updateActions();
  }
  function resize() {
    if (zoomStep) setZoom(0);
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
    canvasBounds = canvas.getBoundingClientRect();
    const firstMonitor = data.desktop.monitors?.[0];
    if (regionMode && firstMonitor) {
      q('RegionHint').style.left = `${(firstMonitor.x - data.desktop.bounds.x) * innerWidth / state.width + 14}px`;
      q('RegionHint').style.top = `${(firstMonitor.y - data.desktop.bounds.y) * innerHeight / state.height + 14}px`;
    }
    draw();
  }
  function magnify(e,p) {
    const box = q('Magnifier'); box.hidden = Boolean(state.crop || busy);
    if (box.hidden) return;
    ensureSample();
    const pixels = q('Pixels').getContext('2d'); pixels.imageSmoothingEnabled = false;
    pixels.fillStyle='#000';pixels.fillRect(0,0,126,126);pixels.drawImage(sampler, Math.floor(p.x)-10,Math.floor(p.y)-10,21,21,0,0,126,126);
    pixels.strokeStyle='#22c55e';pixels.lineWidth=1;pixels.strokeRect(60,60,6,6);
    const rgb=sample.getImageData(Math.floor(p.x),Math.floor(p.y),1,1).data;
    const hex=`#${[...rgb].slice(0,3).map(n=>n.toString(16).padStart(2,'0')).join('')}`;
    q('PixelInfo').textContent=`${Math.round(p.x+data.desktop.bounds.x)}, ${Math.round(p.y+data.desktop.bounds.y)}\n${hex} · RGB ${rgb[0]}, ${rgb[1]}, ${rgb[2]}`;
    const area=monitorArea(p), w=box.offsetWidth,h=box.offsetHeight;
    box.style.left=`${clamp(e.clientX+22,area.x+8,area.x+area.width-w-8)}px`;
    box.style.top=`${clamp(e.clientY+22,area.y+8,area.y+area.height-h-8)}px`;
  }
  function handleAt(r,p) { if(!r)return -1; const tolerance=8*state.width/canvasBounds.width;return handlePoints(r).findIndex(([x,y])=>Math.hypot(p.x-x,p.y-y)<=tolerance); }
  function commit() { if(JSON.stringify(snapshot())!==JSON.stringify(history.current))history.commit();draw(); }
  function style() { return {color:q('Color').value,stroke:Number(q('Stroke').value),fill:q('Fill').checked,font:Number(q('Font').value)||28,block:Number(q('Block').value)}; }
  function editText(item, point) {
    if (!item && state.items.length>=MAX_ANNOTATIONS) return notify(tr('annotationLimit'));
    const input=document.createElement('textarea');input.className='shot-text-input';input.maxLength=4000;input.value=item?.text||'';input.setAttribute('aria-label',tr('text'));
    showDialog(tr('text'),input,{copyText:()=>input.value,iconOnly:true,onConfirm:()=>{
      if(disposed||!input.value.trim())return;
      let next=item?{...item,text:input.value.trim()}:{id:++nextId,kind:'text',x:point.x,y:point.y,text:input.value.trim(),...style()};
      if(!next.cover){
        next.width=state.crop.x+state.crop.width-next.x;next.height=state.crop.y+state.crop.height-next.y;
        try{next=tightenTextAnnotation(sample,next);}catch{notify(tr('textOverflow'));return;}
      }else if(!fitText(sample,next.text,next.width,next.height,next.font).fits){notify(tr('textOverflow'));return;}
      if(item)Object.assign(item,next);else state.items.push(next);
      state.selected=next.id;commit();
    }});requestAnimationFrame(()=>input.focus());
  }
  function down(e) {
    if(disposed||closing||busy||toolbarDrag||e.button!==0||state.original)return;
    pendingHover=null;
    canvas.focus();const p=currentPoint(e);pointer=p;
    canvas.setPointerCapture(e.pointerId);capturedPointer=e.pointerId;
    if(!state.crop){drag={kind:'crop',start:p,window:regionMode?null:windowAt(data.desktop,p),before:snapshot()};return;}
    const selected=state.items.find(a=>a.id===state.selected&&!isPaintStroke(a)), handle=tool==='select'?handleAt(selected||state.crop,p):-1;
    if(handle>=0){drag={kind:selected?'resize-item':'resize-crop',handle,start:p,original:structuredClone(selected||state.crop),before:snapshot()};return;}
    if(!contains(state.crop,p)) {
      if (regionMode) drag = {kind:'crop', start:p, window:state.crop, before:snapshot()};
      state.selected=null;draw();return;
    }
    if(tool==='select') {
      const item=[...state.items].reverse().find(a=>!isPaintStroke(a)&&contains(a,p,3));state.selected=item?.id||null;
      if (item) {
        // Reflect the selected object without changing the drawing tools' preferred widths.
        if (item.stroke != null) q('Stroke').value = item.stroke;
        if (item.color) q('Color').value = item.color;
        if (item.kind === 'rectangle' || item.kind === 'ellipse') q('Fill').checked = item.fill;
        if (item.kind === 'text' && item.font != null) q('Font').value = item.font;
      }
      drag={kind:item?'move-item':'move-crop',start:p,original:structuredClone(item||state.crop),before:snapshot()};draw();return;
    }
    if(tool==='text'){editText(null,p);return;}
    if(state.items.length>=MAX_ANNOTATIONS)return notify(tr('annotationLimit'));
    const item={id:++nextId,kind:tool,...rectangle(p,p,state.width,state.height),...style()};
    if(isPaintStroke(item)&&state.items.reduce((n,a)=>n+(a.points?.length||0),0)+2>MAX_TOTAL_POINTS)return notify(tr('annotationLimit'));
    if(tool==='arrow'||isPaintStroke(item))item.points=[p,p];
    state.items.push(item);state.selected=isPaintStroke(item)?null:item.id;drag={kind:'draw',start:p,item,before:history.current};draw();
  }
  function move(e) {
    if(disposed||closing||busy)return;
    if(!drag){pendingHover={clientX:e.clientX,clientY:e.clientY};queueDraw();return;}
    pendingHover=null;const p=currentPoint(e);pointer=p;
    const d=drag, dx=p.x-d.start.x,dy=p.y-d.start.y;
    if(d.kind==='crop'){state.crop=rectangle(d.start,p,state.width,state.height);state.candidate=null;}
    if(d.kind==='move-crop')state.crop=moveRect(d.original,dx,dy,state.width,state.height);
    if(d.kind==='resize-crop')state.crop=resizeRect(d.original,d.handle,p,state.width,state.height);
    if(d.kind==='move-item'||d.kind==='resize-item'){
      const index=state.items.findIndex(a=>a.id===d.original.id);
      if(index>=0){const r=d.kind==='move-item'?moveRect(d.original,dx,dy,state.width,state.height):resizeRect(d.original,d.handle,p,state.width,state.height);let next=resizeAnnotation(d.original,r);
        if(d.kind==='resize-item'&&next.kind==='text'&&!next.cover){try{next=tightenTextAnnotation(sample,next);}catch{return;}}
        state.items[index]=next;}
    }
    if(d.kind==='draw'){
      if(isPaintStroke(d.item)){if(d.item.points.length<MAX_POINTS&&state.items.reduce((n,a)=>n+(a.points?.length||0),0)<MAX_TOTAL_POINTS&&Math.hypot(p.x-d.item.points.at(-1).x,p.y-d.item.points.at(-1).y)>1){
        d.item.points.push(p);
        const left=Math.min(d.item.x,p.x),top=Math.min(d.item.y,p.y),right=Math.max(d.item.x+d.item.width,p.x),bottom=Math.max(d.item.y+d.item.height,p.y);
        Object.assign(d.item,{x:left,y:top,width:Math.max(1,right-left),height:Math.max(1,bottom-top)});
      }
      }else{Object.assign(d.item,rectangle(d.start,p,state.width,state.height));if(d.item.kind==='arrow')d.item.points=[d.start,p];}
    }
    q('Magnifier').hidden=true;queueDraw();
  }
  function up(e) {
    if(!drag)return;
    move(e);
    if(drag.kind==='crop'&&Math.hypot(currentPoint(e).x-drag.start.x,currentPoint(e).y-drag.start.y)<4)state.crop=drag.window;
    drag=null;if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId);capturedPointer=null;commit();
  }
  function releasePointers() {
    endToolbarDrag();
    for(const [target,id] of [[canvas,capturedPointer],[originalButton,originalPointer]]) {
      if(id!==null&&target?.hasPointerCapture(id))target.releasePointerCapture(id);
    }
    capturedPointer=originalPointer=null;
  }
  function rollbackDrag() {if(!drag)return;Object.assign(state,structuredClone(drag.before));drag=null;releasePointers();state.selected=null;if(!disposed&&!closing)draw();}
  function imagePayload(items=state.items) {
    const image=composeScreenshot(source,state.crop,items,scratch);
    return {session:data.session,image:image.toDataURL('image/png'),origin:[state.crop.x,state.crop.y],format:q('Jpeg').checked?'jpg':'png'};
  }
  function showText(title,text,description=''){
    const area=document.createElement('textarea');area.className='shot-text-input';area.readOnly=true;area.value=text;area.setAttribute('aria-label',title);
    const content=document.createElement('div');
    if(description){const message=document.createElement('p');message.textContent=description;content.append(message);}
    content.append(area);showDialog(title,content,{copyText:text});
  }
  function visionImage(image) {
    const scale=Math.min(1,4096/Math.max(image.width,image.height));
    const small=document.createElement('canvas');small.width=Math.max(1,Math.round(image.width*scale));small.height=Math.max(1,Math.round(image.height*scale));small.getContext('2d').drawImage(image,0,0,small.width,small.height);
    let encoded=small.toDataURL('image/png');
    if(encoded.length>7_500_000)encoded=small.toDataURL('image/jpeg',.95);
    small.width=small.height=1;
    if(encoded.length>7_500_000)throw new Error('screenshot:image-too-large');return encoded;
  }
  function backgroundColor(line,crop) {
    ensureSample();
    const x=clamp(Math.round(crop.x+line.x),0,state.width-1),y=clamp(Math.round(crop.y+line.y-2),0,state.height-1),rgb=sample.getImageData(x,y,1,1).data;
    return { background:`rgb(${rgb[0]},${rgb[1]},${rgb[2]})`,color:(rgb[0]*.299+rgb[1]*.587+rgb[2]*.114)>140?'#111111':'#ffffff' };
  }
  async function run(action) {
    if(disposed||closing)return;
    if(action==='cancel' || action==='cancel-recording-region'){
      closing=true;abort?.abort();taskRevision++;drag=null;pendingHover=null;state.original=false;releasePointers();
      try {await waitForCaptureStage(runtime.call('cancel',{session:data.session}),{timeoutMs:2500});}
      catch {if(!disposed){closing=false;busy=false;abort=null;activeAiProvider=null;draw();notify(tr('failed'));}}
      return;
    }
    if(busy||drag||toolbarDrag)return;
    if (regionMode) {
      if (action !== 'confirm-recording-region' || !state.crop) return;
      const crop = state.crop;
      const x = Math.round(crop.x), y = Math.round(crop.y);
      const region = { x, y, width: Math.round(crop.x + crop.width) - x, height: Math.round(crop.y + crop.height) - y };
      busy = true;
      draw();
      try {
        await runtime.call('confirm-recording-region', { session: data.session, region });
      } catch (error) {
        const key = ['regionSingleDisplay', 'invalidRegion'].includes(error) ? error : 'regionPickerFailed';
        if (!disposed) notify(t(`home.screenRecording.${key}`));
      } finally {
        busy = false;
        if (!disposed) draw();
      }
      return;
    }
    if (['select','rectangle','ellipse','arrow','brush','mosaic','text'].includes(action)) {
      if (action !== 'select') {
        state.selected = null;
        q('Stroke').value = strokeWidths[action === 'arrow' ? 'arrow' : 'other'];
      }
      tool = action; state.original = false; draw(); return;
    }
    if(action==='undo'){history.undo();return;}if(action==='redo'){history.redo();return;}
    if(action==='original')return;
    if(!state.crop)return;
    stage('processing');
    busy=true;updateActions();const owner=++taskRevision,crop=structuredClone(state.crop);
    const provider=action==='ai-extract'?structuredClone(getContext().provider||{}):null;
    activeAiProvider=provider;abort=new AbortController();
    // Capture this run's signal: abort may be cleared/replaced by cancel or the next action.
    const signal=abort.signal;
    const current=()=>!disposed&&owner===taskRevision&&!signal.aborted;
    try {
      if(action==='ai-translate') {
        const status=await localTranslation.call('status');
        if(!current())return;
        if(!status.ready||status.installing){notify(tr('localMissing'));return;}
        if(languageRevision===0&&['zh-Hans','en'].includes(status.targetLanguage)){q('Language').value=status.targetLanguage;languageSelect?.refresh();}
      }
      if(action==='save'){await services.save(imagePayload(),current);return;}
      if(['confirm','copy','pin'].includes(action)){await runtime.call(action==='copy'?'confirm':action,imagePayload());return;}
      const selectedImage=composeScreenshot(source,crop,state.items.filter(item=>!item.translation),scratch);
      async function recognize() {
        stage('recognizing');
        const image=selectedImage.toDataURL('image/png'),language=getContext().lang==='en'?'en':'zh';
        if(ocrCache?.image===image&&ocrCache.language===language)return ocrCache.result;
        await localOcr.ensure(signal); if(!current())throw new Error('ocr:cancelled');
        const result=await localOcr.recognize(image,signal);
        if(current())ocrCache={image,language,result};
        return result;
      }
      if(action==='ocr'){
        const result=await recognize();
        const text=formatOcrText(result);
        if(current())text?showText(tr('localOcr'),text):notify(tr('noText'));return;
      }
      if(action==='ai-extract'){
        stage('extracting');
        const result=await requestAi([{role:'user',content:[{type:'text',text:tr('extractPrompt')},{type:'image_url',image_url:{url:visionImage(selectedImage),detail:'high'}}]}],signal,8000,{expectedProvider:provider,temperature:0,timeoutMs:90000});
        if(current())showText(tr('aiExtract'),result);return;
      }
      if(action==='ai-translate'){
        const ocr=await recognize();if(!current())return;
        const lines=translationBlocks(ocrLines(ocr));if(!lines.length){notify(tr('noText'));return;}
        const language=q('Language').value;
        stage('translatingLocal');
        const texts=await localTranslation.translate(lines.map(line=>line.text.replace(/\n/g,' ')),language,signal);
        if(!current())return;
        const translated=lines.map((line,index)=>({...line,text:texts[index]}));
        stage('layingOut');
        const retained=state.items.filter(item=>!item.translation);
        const obstacles=retained.map(item=>({...item,x:item.x-crop.x,y:item.y-crop.y}));
        const {layers,skipped}=layoutTranslations(sample,translated,lines,selectedImage.width,selectedImage.height,obstacles);
        const available=layers.slice(0,Math.max(0,MAX_ANNOTATIONS-retained.length));
        state.items=[...retained,...available.map(({source,...layer})=>({id:++nextId,kind:'text',...layer,x:crop.x+layer.x,y:crop.y+layer.y,cover:true,translation:true,...backgroundColor(source,crop)}))];
        state.selected=null;commit();
        if(skipped.length||available.length<layers.length){
          const byId=new Map(translated.map(line=>[line.id,line]));
          const complete=lines.map(line=>byId.get(line.id)||{...line,text:`${tr('untranslated')}: ${line.text}`});
          const description=tr('translationPartial',{count:available.length,total:lines.length});
          showText(tr('translationResult'),formatOcrText({...ocr,lines:complete.map(line=>({...line,words:undefined}))}),description);
        }else notify(tr('translated'));
      }
    } catch (error) {
      if (current()) {
        const code = String(error?.message ?? error);
        if (services.captureError && (['save', 'copy', 'confirm', 'pin'].includes(action) ||
            (code.startsWith('ocr:') && !['ocr:busy', 'ocr:cancelled'].includes(code)))) {
          services.captureError(error);
        } else {
          notify(tr(errorKey(error)));
        }
      }
    }
    finally{if(!disposed&&owner===taskRevision){busy=false;abort=null;activeAiProvider=null;draw();}}
  }
  scope.event(q('Editor'), 'wheel', event => {
    if (regionMode || !state.crop || busy || closing || drag || toolbarDrag || !event.deltaY ||
        (event.target !== canvas && event.target !== q('Editor')) || q('Dialog').classList.contains('visible')) return;
    event.preventDefault();
    setZoom(zoomStep - Math.sign(event.deltaY), event.clientX, event.clientY);
    positionTools();
  }, { passive: false });
  scope.event(canvas,'pointerdown',down);scope.event(canvas,'pointermove',move);scope.event(canvas,'pointerup',up);scope.event(canvas,'pointercancel',rollbackDrag);
  scope.event(canvas,'lostpointercapture',()=>{capturedPointer=null;rollbackDrag();});
  scope.event(window,'blur',rollbackDrag);
  function endToolbarDrag(event) {
    if (!toolbarDrag || (event && event.pointerId !== toolbarDrag.pointerId)) return;
    const { pointerId } = toolbarDrag;
    toolbarDrag = null;
    toolbarGrip.removeAttribute('data-dragging');
    if (toolbarGrip.hasPointerCapture(pointerId)) toolbarGrip.releasePointerCapture(pointerId);
  }
  scope.event(toolbarGrip, 'pointerdown', e => {
    if (e.button !== 0 || !state.crop || closing || busy || drag || toolbarDrag || state.original) return;
    const { left, top } = toolbar.getBoundingClientRect();
    toolbarGrip.setPointerCapture(e.pointerId);
    toolbarDrag = { pointerId: e.pointerId, offsetX: e.clientX - left, offsetY: e.clientY - top };
    toolbarGrip.setAttribute('data-dragging', '');
    e.preventDefault();
  });
  scope.event(toolbarGrip, 'pointermove', e => {
    if (e.pointerId !== toolbarDrag?.pointerId) return;
    toolbarPosition = { x: e.clientX - toolbarDrag.offsetX, y: e.clientY - toolbarDrag.offsetY, monitorPoint: screenPoint(e.clientX, e.clientY) };
    positionToolbar();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) scope.event(toolbarGrip, type, endToolbarDrag);
  scope.event(window, 'blur', () => endToolbarDrag());
  scope.event(toolbarGrip, 'keydown', e => {
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!direction) return;
    e.preventDefault();
    e.stopPropagation();
    if (!state.crop || closing || busy || drag || toolbarDrag || state.original) return;
    const { left, top } = toolbar.getBoundingClientRect();
    const step = e.shiftKey ? 1 : 16;
    toolbarPosition = {
      x: left + direction[0] * step,
      y: top + direction[1] * step,
      monitorPoint: toolbarPosition?.monitorPoint ?? cropCenter()
    };
    positionToolbar();
  });
  scope.event(canvas,'dblclick',e=>{if(tool!=='select'||busy||!state.crop)return;const item=[...state.items].reverse().find(a=>a.kind==='text'&&contains(a,currentPoint(e)));if(item)editText(item);});
  originalButton=q('Toolbar').querySelector('[data-shot-action="original"]');
  function startOriginal() {if(!disposed&&!busy&&!drag&&!toolbarDrag&&state.crop){state.original=true;draw();}}
  function endOriginal() {if(state.original){state.original=false;if(!disposed)draw();}}
  scope.event(originalButton,'pointerdown',e=>{if(e.button!==0||originalButton.disabled)return;e.preventDefault();originalButton.focus();originalButton.setPointerCapture(e.pointerId);originalPointer=e.pointerId;startOriginal();});
  scope.event(window,'pointerup',endOriginal);scope.event(window,'pointercancel',endOriginal);
  scope.event(originalButton,'lostpointercapture',endOriginal);scope.event(originalButton,'blur',endOriginal);
  scope.event(window,'blur',endOriginal);scope.event(document,'visibilitychange',()=>{if(document.hidden)endOriginal();});
  scope.event(document,'keyup',e=>{if(e.key===' '||e.key==='Enter')endOriginal();});
  scope.event(q('Toolbar'),'click',e=>{const button=e.target.closest('[data-shot-action]');if(button&&!button.disabled)void run(button.dataset.shotAction);});
  scope.event(q('RegionHint'), 'click', e => { if (e.target.closest('button')) void run('cancel'); });
  const styleFields = { shotColor: 'color', shotStroke: 'stroke', shotFill: 'fill', shotFont: 'font', shotBlock: 'block' };
  scope.event(toolbar, 'change', e => {
    const field = styleFields[e.target.id];
    if (busy || !field) return;
    const item = state.items.find(a => a.id === state.selected);
    if (field === 'stroke') {
      strokeWidths[(item?.kind ?? tool) === 'arrow' ? 'arrow' : 'other'] = Number(e.target.value);
    }
    if (!item) return;
    // Other controls can still contain the defaults of a different annotation.
    let next = { ...item, [field]: style()[field] };
    if (field === 'font' && item.kind === 'text' && !item.cover) {
      try {
        next = tightenTextAnnotation(sample, { ...next,
          width: state.crop.x + state.crop.width - item.x, height: state.crop.y + state.crop.height - item.y });
      } catch { notify(tr('textOverflow')); return; }
    }
    Object.assign(item, next);
    commit();
  });
  let languageRevision=0;
  let languageWrite=Promise.resolve();
  scope.event(q('Language'),'change',()=>{
    const owner=++languageRevision,value=q('Language').value;
    languageWrite=languageWrite.then(()=>localTranslation.call('target',{target:value})).catch(()=>{if(!disposed&&owner===languageRevision)notify(tr('localFailure'));});
  });
  scope.event(q('Abort'),'click',()=>{abort?.abort();taskRevision++;busy=false;abort=null;activeAiProvider=null;draw();notify(tr('cancelled'));});
  scope.event(document,'keydown',e=>{
    if(e.target===originalButton&&(e.key===' '||e.key==='Enter')){e.preventDefault();startOriginal();return;}
    if(e.target===toolbarGrip&&(e.key===' '||e.key==='Enter'))return;
    if(q('Dialog').classList.contains('visible')||e.target.closest('input, textarea, select, .tool-custom-select, .tool-custom-select-menu, [contenteditable="true"]'))return;
    if (e.ctrlKey && e.key === '0' && !regionMode && state.crop && !drag && !toolbarDrag && !busy) {
      e.preventDefault(); setZoom(0); positionTools(); return;
    }
    if(e.key==='Escape'&&!document.querySelector('.capture-report[open]')){e.preventDefault();void run('cancel');return;}
    if(state.original){e.preventDefault();return;}
    if(busy||toolbarDrag)return;
    const matches=id=>matchesShortcut(e,id,data.context?.shortcuts);
    if (regionMode && e.key === 'Enter' && !e.target.closest('button')) {
      e.preventDefault();
      void run('confirm-recording-region');
      return;
    }
    const command=Object.entries({saveScreenshot:'save',copyScreenshot:'copy',undo:'undo',redo:'redo',confirmScreenshot:'confirm'}).find(([id])=>matches(id));
    if(command){e.preventDefault();void run(command[1]);return;}
    if(matches('remove')){if(state.selected){e.preventDefault();state.items=state.items.filter(a=>a.id!==state.selected);state.selected=null;commit();}return;}
    const direction=Object.entries({nudgeLeft:[-1,0],nudgeRight:[1,0],nudgeUp:[0,-1],nudgeDown:[0,1]}).find(([id])=>matches(id));
    if(direction&&state.crop){e.preventDefault();const step=e.shiftKey?10:1,dx=direction[1][0]*step,dy=direction[1][1]*step;
      const item=state.items.find(a=>a.id===state.selected);if(item){const index=state.items.indexOf(item);state.items[index]=resizeAnnotation(item,moveRect(item,dx,dy,state.width,state.height));}else state.crop=moveRect(state.crop,dx,dy,state.width,state.height);commit();}
  });
  const toolbarObserver=new ResizeObserver(()=>{if(!disposed)positionTools();});
  toolbarObserver.observe(q('Toolbar'));scope.use(()=>toolbarObserver.disconnect());
  scope.event(window,'resize',resize);history.reset();resize();canvas.focus();
  return {finishCapture:()=>runtime.call('cancel',{session:data.session}),
    afterReady(){if(regionMode)return;const owner=languageRevision;void localTranslation.call('status').then(status=>{
      if(disposed||owner!==languageRevision||!['zh-Hans','en'].includes(status.targetLanguage))return;
      q('Language').value=status.targetLanguage;languageSelect?.refresh();
    }).catch(()=>{});},
    async copyText(text) {
      try {
        await runtime.call('copy-text', { session: data.session, text });
        if (!disposed) notify(tr('copied'));
      } catch (error) {
        if (!disposed) (services.captureError ?? (value => notify(tr(errorKey(value)))))(error);
      }
    },
    contextChanged(next){if(busy&&activeAiProvider&&JSON.stringify(next.provider||{})!==JSON.stringify(activeAiProvider)){abort?.abort();taskRevision++;busy=false;abort=null;activeAiProvider=null;notify(tr('providerChanged'));}data.context=next;lastActions=null;draw();},
    dispose(){if(disposed)return;disposed=true;taskRevision++;abort?.abort();drag=null;pendingHover=null;releasePointers();ocrCache=activeAiProvider=null;cancelAnimationFrame(frame);scope.dispose();history.clear();state.items=[];sampler.width=sampler.height=scratch.pixels.width=scratch.pixels.height=scratch.mask.width=scratch.mask.height=1;canvas.width=canvas.height=1;source.removeAttribute('src');q('Toolbar').hidden=true;q('Magnifier').hidden=true;q('Dimensions').hidden=true;q('Busy').hidden=true;}
  };
  } catch(error) {scope.dispose();source.removeAttribute('src');canvas.width=canvas.height=1;throw error;}
}
