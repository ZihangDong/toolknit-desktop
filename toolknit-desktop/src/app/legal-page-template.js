import template from './templates/legal.html?raw';
import { toolTopbarMarkup } from '../shared/tool-page-shell.js';

export default template.replace('<!-- legal-topbar -->', toolTopbarMarkup({
  tag: '<span id="legalTopTag">ToolKnit Program Declaration</span>',
  title: '',
  closeAttr: 'id="legalBackBtn" data-i18n-title="legal.back"'
}));
