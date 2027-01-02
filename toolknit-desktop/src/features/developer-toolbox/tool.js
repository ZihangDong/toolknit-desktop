import { createIcons, icons } from '../../shared/icons.js';
import { getLang, onLangChange } from '../../i18n.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { bindToolPageChrome, mountToolPageBackground, toolTopbarMarkup } from '../../shared/tool-page-shell.js';
import { decodeBase64Utf8, formatJwt, decodeUrlComponent, describeDeveloperToolError, encodeBase64Utf8, encodeUrlComponent, formatJsonText, generateUuidV4 } from './core.js';
import { formatXmlText } from './xml.js';
import { imageBase64Markup, cssLengthMarkup, bindImageBase64Panel, bindCssLengthPanel } from './extra-panels.js';
import './developer-toolbox.css';
import '../../styles/components/developer-workbench.css';


const MODES = [
  { id: 'json-tools', label: 'JSON 格式化', icon: 'braces' },
  { id: 'xml-tools', label: 'XML 格式化', icon: 'code-xml' },
  { id: 'base64', label: 'Base64', icon: 'binary' },
  { id: 'image-base64', label: '图片 Base64', en: 'Image Base64', icon: 'image' },
  { id: 'css-length', label: 'PX / REM 换算', en: 'PX / REM', icon: 'ruler' },
  { id: 'url-codec', label: 'URL 编解码', icon: 'link-2' },
  { id: 'uuid', label: 'UUID 生成', icon: 'fingerprint' },
  { id: 'jwt', label: 'JWT 查看', icon: 'key-round' }
];
const MAX_TEXT = 2 * 1024 * 1024;
const JSON_INDENTS = [
  { value: '2', label: '2 空格' },
  { value: '4', label: '4 空格' },
  { value: 'tab', label: 'Tab' },
  { value: '0', label: 'Minify' }
];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

export function initDeveloperToolbox({ overlay, isTauri = false, getOutputDir, notify = message => window.showToast?.(message) }) {
  if (!overlay) throw new Error('developer-toolbox:missing-overlay');
  const lifecycle = createLifecycleScope();
  overlay.innerHTML = `<div class="tool-page-v2-shell developer-toolbox-shell">
    ${toolTopbarMarkup({ tag: 'DEVELOPER TOOLS · TOOL PAGE 3.6', title: '开发者工具', closeAttr: 'data-dev-close' })}
    <main class="tool-page-v2-body developer-toolbox-main"><aside class="tool-page-v2-rail developer-toolbox-nav"><div class="tool-page-v2-rail-kicker">DEVELOPER TOOLS</div><h1>开发者<br>工具</h1><p>常用编码、数据和身份工具集中在一个本地工作台。</p><div class="tool-page-v2-rail-note"><span>LOCAL ONLY</span><strong>输入内容只存在当前会话，关闭页面后立即清除。</strong></div><div class="tool-page-v2-steps"><div class="is-active"><b>01</b><span><strong>选择工具</strong><small>从左侧导航切换处理模块。</small></span></div><div><b>02</b><span><strong>输入数据</strong><small>输入与选项变化后实时处理。</small></span></div><div><b>03</b><span><strong>复制结果</strong><small>结果不会写入历史记录。</small></span></div></div><div class="developer-toolbox-nav-index"><div class="developer-toolbox-nav-label">UTILITY INDEX</div><nav data-dev-nav></nav></div></aside><section class="developer-toolbox-workspace"><div class="developer-toolbox-heading"><div><span data-dev-eyebrow>JSON / DATA</span><h1 data-dev-title>JSON 格式化</h1><p data-dev-description>校验、格式化和压缩 JSON 文本。</p></div><span class="developer-toolbox-status" data-dev-status>就绪</span></div><div class="developer-toolbox-panel" data-dev-panel></div></section></main>
  </div>`;
  createIcons({ icons });
  const shell = overlay.querySelector('.tool-page-v2-shell');
  shell.classList.add('tool-page-v2-light');
  let backgroundDispose = null;
  lifecycle.use(bindToolPageChrome(shell, () => api.close()));
  const q = selector => overlay.querySelector(selector);
  const local = (zh, en) => getLang() === 'en' ? en : zh;
  const isXml = () => mode === 'xml-tools';
  const modeLabel = item => item.id === 'xml-tools' ? local(item.label, 'XML Formatter') : item.en ? local(item.label, item.en) : item.label;
  let mode = 'json-tools'; let timer = 0; let disposePanel = null;
  lifecycle.use(() => { clearTimeout(timer); timer = 0; });
  const descriptions = { 'json-tools': ['JSON / DATA', '校验、格式化和压缩 JSON 文本。'], base64: ['ENCODING / BASE64', '使用 UTF-8 安全处理中文和二进制文本。'], 'url-codec': ['ENCODING / URL', '编码或还原 URL 查询参数和路径片段。'], uuid: ['IDENTITY / UUID', '生成符合 RFC 4122 的随机 UUID v4。'], jwt: ['SECURITY / JWT', '仅解析 JWT 头部和载荷，不验证签名。'] };
  function setStatus(value, error = false) { const status = q('[data-dev-status]'); status.textContent = value; status.classList.toggle('is-error', error); }
  function jsonIndentMarkup() {
    const label = item => isXml() && getLang() === 'en' ? ({ '2': '2 spaces', '4': '4 spaces', tab: 'Tab', '0': 'Minify' })[item.value] : item.label;
    return `<div class="developer-toolbox-select-field"><span>${isXml() ? local('缩进', 'Indent') : '缩进'}</span><div class="developer-toolbox-select" data-json-indent-control><input type="hidden" value="2" data-json-indent><button type="button" class="developer-toolbox-select-trigger" data-json-indent-trigger aria-label="${isXml() ? local('XML 缩进', 'XML indentation') : 'JSON 缩进'}" aria-haspopup="listbox" aria-expanded="false"><span data-json-indent-label>${label(JSON_INDENTS[0])}</span><i data-lucide="chevron-down"></i></button><div class="developer-toolbox-select-menu" data-json-indent-menu role="listbox" hidden>${JSON_INDENTS.map((item, index) => `<button type="button" role="option" data-json-indent-option="${item.value}" aria-selected="${index === 0}" class="${index === 0 ? 'is-selected' : ''}">${label(item)}</button>`).join('')}</div></div></div>`;
  }
  function closeJsonIndentMenu() {
    const menu = q('[data-json-indent-menu]');
    const trigger = q('[data-json-indent-trigger]');
    if (menu) menu.hidden = true;
    trigger?.setAttribute('aria-expanded', 'false');
  }
  function panelMarkup() {
    if (mode === 'image-base64') return imageBase64Markup(local);
    if (mode === 'css-length') return cssLengthMarkup(local);
    if (isXml()) return `<div class="developer-toolbox-editor"><div class="developer-toolbox-control-row"><span class="developer-toolbox-mode-label">XML PROCESSOR</span>${jsonIndentMarkup()}</div><div class="developer-toolbox-io-grid"><label class="developer-toolbox-field"><span>${local('XML 输入', 'XML input')}</span><textarea data-dev-input spellcheck="false" placeholder="&lt;root&gt;&lt;item&gt;ToolKnit&lt;/item&gt;&lt;/root&gt;"></textarea></label><label class="developer-toolbox-field"><span>${local('输出', 'Output')} <button type="button" data-dev-copy title="${local('复制结果', 'Copy result')}" aria-label="${local('复制结果', 'Copy result')}"><i data-lucide="copy"></i></button></span><textarea data-dev-output readonly spellcheck="false" aria-label="${local('XML 输出', 'XML output')}"></textarea></label></div><div class="developer-toolbox-actions"><button type="button" data-dev-clear><i data-lucide="eraser"></i><span>${local('清空', 'Clear')}</span></button></div></div>`;
    if (mode === 'uuid') return `<div class="developer-toolbox-single"><div class="developer-toolbox-control-row"><label>生成数量 <input type="number" min="1" max="50" value="5" data-uuid-count></label><button class="is-primary" type="button" data-uuid-generate><i data-lucide="sparkles"></i><span>生成 UUID</span></button></div><textarea data-dev-output readonly spellcheck="false" placeholder="生成结果"></textarea><div class="developer-toolbox-actions"><button type="button" data-dev-copy><i data-lucide="copy"></i><span>复制结果</span></button><button type="button" data-dev-clear><i data-lucide="eraser"></i><span>清空</span></button></div></div>`;
    if (mode === 'jwt') return `<div class="developer-toolbox-editor"><label class="developer-toolbox-field"><span>JWT 字符串</span><textarea data-dev-input spellcheck="false" placeholder="eyJhbGciOi..."></textarea></label><div class="developer-toolbox-jwt-grid"><article><span>Header</span><pre data-jwt-header>等待解析</pre></article><article><span>Payload</span><pre data-jwt-payload>等待解析</pre></article></div><div class="developer-toolbox-actions"><button type="button" data-dev-clear><i data-lucide="eraser"></i><span>清空</span></button></div></div>`;
    const options = mode === 'json-tools' ? jsonIndentMarkup() : mode === 'base64' ? `<div class="developer-toolbox-segment"><button class="is-active" data-codec-direction="encode">编码</button><button data-codec-direction="decode">解码</button></div>` : `<div class="developer-toolbox-segment"><button class="is-active" data-codec-direction="encode">编码</button><button data-codec-direction="decode">解码</button></div>`;
    const title = mode === 'json-tools' ? 'JSON 输入' : mode === 'base64' ? '文本输入' : 'URL 输入';
    return `<div class="developer-toolbox-editor"><div class="developer-toolbox-control-row"><span class="developer-toolbox-mode-label">${mode === 'json-tools' ? 'JSON PROCESSOR' : mode === 'base64' ? 'UTF-8 SAFE CODEC' : 'URI COMPONENT CODEC'}</span>${options}</div><div class="developer-toolbox-io-grid"><label class="developer-toolbox-field"><span>${title}</span><textarea data-dev-input spellcheck="false"></textarea></label><label class="developer-toolbox-field"><span>输出 <button type="button" data-dev-copy title="复制结果"><i data-lucide="copy"></i></button></span><textarea data-dev-output readonly spellcheck="false"></textarea></label></div><div class="developer-toolbox-actions"><button type="button" data-dev-clear><i data-lucide="eraser"></i><span>清空</span></button></div></div>`;
  }
  function renderPanel() {
    disposePanel?.(); disposePanel = null;
    shell.dataset.developerTool = mode; clearTimeout(timer); timer = 0;
    const special = mode === 'image-base64' ? ['IMAGE / BASE64', local('图片编码、解码、预览及保存。', 'Encode, decode, preview and save images.')] : mode === 'css-length' ? ['CSS / UNITS', local('根据根字体大小双向换算 PX 和 REM。', 'Convert between PX and REM using the root font size.')] : null;
    const [eyebrow, description] = special || (isXml() ? ['XML / DATA', local('校验、格式化和压缩 XML。保留混合文本、CDATA 与 xml:space 内容。', 'Validate, format and minify XML. Mixed text, CDATA and xml:space content stay intact.')] : descriptions[mode]);
    q('[data-dev-eyebrow]').textContent = eyebrow;
    q('[data-dev-title]').textContent = modeLabel(MODES.find(item => item.id === mode));
    q('[data-dev-description]').textContent = description;
    const panel = q('[data-dev-panel]'); panel.innerHTML = panelMarkup();
    createIcons({ icons }); setStatus(local('就绪', 'Ready'));
    if (mode === 'image-base64') disposePanel = bindImageBase64Panel(panel, { setStatus, local, isTauri, getOutputDir, notify });
    if (mode === 'css-length') disposePanel = bindCssLengthPanel(panel, setStatus, local);
  }
  function run() {
    const input = q('[data-dev-input]')?.value || ''; if (input.length > MAX_TEXT) { if (q('[data-dev-output]')) q('[data-dev-output]').value = ''; setStatus(isXml() ? local('输入超过 2 MB 限制', 'Input exceeds the 2 MB limit') : '输入超过 2 MB 限制', true); return; }
    try {
      if (mode === 'json-tools') { const output = q('[data-dev-output]'); output.value = formatJsonText(input, q('[data-json-indent]').value); setStatus('JSON 有效'); }
      else if (isXml()) { q('[data-dev-output]').value = formatXmlText(input, q('[data-json-indent]').value); setStatus(input.trim() ? local('XML 有效', 'Valid XML') : local('就绪', 'Ready')); }
      else if (mode === 'base64') { const direction = q('[data-codec-direction].is-active').dataset.codecDirection; q('[data-dev-output]').value = direction === 'encode' ? encodeBase64Utf8(input) : decodeBase64Utf8(input); setStatus('处理完成'); }
      else if (mode === 'url-codec') { const direction = q('[data-codec-direction].is-active').dataset.codecDirection; q('[data-dev-output]').value = direction === 'encode' ? encodeUrlComponent(input) : decodeUrlComponent(input); setStatus('处理完成'); }
    } catch (error) { q('[data-dev-output]') && (q('[data-dev-output]').value = ''); setStatus(isXml() ? xmlError(error) : describeDeveloperToolError(error, mode), true); }
  }
  function xmlError(error) {
    const messages = {
      'xml:too-deep': local('XML 嵌套超过 256 层限制', 'XML exceeds the 256-level nesting limit'),
      'xml:too-complex': local('XML 节点数量超过处理限制', 'XML contains too many nodes'),
      'xml:output-too-large': local('格式化结果超过 8 MB 限制，请使用压缩模式', 'Formatted output exceeds 8 MB; try Minify')
    };
    if (messages[error.message]) return messages[error.message];
    const location = error.location;
    return location ? local(`XML 格式错误（第 ${location.line} 行，第 ${location.column} 列）`, `Invalid XML (line ${location.line}, column ${location.column})`) : local('XML 格式错误，请检查标签、属性和实体引用', 'Invalid XML: check tags, attributes and entity references');
  }
  function runJwt() {
    try {
      const { header, payload } = formatJwt(q('[data-dev-input]').value);
      q('[data-jwt-header]').textContent = header;
      q('[data-jwt-payload]').textContent = payload;
      setStatus('已解析，未验证签名');
    } catch (error) {
      q('[data-jwt-header]').textContent = '无法解析';
      q('[data-jwt-payload]').textContent = describeDeveloperToolError(error, mode);
      setStatus('解析失败', true);
    }
  }
  function clearSessionData() {
    closeJsonIndentMenu();
    q('[data-dev-input]') && (q('[data-dev-input]').value = '');
    q('[data-dev-output]') && (q('[data-dev-output]').value = '');
    q('[data-jwt-header]') && (q('[data-jwt-header]').textContent = '');
    q('[data-jwt-payload]') && (q('[data-jwt-payload]').textContent = '');
  }
  function copyResult() {
    const value = q('[data-dev-output]')?.value || q('[data-jwt-payload]')?.textContent || '';
    if (!value) return;
    const token = lifecycle.token();
    const pendingCopy = navigator.clipboard?.writeText(value);
    if (!pendingCopy) {
      setStatus(isXml() ? local('复制失败', 'Copy failed') : '复制失败', true);
      return;
    }
    pendingCopy
      .then(() => { if (lifecycle.isCurrent(token)) notify(isXml() ? local('已复制结果', 'Result copied') : '已复制结果'); })
      .catch(() => { if (lifecycle.isCurrent(token)) setStatus(isXml() ? local('复制失败', 'Copy failed') : '复制失败', true); });
  }
  lifecycle.event(overlay, 'click', event => { const nav = event.target.closest('[data-dev-tool]'); if (nav) { mode = nav.dataset.devTool; overlay.querySelectorAll('[data-dev-tool]').forEach(item => item.classList.toggle('is-active', item === nav)); renderPanel(); return; } const indentTrigger = event.target.closest('[data-json-indent-trigger]'); if (indentTrigger) { const menu = q('[data-json-indent-menu]'); const opening = menu.hidden; menu.hidden = !opening; indentTrigger.setAttribute('aria-expanded', String(opening)); return; } const indentOption = event.target.closest('[data-json-indent-option]'); if (indentOption) { q('[data-json-indent]').value = indentOption.dataset.jsonIndentOption; q('[data-json-indent-label]').textContent = indentOption.textContent; overlay.querySelectorAll('[data-json-indent-option]').forEach(item => { const selected = item === indentOption; item.classList.toggle('is-selected', selected); item.setAttribute('aria-selected', String(selected)); }); closeJsonIndentMenu(); q('[data-dev-input]')?.value ? run() : setStatus(isXml() ? local('就绪', 'Ready') : '就绪'); return; } if (q('[data-json-indent-menu]') && !event.target.closest('[data-json-indent-control]')) closeJsonIndentMenu(); const direction = event.target.closest('[data-codec-direction]'); if (direction) { overlay.querySelectorAll('[data-codec-direction]').forEach(item => item.classList.toggle('is-active', item === direction)); run(); return; } if (event.target.closest('[data-uuid-generate]')) { const count = Math.max(1, Math.min(50, Number(q('[data-uuid-count]').value) || 1)); q('[data-dev-output]').value = Array.from({ length: count }, generateUuidV4).join('\n'); setStatus(`${count} 个 UUID 已生成`); } if (event.target.closest('[data-dev-copy]')) copyResult(); if (event.target.closest('[data-dev-clear]')) { clearTimeout(timer); timer = 0; q('[data-dev-input]') && (q('[data-dev-input]').value = ''); q('[data-dev-output]') && (q('[data-dev-output]').value = ''); q('[data-jwt-header]') && (q('[data-jwt-header]').textContent = '等待解析'); q('[data-jwt-payload]') && (q('[data-jwt-payload]').textContent = '等待解析'); setStatus(isXml() ? local('已清空', 'Cleared') : '已清空'); } });
  lifecycle.event(overlay, 'input', event => { if (event.target.matches('[data-dev-input]')) { clearTimeout(timer); timer = setTimeout(() => mode === 'jwt' ? runJwt() : run(), 180); } });
  lifecycle.event(overlay, 'keydown', event => {
    const menu = q('[data-json-indent-menu]');
    if (event.key !== 'Escape' || !menu || menu.hidden) return;
    event.preventDefault();
    closeJsonIndentMenu();
    q('[data-json-indent-trigger]')?.focus();
  });
  lifecycle.use(onLangChange(() => {
    const navigation = q('[data-dev-tool="xml-tools"] span');
    if (navigation) navigation.textContent = local('XML 格式化', 'XML Formatter');
    if (!isXml() || !overlay.classList.contains('visible')) return;
    const value = q('[data-dev-input]')?.value || '';
    const indent = q('[data-json-indent]')?.value || '2';
    renderPanel();
    q('[data-dev-input]').value = value;
    q('[data-json-indent]').value = indent;
    const selected = q(`[data-json-indent-option="${indent}"]`);
    q('[data-json-indent-label]').textContent = selected.textContent;
    overlay.querySelectorAll('[data-json-indent-option]').forEach(item => {
      item.classList.toggle('is-selected', item === selected);
      item.setAttribute('aria-selected', String(item === selected));
    });
    run();
  }));
  q('[data-dev-status]').setAttribute('role', 'status');
  q('[data-dev-status]').setAttribute('aria-live', 'polite');
  const api = {
    open(toolId = 'json-tools') {
      lifecycle.invalidate();
      mode = MODES.some(item => item.id === toolId) ? toolId : 'json-tools';
      backgroundDispose?.();
      backgroundDispose = mountToolPageBackground(shell);
      overlay.classList.add('visible');
      overlay.setAttribute('aria-hidden', 'false');
      overlay.querySelector('[data-dev-nav]').innerHTML = MODES.map(item => `<button type="button" data-dev-tool="${item.id}" class="${item.id === mode ? 'is-active' : ''}"><i data-lucide="${item.icon}"></i><span>${escapeHtml(modeLabel(item))}</span></button>`).join('');
      createIcons({ icons });
      renderPanel();
    },
    close() {
      lifecycle.invalidate();
      clearTimeout(timer);
      timer = 0;
      backgroundDispose?.();
      backgroundDispose = null;
      disposePanel?.(); disposePanel = null;
      clearSessionData();
      overlay.classList.remove('visible');
      overlay.setAttribute('aria-hidden', 'true');
    },
    dispose() {
      api.close();
      lifecycle.dispose();
      overlay.replaceChildren();
    }
  };
  return api;
}
