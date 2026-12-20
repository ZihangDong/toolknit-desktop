import { t, applyTranslations, onLangChange } from '../../i18n.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { moveFocusOutOfHiddenRegion } from '../../shared/tool-page-shell.js';
import { createScreenshotRuntime } from '../../platform/screenshot-runtime.js';
import { errorKey } from './core.js';
import { newCaptureOperation, renderCaptureChecks, showCaptureReport, validCaptureOperation } from '../../platform/capture-diagnostics.js';
export function createQuickScreenshotController({overlay,isTauri=false,screenshotRuntime,getAiPlatformConfig=()=>({}),notify=()=>{},refreshIcons=()=>{}}) {
  const runtime=screenshotRuntime||createScreenshotRuntime({isTauri}), scope=createLifecycleScope();
  const q=id=>overlay.querySelector(`#screenshot${id}`), tr=(key,vars)=>t(`home.quickScreenshot.${key}`,vars);
  let preferences={shortcut:'Alt+Q',history:false}, revision=0, preferenceRevision=0, busy=false, opened=false, disposed=false;
  let diagnosticId = null;
  let checks = [];
  let diagnosticError = null;
  const error=(e, id = null)=>{
    diagnosticError = e;
    diagnosticId = id;
    render();
    if (!id) notify(tr(errorKey(e)));
  };
  function render() {
    q('Start').disabled=!runtime.available||busy;
    q('Preflight').disabled = !runtime.available || busy;
    q('Diagnosis').hidden = !validCaptureOperation(diagnosticId);
    q('OutputSettings').hidden = !checks.some(check => check.key === 'default-directory' && check.error);
    q('PageError').hidden = !diagnosticError;
    q('PageError').textContent = diagnosticError ? tr(errorKey(diagnosticError)) : '';
    renderCaptureChecks(q('Checks'), checks, value => tr(errorKey(value)));
    for(const id of ['ShortcutSave','ShortcutReset','ShortcutDisable','HistoryToggle']) q(id).disabled=!runtime.available||busy;
    q('HistoryToggle').setAttribute('aria-checked',String(preferences.history));
    q('ShortcutStatus').textContent=tr(!runtime.available?'desktopOnly':preferences.registered?'shortcutActive':preferences.error?'shortcutConflict':'shortcutDisabled',{shortcut:preferences.registered||''});
    const provider=getAiPlatformConfig(); q('Provider').textContent=provider.model || tr('noModel');
  }
  async function load() {
    const owner=revision, request=++preferenceRevision;
    if(runtime.available) try { const p=await runtime.call('preferences');if(owner!==revision||request!==preferenceRevision||!opened)return;preferences=p;q('Shortcut').value=p.shortcut||''; }catch(e){if(owner===revision&&request===preferenceRevision&&opened)error(e);}
    render();
  }
  async function configure(next, updateShortcut = false) {
    if(busy||document.documentElement.hasAttribute('data-recording-mode-busy'))return;busy=true;preferenceRevision++;render();const owner=revision;
    try {const p=await runtime.call('configure',{preferences:{shortcut:next.shortcut,history:next.history},updateShortcut});if(owner!==revision||!opened)return;preferences=p;q('Shortcut').value=p.shortcut||'';diagnosticError=null;diagnosticId=null;notify(tr('settingsSaved'));}
    catch(e){if(owner===revision&&opened)error(e);}finally{busy=false;if(opened)render();}
  }
  async function runCapture(action) {
    if (busy || !opened) return;
    const owner = revision;
    const operationId = newCaptureOperation();
    busy = true;
    diagnosticId = null;
    diagnosticError = null;
    checks = [];
    render();
    try {
      const result = await runtime.call(action, { operationId });
      if (owner !== revision || action !== 'preflight') return;
      checks = Array.isArray(result?.checks) ? result.checks : [];
      diagnosticId = result?.operationId ?? operationId;
    } catch (e) {
      if (owner === revision) error(e, operationId);
    } finally {
      busy = false;
      if (opened) render();
    }
  }
  scope.event(q('Start'), 'click', () => void runCapture('start'));
  scope.event(q('Preflight'), 'click', () => void runCapture('preflight'));
  scope.event(q('Diagnosis'), 'click', () => void showCaptureReport(diagnosticId));
  scope.event(q('ShortcutSave'),'click',()=>void configure({...preferences,shortcut:q('Shortcut').value.trim()||null},true));
  scope.event(q('ShortcutReset'),'click',()=>void configure({...preferences,shortcut:'Alt+Q'},true));
  scope.event(q('ShortcutDisable'),'click',()=>void configure({...preferences,shortcut:null},true));
  scope.event(q('HistoryToggle'),'click',()=>void configure({...preferences,history:!preferences.history}));
  scope.use(onLangChange(()=>{if(opened){applyTranslations();render();}}));
  void runtime.listen('screenshot-preferences-changed',()=>{if(opened&&!busy)void load();}).then(unlisten=>scope.use(unlisten));
  void runtime.listen('screenshot-operation-failed', payload => {
    if (!validCaptureOperation(payload?.operationId)) return;
    diagnosticError = payload.error;
    diagnosticId = payload.operationId;
    if (opened) render();
  }).then(unlisten => scope.use(unlisten));
  scope.event(overlay,'click',e=>{if(e.target.closest('[data-screenshot-close]'))close();});
  scope.event(document,'keydown',e=>{if(opened&&e.key==='Escape'&&!document.querySelector('.capture-report[open]')){e.preventDefault();close();}});
  function open(){if(disposed)return;opened=true;revision++;overlay.classList.add('visible');overlay.inert=false;overlay.setAttribute('aria-hidden','false');applyTranslations();refreshIcons();render();void load();if(runtime.available)void runtime.call('prepare').catch(()=>{});q('Start').focus();}
  function close(){opened=false;revision++;moveFocusOutOfHiddenRegion(overlay);overlay.inert=true;overlay.setAttribute('aria-hidden','true');overlay.classList.remove('visible');}
  return {open,close,dispose(){if(disposed)return;close();disposed=true;scope.dispose();}};
}
