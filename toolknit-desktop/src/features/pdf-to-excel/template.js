import { button, text, workspace } from '../document-capture/template.js';

export default workspace('pdfToExcelOverlay', 'pdfExcel', {
  sidebar: '<section class="capture-group">' + text('pdfExcel.cropHint', 'class="capture-muted"') +
  text('table.desktop', 'class="capture-muted" data-part="desktop" hidden') +
  button('clearCrop', 'table.clearCrop', 'disabled') + button('recognize', 'pdfExcel.recognize', 'disabled') +
  '<p data-part="tableLabel" class="capture-muted" hidden></p></section>',
  result: '<section class="capture-result" aria-labelledby="pdfExcelResultTitle"><div class="capture-section-bar">' +
  '<h2 id="pdfExcelResultTitle" data-i18n="home.capture.pdfExcel.result"></h2></div>' +
  '<div class="capture-grid" data-part="grid">' + text('pdfExcel.gridEmpty', 'class="capture-muted" data-part="gridEmpty"') + '</div></section>'
});
