import { toolTopbarMarkup } from '../../shared/tool-page-shell.js';

const label = key => `<span data-i18n="logoDesign.${key}"></span>`;
const options = keys => keys.map(key => `<option value="${key}" data-i18n="logoDesign.${key}"></option>`).join('');
const swatches = [['green', '#1b3a35'], ['blue', '#263a73'], ['red', '#a34b32'], ['black', '#202124']];

export default `<div id="logoDesignOverlay" class="logo-design-overlay pdf-merge-overlay pdf-merge-v2 tool-page-v2-overlay"
  role="dialog" aria-modal="true" aria-labelledby="logoDesignTitle" aria-hidden="true" inert data-tool-page-chrome>
  ${toolTopbarMarkup({ tag: 'LOGO', closeAttr: 'id="logoDesignBack"' })}
  <main class="logo-design-main">
    <section class="logo-design-intro">
      <h1 id="logoDesignTitle" data-i18n="home.toolNames.logoDesign"></h1>
      ${label('intro')}
    </section>
    <div class="logo-design-workbench">
      <section class="logo-design-controls" data-i18n-aria-label="logoDesign.controls">
        <label>${label('brand')}<input id="logoDesignName" maxlength="32" value="NORTHLINE" autocomplete="off"></label>
        <label>${label('tagline')}<input id="logoDesignTagline" maxlength="48" value="DESIGN FOR EVERY DAY" autocomplete="off"></label>
        <label>${label('symbol')}<select id="logoDesignMark">${options(['orbit', 'diamond', 'leaf', 'initial'])}</select></label>
        <label>${label('layout')}<select id="logoDesignLayout">${options(['horizontal', 'stacked', 'wordmark'])}</select></label>
        <fieldset>
          <legend data-i18n="logoDesign.color"></legend>
          <div class="logo-design-swatches">
            ${swatches.map(([key, color], index) => `<button type="button" data-logo-color="${color}" style="background-color:${color}" data-i18n-aria-label="logoDesign.${key}" aria-pressed="${index === 0}"></button>`).join('')}
            <input id="logoDesignCustomColor" type="color" value="#1b3a35" data-i18n-aria-label="logoDesign.custom">
          </div>
        </fieldset>
      </section>
      <section class="logo-design-preview-area">
        <div class="logo-design-preview-head">${label('preview')}${label('scalable')}</div>
        <div class="logo-design-paper"><div id="logoDesignPreview" aria-live="polite"></div></div>
        <p data-i18n="logoDesign.hint"></p>
        <div class="logo-design-export">
          <button id="logoDesignExportSvg" type="button" data-i18n="logoDesign.svg"></button>
          <button id="logoDesignExportPng" type="button" data-i18n="logoDesign.png"></button>
        </div>
        <p id="logoDesignStatus" role="status" aria-live="polite"></p>
      </section>
    </div>
  </main>
</div>`;
