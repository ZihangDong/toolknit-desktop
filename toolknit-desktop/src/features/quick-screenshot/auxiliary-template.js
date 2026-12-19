import { toolTopbarMarkup } from '../../shared/tool-page-shell.js';
const tr=key=>`data-i18n="home.quickScreenshot.${key}"`;
export const button=(action,icon,key,extra='')=>`<button type="button" data-shot-action="${action}" ${extra} data-i18n-title="home.quickScreenshot.${key}" data-i18n-aria-label="home.quickScreenshot.${key}"><i data-lucide="${icon}"></i></button>`;
export const dialogMarkup=`<div id="shotDialog" class="shot-dialog" role="dialog" aria-modal="true" aria-hidden="true" inert><div class="shot-dialog-panel"><h2 id="shotDialogTitle"></h2><div id="shotDialogContent"></div><div class="shot-dialog-actions"><button type="button" id="shotDialogFolder" hidden><i data-lucide="folder-open"></i><span ${tr('openFolder')}></span></button><button type="button" id="shotDialogCopy" hidden><i data-lucide="copy"></i><span ${tr('copyText')}></span></button><button type="button" id="shotDialogCancel" ${tr('cancel')}></button><button type="button" id="shotDialogOk" ${tr('confirm')}></button></div></div></div>`;
export const captureMarkup=`<section class="shot-capture" id="shotEditor"><img id="shotDesktop" alt=""><canvas id="shotCanvas" tabindex="0" data-i18n-aria-label="home.quickScreenshot.annotations"></canvas>
<div id="shotRegionHint" class="shot-region-hint" hidden><span data-i18n="home.screenRecording.regionHint"></span><button type="button" ${tr('cancel')}></button></div>
<div id="shotMagnifier" class="shot-magnifier" hidden><canvas id="shotPixels" width="126" height="126"></canvas><span id="shotPixelInfo"></span></div>
<div id="shotDimensions" class="shot-dimensions" hidden></div>
<div id="shotToolbar" class="shot-toolbar" role="toolbar" hidden>
<div id="shotToolbarGrip" class="shot-toolbar-grip" role="group" tabindex="0" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown" data-i18n-title="home.quickScreenshot.moveToolbar" data-i18n-aria-label="home.quickScreenshot.moveToolbar"><i data-lucide="grip-vertical" aria-hidden="true"></i></div>
<div id="shotRegionActions" class="shot-tool-actions" hidden>
<button type="button" data-shot-action="confirm-recording-region" data-i18n="home.screenRecording.confirmRegion"></button>${button('cancel-recording-region','x','cancel')}
</div>
<div class="shot-tool-actions">
${[['select','mouse-pointer-2','select'],['rectangle','square','rectangle'],['ellipse','circle','ellipse'],['arrow','move-up-right','arrow'],['brush','pencil','brush'],['mosaic','grid-2x2','mosaic'],['text','type','text']].map(([a,i,k])=>button(a,i,k,'data-shot-tool')).join('')}
<span class="shot-divider"></span>${button('ocr','scan-text','localOcr')}${button('ai-extract','sparkles','aiExtract')}${button('ai-translate','languages','aiTranslate')}
<span class="shot-divider"></span>${button('undo','undo-2','undo')}${button('redo','redo-2','redo')}${button('original','eye','original','aria-pressed="false"')}${button('save','download','save')}${button('pin','pin','pinViewer')}${button('cancel','x','cancel')}${button('confirm','check','confirm')}
</div><div class="shot-options"><label class="shot-color"><input id="shotColor" type="color" value="#ef4444" data-i18n-aria-label="home.quickScreenshot.color"></label><label><span ${tr('stroke')}></span><input id="shotStroke" type="range" min="1" max="24" value="3"></label><label><input id="shotFill" type="checkbox"><span ${tr('fill')}></span></label><label><span ${tr('font')}></span><input id="shotFont" type="number" min="8" max="120" value="28"></label><label><span ${tr('mosaicSize')}></span><input id="shotBlock" type="range" min="6" max="48" value="12"></label><label class="shot-language"><span ${tr('targetLanguage')}></span><select id="shotLanguage" data-i18n-aria-label="home.quickScreenshot.targetLanguage"><option value="zh-Hans" ${tr('targetChinese')}></option><option value="en" ${tr('targetEnglish')}></option></select></label><label class="shot-format"><input id="shotJpeg" type="checkbox"><span>JPG</span></label></div></div>
<div id="shotBusy" class="shot-busy" hidden><div class="shot-spinner"></div><span ${tr('processing')}></span><button id="shotAbort" type="button" ${tr('cancel')}></button></div></section>${dialogMarkup}`;
export const viewerMarkup=`<section id="shotViewer" class="shot-viewer visible" data-tool-page-chrome aria-hidden="false">
  ${toolTopbarMarkup({tag:'SCREENSHOT VIEWER · V3.5',closeAttr:'data-shot-back'})}
  <div class="shot-viewer-preview"><div class="shot-viewer-stage" id="shotViewerStage"><img id="shotViewImage" draggable="false" alt=""></div></div>
  <footer class="shot-viewer-footer">
    <div class="shot-viewer-controls">
      ${button('zoom-out','minus','zoomOut')}<span id="shotZoomValue">100%</span>${button('zoom-in','plus','zoomIn')}${button('fit','scan','fit')}${button('actual','square','actual')}
    </div>
    <div class="shot-viewer-controls">
      <label data-i18n-title="home.quickScreenshot.alwaysOnTop"><input id="shotPin" type="checkbox" checked data-i18n-aria-label="home.quickScreenshot.alwaysOnTop"><i data-lucide="pin" aria-hidden="true"></i><span ${tr('alwaysOnTop')}></span></label>
      ${button('copy','copy','copyImage')}${button('save','download','save')}${button('close','x','close')}
    </div>
  </footer>
</section>${dialogMarkup}`;
export const historyMarkup=`<section id="shotHistory" class="shot-history" data-state="collapsed">
<button id="shotHistoryBubble" type="button" class="shot-history-bubble" data-shot-action="expand-history" aria-expanded="false" aria-controls="shotHistoryPanel" data-i18n-title="home.quickScreenshot.recent" data-i18n-aria-label="home.quickScreenshot.recent"><img src="/logo.png" alt="" draggable="false"><span id="shotHistoryCount" class="shot-history-count" hidden></span></button>
<div id="shotHistoryPanel" class="shot-history-panel" aria-hidden="true" inert><header><img src="/logo.png" alt="" draggable="false"><span id="shotHistoryTitle" class="shot-history-title"></span><button id="shotHistoryMode" type="button" data-shot-action="history-mode" aria-pressed="false"><i data-lucide="arrow-left-right"></i></button>${button('history-menu','ellipsis','historyMenu')}${button('collapse-history','x','collapseHistory')}</header>
<div id="shotHistoryFilters" class="shot-history-filters" role="group" data-i18n-aria-label="home.quickScreenshot.historyFilter"><span class="shot-history-filter-indicator" aria-hidden="true"></span>${[['','historyAll'],['image','historyImages'],['text','historyText'],['files','historyFiles']].map(([kind,key])=>`<button type="button" data-history-kind="${kind}" aria-pressed="${!kind}" ${tr(key)}></button>`).join('')}</div>
<form id="shotHistorySearchForm" class="shot-history-search" role="search"><i data-lucide="search" aria-hidden="true"></i><input id="shotHistorySearch" type="search" maxlength="128" autocomplete="off" data-i18n-aria-label="home.quickScreenshot.historySearch">${button('history-search-clear','x','historySearchClear','id="shotHistorySearchClear" hidden')}</form>
<button id="shotPhraseCreate" type="button" class="shot-phrase-create" data-shot-action="phrase-create" hidden><i data-lucide="plus"></i><span ${tr('phraseCreate')}></span></button>
<div id="shotHistoryList" class="shot-history-list"></div>
<div class="shot-history-recording"><span id="shotHistoryRecordingLabel"></span><button id="shotHistoryRecording" type="button" class="screenshot-switch" role="switch" aria-checked="false" data-shot-action="monitor" aria-labelledby="shotHistoryRecordingLabel"><span></span></button></div>
<div id="shotHistoryScroll" class="shot-history-scroll" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-i18n-aria-label="home.quickScreenshot.historyScroll"><span></span></div>
<div id="shotHistoryEmpty" class="shot-history-empty"></div>
<div id="shotHistoryDetail" class="shot-history-detail" hidden><div class="shot-history-detail-actions">${button('history-back','arrow-left','historyBack')}${button('history-copy','copy','copyText')}</div><div id="shotHistoryDetailBody"></div></div>
<div id="shotHistoryStatus" class="shot-history-status" role="status" hidden><span id="shotHistoryMessage"></span><button type="button" data-shot-action="retry-history" ${tr('retry')}></button><button type="button" data-shot-action="open-history" ${tr('openHistory')}></button></div></div></section>${dialogMarkup}`;
export const historyMenuMarkup=`<main class="shot-menu-window"><div id="shotMenu" class="tk-context-menu" role="menu" data-i18n-aria-label="home.quickScreenshot.historyMenu"></div><p id="shotMenuError" class="shot-menu-error" role="status" hidden></p></main>`;
export const feedbackMarkup=`<div id="shotDesktopToast" class="shot-desktop-toast" role="status"><i data-lucide="check"></i><span id="shotDesktopToastText"></span></div>`;
