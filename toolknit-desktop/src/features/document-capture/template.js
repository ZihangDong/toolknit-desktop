import { toolTopbarMarkup } from '../../shared/tool-page-shell.js';

export const el = (id, tag, attributes = '') => '<' + tag + ' data-part="' + id + '" ' + attributes + '>';
const common = (key, attr = 'data-i18n') => attr + '="home.capture.' + key + '"';
export const label = (forId, key) => '<label for="' + forId + '" ' + common(key) + '></label>';
export const button = (id, key, attributes = '') => el(id, 'button', 'type="button" ' + common(key) + ' ' + attributes) + '</button>';
export const text = (key, attributes = '') => '<p ' + common(key) + ' ' + attributes + '></p>';

export function workspace(id, kind, { sidebar, result = '', preview = '', exportNote = '' }) {
  const redact = kind === 'redact';
  const title = id + 'Title';
  return '<div id="' + id + '" class="capture-tool pdf-merge-overlay pdf-merge-v2 tool-page-v2-overlay" role="dialog" aria-modal="true" aria-hidden="true" aria-labelledby="' + title + '" inert>' +
    toolTopbarMarkup({ tag: redact ? 'PDF' : 'EXCEL', closeAttr: 'data-capture-close' }) +
    '<main class="capture-layout"><aside class="capture-sidebar"><div class="capture-heading"><h1 id="' + title + '" ' + common(kind + '.title') + '></h1>' +
    text(kind + '.intro', 'class="capture-muted"') + '</div><div class="capture-fields">' + button('pick', 'pick', 'data-primary') +
    '<p data-part="fileName" class="capture-muted" hidden></p>' +
    '<input data-part="file" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" hidden>' +
    label(id + 'Page', 'page') + '<select id="' + id + 'Page" data-part="page" disabled></select>' +
    sidebar + '</div><div class="capture-footer"><div class="capture-actions">' + preview + button('save', kind + '.save', 'data-primary disabled') + button('cancel', 'cancel', 'hidden') +
    '</div>' + exportNote + '<progress data-part="progress" max="100" hidden></progress><p data-part="status" role="status" aria-live="polite"></p>' +
    button('reveal', 'reveal', 'hidden') + '<p data-part="output" class="capture-muted" hidden></p></div></aside>' +
    '<div class="capture-workspace ' + (redact ? '' : 'capture-workspace-table') + '"><section class="capture-source">' +
    '<div class="capture-section-bar"><h2 ' + common('preview') + '></h2>' +
    '<div class="capture-actions">' + button('fit', 'fit', 'aria-pressed="true" disabled') +
    button('zoom', 'zoom', 'aria-pressed="false" disabled') + '</div></div>' +
    '<div class="capture-stage" data-part="stage">' + text(kind + '.empty', 'data-part="empty" class="capture-muted"') +
    '<div class="capture-paper" data-part="paper" hidden><canvas data-part="canvas" ' + common('page', 'data-i18n-aria-label') +
    '></canvas><div data-part="annotations" aria-hidden="true"></div><div data-part="drag" class="capture-box is-dragging" hidden></div></div></div></section>' +
    result + '</div></main></div>';
}
