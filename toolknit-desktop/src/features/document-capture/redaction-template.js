import { button, label, text, workspace } from './template.js';

export default workspace('pdfRedactOverlay', 'redact', {
  sidebar: '<section class="capture-group" aria-labelledby="redactSearchTitle"><h2 id="redactSearchTitle" data-i18n="home.capture.redact.searchTitle"></h2>' +
  label('redactMode', 'redact.mode') +
  '<select id="redactMode" data-part="mode" disabled><option value="manual" data-i18n="home.capture.redact.keyword"></option>' +
  '<option value="phone" data-i18n="home.capture.redact.phone"></option><option value="identity" data-i18n="home.capture.redact.identity"></option></select>' +
  '<input data-part="query" type="search" data-i18n-aria-label="home.capture.redact.placeholder" data-i18n-placeholder="home.capture.redact.placeholder" maxlength="200" autocomplete="off" spellcheck="false" disabled>' +
  '<label class="capture-check"><input data-part="ocr" type="checkbox" disabled><span data-i18n="home.capture.redact.ocr"></span></label>' +
  button('search', 'redact.search', 'disabled') + '<p data-part="matchesLabel" class="capture-muted" hidden></p>' +
  '<ul data-part="matches" class="capture-list" hidden></ul></section>' +
  '<section class="capture-group" aria-labelledby="redactMarksTitle"><h2 id="redactMarksTitle" data-i18n="home.capture.redact.marks"></h2>' +
  text('redact.drawHint', 'class="capture-muted"') + '<ul data-part="marks" class="capture-list" hidden></ul></section>',
  preview: button('toggle', 'redact.showPreview', 'disabled aria-pressed="false"'),
  exportNote: text('redact.rasterNotice', 'class="capture-muted"')
});
