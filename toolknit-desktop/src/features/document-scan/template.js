import { toolTopbarMarkup } from '../../shared/tool-page-shell.js';

const tr = key => `data-i18n="home.documentScan.${key}"`;
const label = key => `<span ${tr(key)}></span>`;
const button = (id, key, icon = '', extra = '', compact = false) => `
  <button type="button" id="ds-${id}" ${extra} data-i18n-title="home.documentScan.${key}" data-i18n-aria-label="home.documentScan.${key}">
    ${icon ? `<i data-lucide="${icon}"></i>` : ''}${compact ? '' : label(key)}
  </button>`;
const field = (id, key = id, values = []) => `<label>${label(key)}<select id="ds-${id}">
  ${values.map(value => `<option value="${value}" ${tr(value)}></option>`).join('')}
</select></label>`;

export default `<div id="documentScanOverlay" class="tool-page-v2-overlay" role="dialog" aria-modal="true" aria-hidden="true" inert>
${toolTopbarMarkup({ tag: 'DOCUMENT SCANNER', closeAttr: 'data-ds-close' })}
<div class="ds-work">
  <header class="ds-bar">
    <h1 ${tr('title')}></h1><span id="ds-count"></span>
    <label id="ds-demoToggle"><input type="checkbox" id="ds-demo">${label('demo')}</label>
    <input type="file" id="ds-input" hidden multiple accept=".jpg,.jpeg,.png,.pdf">
    ${button('import','import','file-up')}${button('clear','clear','trash-2','',true)}
  </header>
  <aside class="ds-left">
    <select id="ds-filter" data-i18n-aria-label="home.documentScan.filter"></select>
    <div id="ds-list"></div>
  </aside>
  <section class="ds-center tk-vertical-stripe-surface">
    <div class="ds-tools">
      ${button('zoom','zoom','maximize-2','',true)}${button('rotate','rotate','rotate-cw','',true)}
      ${button('remove','remove','trash-2','',true)}${button('undo','undo','undo-2','',true)}
    </div>
    <div id="ds-stage">
      <div id="ds-empty"><i data-lucide="file-scan"></i><strong ${tr('empty')}></strong>${label('hint')}</div>
      <div id="ds-paperBox" hidden><img id="ds-preview" alt=""></div>
    </div>
    <div id="ds-caption"></div>
    <div id="ds-review" hidden>${button('compare','original','eye')}${button('keep','keep')}${button('accept','accept','','class="ds-primary"')}</div>
    <div class="ds-feedback"><progress id="ds-progress" hidden></progress><div class="ds-status-row"><span id="ds-mascot" class="tk-mascot-inline" aria-hidden="true" hidden></span><div id="ds-status" role="status"></div></div></div>
  </section>
  <aside class="ds-right">
    <div class="ds-tabs">${button('scanTab','scan','printer')}${button('exportTab','export','file-output')}</div>
    <section id="ds-scanPanel">
      <div class="ds-line"><strong ${tr('devices')}></strong>${button('manage','manage','settings','',true)}</div>
      <select id="ds-device" data-i18n-aria-label="home.documentScan.devices"></select>
      <div id="ds-deviceStatus" role="status"></div>
      <section id="ds-manager" hidden>
        <div id="ds-known">
          <label>${label('alias')}<input id="ds-alias" maxlength="40"></label>
          <div class="ds-line">${button('reconnect','reconnect','printer-check')}${button('forget','removeDevice')}</div>
        </div>
        ${button('refresh','discover','refresh-cw')}
        <div id="ds-found"></div>
      </section>
      <section id="ds-settings" hidden>
        <div class="ds-pair">${field('source')}${field('color')}</div>
        <label id="ds-duplexField"><input id="ds-duplex" type="checkbox">${label('duplex')}</label>
        <div class="ds-pair">${field('paper')}${field('dpi')}</div>
        <div id="ds-demoControls" class="ds-pair" hidden>
          <label>${label('sheets')}<input id="ds-sheets" type="number" min="1" max="100" step="1" value="1"></label>
          ${field('event','event',['normal','jam','disconnect'])}
        </div>
        <div id="ds-changed" hidden>${label('changed')}${button('confirm','confirm')}</div>
      </section>
      ${field('mode','mode',['append','before','after','replace'])}
      <div class="ds-actions">
        ${button('start','start','scan-line','class="ds-primary"')}
        ${button('cancel','cancel','square','hidden')}
      </div>
    </section>
    <section id="ds-exportPanel" hidden>
      ${field('range','range',['all','checked'])}
      <label>${label('format')}<select id="ds-format"><option value="pdf">PDF</option><option value="jpg">JPG</option><option value="png">PNG</option></select></label>
      <label>${label('filename')}<input id="ds-name" maxlength="160"></label>
      ${button('folder','folder','folder-open')}<span id="ds-path"></span>
      ${button('save','save','download','class="ds-primary"')}
      <section id="ds-conflicts" hidden>
        <strong ${tr('conflicts')}></strong><div id="ds-files"></div>
        <div class="ds-line">${button('rename','rename')}${button('overwrite','overwrite')}</div>
        ${button('back','back')}
      </section>
      <div id="ds-results"></div>
      ${button('retry','retry','refresh-cw','hidden')}
    </section>
  </aside>
</div></div>`;
