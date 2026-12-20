import { createIcons, Scan, ScanText, ScanLine, MousePointer2, Square, Circle, MoveUpRight, Pencil, Grid2x2, Type, Sparkles, Languages, Undo2, Redo2, Eye, Download, Pin, X, Check, Copy, FolderOpen, Minus, Plus, ChevronDown, Ellipsis, ArrowLeft, ArrowLeftRight, Trash2, ClipboardList, EyeOff, Pause, Play, Maximize2, Minimize2, Search, NotebookPen, StickyNote, AppWindow } from 'lucide';
import { t, getLang, applyTranslations, setLangWithoutFade } from '../../i18n.js';
import { tauriCorePromise, getCurrentWindow } from '../../platform/tauri-runtime.js';
import { createScreenshotRuntime } from '../../platform/screenshot-runtime.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { applyTheme } from '../../app/theme-palette.js';
import { createOutputRuntime } from '../../app/output-runtime.js';
import { createModalSession } from '../../app/modal-runtime.js';
import { createToastManager } from '../../app/toast-manager.js';
import { showCaptureReport, validCaptureOperation } from '../../platform/capture-diagnostics.js';
import { createPageTransitionRuntime } from '../../app/page-transition-runtime.js';
import { GripVertical } from 'lucide';
import { errorKey } from './core.js';
import { waitForCaptureStage, prewarmCaptureSource } from './capture-source.js';
import { captureMarkup, viewerMarkup, historyMarkup, historyMenuMarkup, feedbackMarkup } from './auxiliary-template.js';
import '../../styles/tokens.css';
import '../../styles/base.css';
import '../../styles/pages/home-v2.css';
import '../../styles/pages/settings-v2.css';

import '../../styles/pages/account-feedback.css';
import '../../styles/components/tool-pages.css';
import '../../styles/components/window-surface.css';
import '../../styles/components/navigation.css';
import '../../tool-nav-unified.css';
import '../../styles/components/toasts.css';
import '../../styles/components/tool-custom-select.css';
import '../../styles/components/page-transitions.css';
import './quick-screenshot.css';
import '../../styles/components/input-focus.css';
import '../../styles/components/context-menu.css';

const icons={Scan,ScanText,ScanLine,MousePointer2,Square,Circle,MoveUpRight,Pencil,Grid2x2,Type,Sparkles,Languages,Undo2,Redo2,Eye,Download,Pin,X,Check,Copy,FolderOpen,Minus,Plus,ChevronDown,Ellipsis,ArrowLeft,ArrowLeftRight,Trash2,ClipboardList,EyeOff,Pause,Play,Maximize2,Minimize2,Search,NotebookPen,StickyNote,AppWindow,GripVertical};
const root=document.getElementById('screenshotRoot'), role=new URLSearchParams(location.search).get('role')||'capture';
const isTauri=Boolean(window.__TAURI_INTERNALS__), runtime=createScreenshotRuntime({isTauri}), lifecycle=createLifecycleScope();
const tr=(key,vars)=>t(`home.quickScreenshot.${key}`,vars), q=id=>document.getElementById(`shot${id}`);
const toast=createToastManager({getLanguage:getLang}), notify=message=>{
  if(role==='history'&&q('HistoryStatus')){q('HistoryMessage').textContent=message;q('HistoryStatus').hidden=false;q('HistoryBubble').dataset.error='true';}
  else toast.show(message);
};
const output=createOutputRuntime({isTauri,tauriCorePromise,translate:t,notify});
let context={},controller,bootRevision=0,loadingSession=null,requestedSession=null,disposed=false,dialogAction,dialogDismiss,dialogPath='',dialogKeepOpen=false,openingFolder=false,bootQueue=Promise.resolve(),captureBootAbort=null;
root.innerHTML=role==='toast'?feedbackMarkup:role==='history-menu'?historyMenuMarkup:role==='history'?historyMarkup:role==='viewer'?viewerMarkup:captureMarkup;
document.body.classList.add(`shot-${role}-body`);
if (role === 'viewer') root.querySelector('.shot-viewer-preview').append(document.getElementById('toastContainer'));
const dialogRoot=q('Dialog');
if(role==='history')lifecycle.event(root,'click',event=>{if(!controller&&event.target.closest('[data-shot-action="retry-history"],[data-shot-action="expand-history"]'))void boot();});
const modal=createModalSession({root:dialogRoot,background:role==='history'?q('HistoryPanel'):role==='viewer'?q('Viewer'):q('Editor'),initialFocus:role==='history'?q('DialogCancel'):q('DialogOk'),onClose:()=>closeDialog()});
function refresh(){applyTranslations();createIcons({icons});}
function captureError(error, operationId) {
  if (!validCaptureOperation(operationId)) { notify(tr(errorKey(error))); return; }
  const notice = toast.show(tr(errorKey(error)), { kind: 'error' });
  const message = notice?.el.querySelector('.app-toast-message');
  if (!message) return;
  message.querySelector('.capture-diagnostic-actions')?.remove();
  const actions = document.createElement('div');
  actions.className = 'capture-diagnostic-actions';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = t('captureDiagnostics.open');
  button.addEventListener('click', () => void showCaptureReport(operationId));
  actions.append(button);
  message.append(actions);
}
let contextRevision=0;
async function applyContext(next,updateController=true){
  const revision=++contextRevision;
  const incoming=next||{};
  await setLangWithoutFade(incoming.lang==='en'?'en':'zh');
  if(disposed||revision!==contextRevision)return;
  context=incoming;
  applyTheme(document.documentElement,context.appearance||{mode:context.theme});
  refresh();
  if(updateController)controller?.contextChanged?.(context);
}
function closeDialog(){modal.close();dialogAction=null;const dismiss=dialogDismiss;dialogDismiss=null;dismiss?.();}
function showDialog(title,content,{onConfirm,onDismiss,confirmLabel,keepOpen=false,folder='',copyText='',iconOnly=false}={}){
  closeDialog();dialogAction=onConfirm;dialogDismiss=onDismiss;dialogPath=folder;q('DialogTitle').textContent=title;q('DialogContent').replaceChildren(content);
  dialogKeepOpen=keepOpen;q('DialogOk').disabled=false;q('DialogCancel').disabled=false;
  q('DialogFolder').hidden=!folder;q('DialogCopy').hidden=!copyText;q('DialogCancel').hidden=!onConfirm;
  q('DialogCopy').classList.toggle('shot-copy-icon',iconOnly);
  q('DialogCopy').querySelector('span').hidden=iconOnly;
  q('DialogCopy').setAttribute('title',tr('copyText'));q('DialogCopy').setAttribute('aria-label',tr('copyText'));
  q('DialogCopy').onclick=()=>{void controller?.copyText?.(typeof copyText==='function'?copyText():copyText);};modal.open();refresh();
  if(confirmLabel)q('DialogOk').textContent=confirmLabel;
}
if(dialogRoot){
  lifecycle.event(q('DialogCancel'),'click',closeDialog);
  lifecycle.event(q('DialogOk'),'click',()=>{const run=dialogAction;if(!dialogKeepOpen){dialogDismiss=null;closeDialog();}if(run)run();});
  lifecycle.event(q('DialogFolder'),'click',async()=>{
    if(openingFolder||!dialogPath)return;
    const path=dialogPath,capture=controller;openingFolder=true;
    try{
      closeDialog();
      if(role==='capture'){
        if(!capture)throw new Error('screenshot:expired');
        await capture.finishCapture();
      }
      await output.openFolder(path);
    }catch(error){notify(tr(errorKey(error)));}
    finally{openingFolder=false;}
  });
}
const services={root,runtime,lifecycle,tr,q,notify,refresh,showDialog,closeDialog,output,isTauri,getContext:()=>context,getCurrentWindow,createPageTransition:createPageTransitionRuntime,async save(payload,isCurrent=()=>!disposed){
  const directory=await output.getOutputDir('Screenshots');if(!isCurrent())return;
  const path=await runtime.call('save',{...payload,directory,...(role==='capture'?{finish:true}:{})});if(!isCurrent()||role==='capture')return path;
  const p=document.createElement('p');p.textContent=path;showDialog(tr('saved'),p,{folder:path});return path;
}};
services.feedback=async kind=>{try{await runtime.call('feedback',{kind});}catch{toast.show(tr({copied:'historyCopied',phraseAdded:'phraseAdded',orderSaved:'historyOrderSaved'}[kind]));}};
async function bootSession(revision,signal){
  let data;
  const started=performance.now(), timing={};
  const mark=name=>{timing[name]=performance.now()-started;};
  const wait=value=>role==='capture'?waitForCaptureStage(value,{signal}):value;
  try{
    if(disposed||revision!==bootRevision)return;
    data=await wait(runtime.call(role==='history-menu'?'menu-boot':'boot',role==='capture'?{binary:true}:{}));if(disposed||revision!==bootRevision)return;
    mark('boot');
    if(role==='capture'&&Number.isSafeInteger(data.session))requestedSession=data.session;
    await wait(applyContext(data.context,role!=='history-menu'));
    if(disposed||revision!==bootRevision)return;
    if(role==='capture'&&data.prepared){await wait(import('./capture-editor.js'));await prewarmCaptureSource({signal}).catch(()=>{});if(!disposed&&revision===bootRevision){refresh();await wait(runtime.call('prepared'));}return;}
    if(role==='history-menu'&&controller){await controller.update(data);return;}
    if(role==='capture'&&controller?.session===data.session)return;
    if(role==='capture')loadingSession=data.session;
    if(controller)controller.dispose();
    const module=await wait(role==='toast'?import('./feedback-window.js'):role==='history-menu'?import('./history-menu-window.js'):role==='history'?import('./history-window.js'):role==='viewer'?import('./viewer-window.js'):import('./capture-editor.js'));
    if(disposed||revision!==bootRevision)return;
    mark('module');
    const next=await module.createController({
      ...services, mark, signal, isCurrent:()=>!disposed&&revision===bootRevision,
      captureError: error => captureError(error, data.operationId)
    },data);
    if(disposed||revision!==bootRevision){next.dispose();return;}
    controller=next;if(role==='capture')next.session=data.session;refresh();
    mark('editor');
    if(role==='capture'){mark('ready');await wait(runtime.call('ready',{session:data.session,timing}));if(!disposed&&revision===bootRevision)next.afterReady?.();}
  } catch (error) {
    if (disposed || revision !== bootRevision) return;
    controller?.dispose();
    controller = null;
    q('Desktop')?.removeAttribute('src');
    const session = data?.session ?? requestedSession;
    if (role === 'capture' && isTauri && Number.isSafeInteger(session)) {
      if (String(error?.message ?? error) !== 'screenshot:expired') {
        void runtime.call('editor-failed', { session }).catch(() => {});
      }
    } else {
      notify(tr(errorKey(error)));
    }
  }
  finally{if(revision===bootRevision)loadingSession=null;}
}
function boot(session){if(role==='capture'&&Number.isSafeInteger(session)&&(session===loadingSession||session===controller?.session))return bootQueue;const revision=++bootRevision;if(role==='capture'){requestedSession=Number.isSafeInteger(session)?session:null;captureBootAbort?.abort();captureBootAbort=new AbortController();}const signal=captureBootAbort?.signal;bootQueue=bootQueue.catch(()=>{}).then(()=>bootSession(revision,signal));return bootQueue;}
async function bind(){
  const handlers=[['screenshot-context-changed',async()=>{try{const data=await runtime.call('metadata');if(!disposed)await applyContext(data.context);}catch{/* window is closing */}}]];
  if(role==='capture'){
    handlers.unshift(['screenshot-opened',boot],['screenshot-ended',session=>{if(Number.isSafeInteger(session)&&session!==(requestedSession??loadingSession??controller?.session))return;bootRevision++;captureBootAbort?.abort();loadingSession=requestedSession=null;controller?.dispose();controller=null;q('Desktop')?.removeAttribute('src');closeDialog();}]);
  }
  if(role==='history-menu')handlers.unshift(['screenshot-menu-opened',boot]);
  for(const [name,handler]of handlers){
    const unlisten=await runtime.listen(name,handler);if(disposed)unlisten();else lifecycle.use(unlisten);
  }
  await boot();
}
lifecycle.event(window,'pagehide',()=>{disposed=true;bootRevision++;captureBootAbort?.abort();controller?.dispose();modal.dispose();toast.dispose?.();lifecycle.dispose();});
void bind().catch(()=>notify(tr('failed')));
