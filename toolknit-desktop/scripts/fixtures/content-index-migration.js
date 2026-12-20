import '../../src/styles.css';
import '../../src/features/productivity/productivity.css';
import '../../src/features/workbench/workbench.css';
import markup from '../../src/features/workbench/template.js';
import { createContentSearch } from '../../src/features/workbench/search-controller.js';
import { applyCopy, copy } from '../../src/features/workbench/copy.js';
import { bindActions } from '../../src/features/workbench/ui.js';

document.body.insertAdjacentHTML('beforeend', markup);
const root = document.querySelector('#documentWorkbenchOverlay');
root.inert = false; root.classList.add('visible'); root.setAttribute('aria-hidden','false');
root.querySelectorAll('[data-wb-panel]').forEach(panel => { panel.hidden = panel.dataset.wbPanel !== 'content-search'; });
let controller, lifetime, language = 'zh';
const fixture = { total:25, completed:0, calls:0, holdFrom:2, releases:[], failNext:false, statusRelease:null, holdStatus:false };
const migration = () => ({ total:fixture.total, completed:fixture.completed, pending:fixture.total-fixture.completed });
async function invoke(command,{request}) {
  if(command!=='document_content_index')throw Error(command);
  if(request.action==='status') {
    if(fixture.holdStatus)await new Promise(resolve => { fixture.statusRelease = resolve; });
    return {count:fixture.total,migration:migration()};
  }
  if(request.action==='migrate') {
    fixture.calls++;
    if(fixture.failNext){fixture.failNext=false;throw Error('simulated SQLite busy');}
    if(fixture.calls>=fixture.holdFrom)await new Promise(resolve => { fixture.releases.push(resolve); });
    fixture.completed=Math.min(fixture.total,fixture.completed+8);return {...migration(),processed:8};
  }
  if(request.action==='search')return {results:[{name:'未迁移合同.txt',path:'C:\\fixtures\\pending.txt',snippet:'未迁移合同仍然可以搜索'}]};
  if(request.action==='clear'){fixture.total=fixture.completed=0;return true;}
  throw Error(request.action);
}
function mount() {
  lifetime = new AbortController();
  controller = createContentSearch({ panel:root.querySelector('[data-wb-panel="content-search"]'),isTauri:true,invoke,
    tr:key=>copy(key,language),local:(zh,en)=>language==='zh'?zh:en,
    message:(text,error)=>{const node=root.querySelector('[data-wb-message]');node.textContent=text||'';node.dataset.error=String(Boolean(error));},
    signal:lifetime.signal });
  bindActions(root,controller.actions,console.error,lifetime.signal);applyCopy(root,language);
}
fixture.open = () => controller.open();
fixture.close = () => controller.close();
fixture.release = () => fixture.releases.shift()?.();
fixture.remount = () => {controller.close();lifetime.abort();mount();};
fixture.language = value => {language=value;applyCopy(root,value);controller.language();};
window.indexMigrationFixture=fixture;mount();await controller.open();
