import { button, text, workspace } from './template.js';

export default workspace('tableScanOverlay', 'table', {
  sidebar: '<section class="capture-group">' + text('table.cropHint', 'class="capture-muted"') +
  text('table.desktop', 'class="capture-muted" data-part="desktop" hidden') +
  button('clearCrop', 'table.clearCrop', 'disabled') + button('recognize', 'table.recognize', 'disabled') +
  '<p data-part="tableLabel" class="capture-muted" hidden></p></section>',
  result: '<section class="capture-result" aria-labelledby="tableResultTitle"><div class="capture-section-bar">' +
  '<h2 id="tableResultTitle" data-i18n="home.capture.table.result"></h2></div>' +
  '<div class="capture-grid" data-part="grid">' + text('table.gridEmpty', 'class="capture-muted" data-part="gridEmpty"') + '</div></section>'
});
