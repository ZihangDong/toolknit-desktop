import assert from 'node:assert/strict';
import { createAiSettingsRuntime } from '../src/app/ai-settings-runtime.js';
import { createExternalLinksRuntime } from '../src/app/external-links-runtime.js';
import { createHomeExplorerRuntime } from '../src/app/home-explorer-runtime.js';
import { createFontSettingsRuntime } from '../src/app/font-settings-runtime.js';
import { createToastManager } from '../src/app/toast-manager.js';
import { createModalRuntime, createModalSession, setModalInteractivity } from '../src/app/modal-runtime.js';
import { createAutostartRuntime } from '../src/app/autostart-runtime.js';
import { bindGlobalToolPageChrome } from '../src/shared/tool-page-shell.js';
import { createHelpCenterRuntime } from '../src/app/help-center-runtime.js';
import { createSettingsNavigationRuntime } from '../src/app/settings-navigation-runtime.js';
import { diagnoseInvoke } from '../src/platform/invoke-diagnostics.js';

{
  const reports = [];
  const privateFailure = 'Cannot write C:\\private\\document.pdf';
  const result = { files: [
    { status: 'failed', error: 'word-render:temp-dir-create' },
    { status: 'failed', error: 'word-render:output-publish' },
    { status: 'failed', error: privateFailure },
    { status: 'cancelled', error: 'word-render:cancelled' },
  ] };
  const diagnosticInvoke = diagnoseInvoke(async (command, args) => {
    if (command === 'record_tool_failure') return reports.push(args);
    if (command === 'convert_word_to_pdf') return result;
    throw privateFailure;
  }, () => true);
  assert.equal(await diagnosticInvoke('convert_word_to_pdf', { password: 'secret' }), result);
  await assert.rejects(diagnosticInvoke('save_file'), error => error === privateFailure);
  assert.ok(reports.every(report => /^tk-[a-f0-9-]+$/.test(report.incidentId) && report.durationMs >= 0 && report.action === null));
  assert.deepEqual(reports.map(({ incidentId, durationMs, action, ...report }) => report), [
    { operation: 'convert_word_to_pdf', outcome: 'batch-failed', codes: ['word-render:temp-dir-create', 'word-render:output-publish', 'unclassified'] },
    { operation: 'save_file', outcome: 'rejected', codes: ['unclassified'] },
  ]);
}

class FakeElement extends EventTarget {
  constructor(id = '') {
    super();
    this.id = id;
    this.dataset = {};
    this.children = [];
    this.style = {};
    this.className = '';
    this.classList = {
      values: new Set(),
      add: (...names) => names.forEach(name => this.classList.values.add(name)),
      remove: (...names) => names.forEach(name => this.classList.values.delete(name)),
      toggle: (name, force) => {
        const next = force === undefined ? !this.classList.values.has(name) : Boolean(force);
        if (next) this.classList.values.add(name); else this.classList.values.delete(name);
        return next;
      },
      contains: name => this.classList.values.has(name)
    };
    this.attributes = new Map();
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.textContent = '';
    this.innerHTML = '';
  }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  appendChild(child) {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }
  remove() { this.removed = true; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  focus() { this.focused = true; }
  closest(selector) {
    if (selector.includes('[data-remove-favorite]') && this.dataset.removeFavorite) return this;
    if (selector.includes('[data-home-tool]') && this.dataset.homeTool) return this;
    if (selector.includes('.favorite-item') && this.className.includes('favorite-item')) return this;
    if (selector.includes('.tool-result-card') && this.className.includes('tool-result-card')) return this;
    if (selector.includes('.audio-list-item') && this.className.includes('audio-list-item')) return this;
    return null;
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  scrollTo() {}
}

class FakeRoot extends FakeElement {
  constructor(elements = []) {
    super('root');
    this.elements = new Map(elements.filter(Boolean).map(element => [element.id, element]));
    this.baseURI = 'http://localhost/';
    this.defaultView = { requestAnimationFrame: callback => callback(), setTimeout, clearTimeout };
  }
  createElement(tagName) {
    const element = new FakeElement();
    element.tagName = String(tagName || '').toUpperCase();
    return element;
  }
  getElementById(id) { return this.elements.get(id) || null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
}

const makeByIdRoot = ids => new FakeRoot(ids.map(id => new FakeElement(id)));

{
  const root = new FakeRoot(), view = new EventTarget(), settings = new FakeElement('settingsOverlay');
  let activePage = settings, closed = 0, backgroundKeys = 0;
  settings.classList.add('visible');
  const navigation = createSettingsNavigationRuntime({ root, windowRef: view, settingsOverlay: settings,
    getActivePage: () => activePage, onClose: () => { closed++; } });
  root.addEventListener('keydown', () => { backgroundKeys++; });
  const escape = (prevented = false) => {
    const event = new Event('keydown', { cancelable: true });
    Object.defineProperty(event, 'key', { value: 'Escape' });
    if (prevented) event.preventDefault();
    root.dispatchEvent(event);
    return event;
  };
  assert.equal(escape().defaultPrevented, true);
  await Promise.resolve();
  assert.equal(closed, 1);
  assert.equal(backgroundKeys, 0, 'Settings Escape must not reach background tool listeners');
  escape(true); await Promise.resolve(); assert.equal(closed, 1, 'a child control owns a consumed Escape');
  activePage = new FakeElement('helpOverlay');
  escape(); await Promise.resolve(); assert.equal(closed, 1, 'foreground help or feedback owns Escape');
  activePage = settings; settings.querySelector = () => ({ inert: false });
  escape(); await Promise.resolve(); assert.equal(closed, 1, 'nested model managers own Escape');
  settings.querySelector = () => null; settings.inert = true;
  escape(); await Promise.resolve(); assert.equal(closed, 1, 'suspended Settings ignores Escape');
  settings.inert = false; settings.classList.remove('visible');
  escape(); await Promise.resolve(); assert.equal(closed, 1, 'closed Settings ignores Escape');
  settings.classList.add('visible'); view.dispatchEvent(new Event('pagehide'));
  escape(); await Promise.resolve(); assert.equal(closed, 1, 'pagehide releases the permanent listener');
  navigation.dispose(); navigation.dispose();
}

// Optional DOM nodes must not make a runtime fail during initialization.
const emptyRoot = new FakeRoot();
const emptyAi = createAiSettingsRuntime({ root: emptyRoot, storage: null, aiKeyStore: null });
emptyAi.dispose();
{
  const home = new FakeElement('githubStars');
  const support = new FakeElement('donationGithubStars');
  const views = new FakeElement('donationViews');
  const root = new FakeRoot([home]);
  const data = new Map();
  let value = null;
  let requests = 0;
  const create = () => createExternalLinksRuntime({
    root, storage: { getItem: key => data.get(key), setItem: (key, item) => data.set(key, item) },
    windowRef: { fetch: async url => {
      if (url.endsWith('project-stats.json')) return { ok: true, contentViewsMinimum: 6150000 };
      requests++;
      return { ok: true, stargazers_count: value };
    } },
    readResponseTextLimited: async response => JSON.stringify(response), onError() {}
  });
  const stats = create();
  await stats.loadGithubActivity();
  assert.equal(home.textContent, '--');
  value = 0;
  await Promise.all([stats.loadGithubActivity(true), stats.loadGithubActivity(true)]);
  assert.equal(requests, 2);
  assert.equal(home.textContent, '0');
  root.elements.set(support.id, support);
  root.elements.set(views.id, views);
  await stats.loadGithubActivity();
  assert.equal(support.textContent, '0');
  assert.equal(views.textContent, '615万+');
  assert.equal(requests, 2);
  value = 2156;
  await stats.loadGithubActivity(true);
  assert.deepEqual([home.textContent, support.textContent], ['2156', '2156']);
  stats.dispose();
  value = '';
  const offline = create();
  await offline.loadGithubActivity();
  assert.equal(support.textContent, '2156');
  assert.ok(support.title);
  offline.dispose();
}

const emptyLinks = createExternalLinksRuntime({ root: emptyRoot, storage: null, windowRef: { open() {} } });
emptyLinks.dispose();
const emptyHome = createHomeExplorerRuntime({ root: emptyRoot, storage: null });
emptyHome.dispose();
const emptyFonts = createFontSettingsRuntime({ root: emptyRoot, windowRef: {}, normalizeDesktopBytes: value => value });
emptyFonts.dispose();

const blocked = [];
const opened = [];
const links = createExternalLinksRuntime({
  root: emptyRoot,
  windowRef: { open: (...args) => opened.push(args) },
  onError: error => blocked.push(error.message)
});
assert.equal(await links.openExternalUrl('file:///secret.txt'), false);
assert.equal(await links.openExternalUrl('javascript:alert(1)'), false);
assert.equal(await links.openExternalUrl('https://toolknit.com/docs'), true);
assert.equal(opened[0][0], 'https://toolknit.com/docs');
assert.equal(blocked.length, 2);
links.dispose();

// Dependency source links use the same validated system-browser navigation as
// homepage links, including native failures and listener cleanup.
for (const [linkKey, expectedUrl] of [
  ['ffmpegSource', 'https://github.com/ZihangDong/toolknit-ffmpeg-sources'],
  ['niuniu', 'https://cf.cowxapi.com/register?aff=28G79Z33FT63'],
  ['doufu', 'https://doufuapi.com/register?aff=TWKCBH9RGLN3'],
  ['malian', 'https://www.mlai.online/register?aff=5Q2VVMD7YJVB']
]) {
  const source = new FakeElement('ffmpeg-source');
  source.dataset.homeLink = linkKey;
  const root = new FakeRoot([source]);
  root.querySelectorAll = selector => selector === '[data-home-link]' ? [source] : [];
  for (const native of [false, true]) {
    const calls = [];
    const runtime = createExternalLinksRuntime({
      root, isTauri: native,
      windowRef: { open: (...args) => calls.push(args) },
      tauriCorePromise: Promise.resolve({ invoke: async (...args) => calls.push(args) })
    });
    const click = new Event('click', { cancelable: true });
    source.dispatchEvent(click);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(click.defaultPrevented, true);
    assert.deepEqual(calls, native ? [['open_url', { url: expectedUrl }]]
      : [[expectedUrl, '_blank', 'noopener,noreferrer']]);
    runtime.dispose(); runtime.dispose();
    source.dispatchEvent(new Event('click'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 1, 'disposing the source link removes its listener');
  }
  const errors = [], toasts = [];
  const failed = createExternalLinksRuntime({
    root, isTauri: true,
    windowRef: { showToast: message => toasts.push(message), open: () => assert.fail('no browser fallback in Tauri') },
    tauriCorePromise: Promise.resolve({ invoke: async () => { throw new Error('native-open-failed'); } }),
    onError: error => errors.push(error.message)
  });
  source.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, ['native-open-failed']);
  assert.deepEqual(toasts, ['common.openLinkFailed']);
  failed.dispose();
}

const aiElements = [
  'settingsApiKey', 'apiKeyOverlay', 'apiKeyBack', 'apiKeyInput',
  'apiKeySave', 'apiKeyClear', 'apiKeyStatus', 'apiKeyDropdown', 'apiKeyDropdownTrigger',
  'apiKeyDropdownMenu', 'apiKeyDropdownValue', 'apiKeyCustomWrap', 'apiKeyCustomUrl',
  'apiKeyCustomModel', 'apiKeyPrivateHttpSwitch', 'aiKeyRequiredOverlay',
  'aiKeyRequiredCancel', 'aiKeyRequiredGoSettings'
].map(id => new FakeElement(id));
const aiRoot = new FakeRoot(aiElements);
const aiStore = { hasKey: () => false, get: async () => '', set: async () => {}, remove: async () => {} };
const ai = createAiSettingsRuntime({ root: aiRoot, storage: null, aiKeyStore: aiStore });
assert.equal(await ai.openToolWithAiCheck(), false);
assert.equal(aiRoot.getElementById('aiKeyRequiredOverlay').classList.contains('visible'), true);
aiRoot.getElementById('aiKeyRequiredCancel').dispatchEvent(new Event('click'));
assert.equal(aiRoot.getElementById('aiKeyRequiredOverlay').classList.contains('visible'), false);
ai.dispose();

const home = createHomeExplorerRuntime({ root: emptyRoot, storage: null });
assert.doesNotThrow(() => home.renderFavorites());
assert.doesNotThrow(() => home.renderHomeTools({ resetPagination: true }));
home.dispose();

// Home batching changes only the card projection and survives a new runtime.
{
  const batchRoot = makeByIdRoot(['homeToolSearch', 'homeToolGrid', 'homeToolLoadMore', 'homeToolLoadMoreButton', 'homeLazyLoadToggle', 'homeLazyLoadStatus']);
  const discoveries = ['word-to-pdf', 'pdf-to-word', 'image-to-pdf', 'pdf-to-scan', 'quick-screenshot', 'duplicate-file-cleanup', 'clipboard-history'];
  const tools = Array.from({ length: 28 }, (_, index) => {
    const tool = new FakeElement();
    tool.dataset.tool = discoveries[index - 21] || `fixture-${index}`;
    tool.closest = () => ({ dataset: { category: tool.dataset.tool.includes('pdf') ? 'pdf' : 'creative' } });
    return tool;
  });
  const chips = ['all', 'new', 'pdf'].map(category => {
    const chip = new FakeElement(); chip.dataset.homeCategory = category; return chip;
  });
  batchRoot.querySelectorAll = selector => selector.includes('.audio-list-item') ? tools
    : selector === '[data-home-category]' ? chips : [];
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const count = () => (batchRoot.getElementById('homeToolGrid').innerHTML.match(/data-home-tool=/g) || []).length;
  const toggle = batchRoot.getElementById('homeLazyLoadToggle');
  let runtime = createHomeExplorerRuntime({ root: batchRoot, storage });
  assert.equal(count(), 12, 'batching is enabled by default');
  batchRoot.getElementById('homeToolLoadMoreButton').dispatchEvent(new Event('click'));
  assert.equal(count(), 24);
  chips[1].dispatchEvent(new Event('click'));
  const ids = () => [...batchRoot.getElementById('homeToolGrid').innerHTML.matchAll(/data-home-tool="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(ids(), discoveries, 'new features are filtered before pagination, including the V3.3 Word tool');
  assert.deepEqual([...batchRoot.getElementById('homeToolGrid').innerHTML.matchAll(/data-release-version="([^"]+)"/g)].map(match => match[1]), ['3.3', '3.2'], 'new-feature groups sort newest first');
  assert.equal(batchRoot.getElementById('homeToolLoadMore').hidden, true);
  assert.equal(chips[1].getAttribute('aria-pressed'), 'true');
  const search = batchRoot.getElementById('homeToolSearch');
  search.value = 'pdf'; search.dispatchEvent(new Event('input'));
  assert.deepEqual(ids(), ['word-to-pdf', 'pdf-to-word', 'image-to-pdf', 'pdf-to-scan'], 'search intersects version groups');
  search.value = 'fixture'; search.dispatchEvent(new Event('input'));
  assert.equal(count(), 0, 'search does not leak tools from other categories');
  search.value = ''; search.dispatchEvent(new Event('input'));
  toggle.dispatchEvent(new Event('click'));
  assert.deepEqual(ids(), discoveries, 'disabling batching preserves the new-feature filter');
  toggle.dispatchEvent(new Event('click'));
  chips[2].dispatchEvent(new Event('click'));
  assert.deepEqual(ids(), ['word-to-pdf', 'pdf-to-word', 'image-to-pdf', 'pdf-to-scan'], 'featured tools retain their original categories');
  chips[0].dispatchEvent(new Event('click'));
  assert.equal(count(), 12, 'returning to all resets pagination');
  assert.equal(chips[1].getAttribute('aria-pressed'), 'false');
  toggle.dispatchEvent(new Event('click'));
  assert.equal(count(), 28);
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(batchRoot.getElementById('homeToolLoadMore').hidden, true);
  assert.equal(values.get('toolknit_home_lazy_load'), 'false');
  runtime.renderHomeTools({ resetPagination: true });
  assert.equal(count(), 28, 'filter/language refresh does not restore batching');
  runtime.dispose();
  runtime = createHomeExplorerRuntime({ root: batchRoot, storage });
  assert.equal(count(), 28, 'preference survives runtime recreation');
  toggle.dispatchEvent(new Event('click'));
  assert.equal(count(), 12);
  runtime.dispose();
  toggle.dispatchEvent(new Event('click'));
  assert.equal(count(), 12, 'disposed listeners cannot change the preference');
  values.set('toolknit_home_lazy_load', 'invalid');
  runtime = createHomeExplorerRuntime({ root: batchRoot, storage });
  assert.equal(count(), 12, 'malformed preferences use the default');
  runtime.dispose();
  runtime = createHomeExplorerRuntime({ root: batchRoot, storage: { getItem() { throw new Error('unavailable'); } } });
  assert.equal(count(), 12, 'unavailable storage uses the default');
  runtime.dispose();
}

const favoritesContent = new FakeElement('favoritesContent');
const favoritesRoot = new FakeRoot([favoritesContent]);
const favoriteStorage = {
  getItem: () => JSON.stringify([{ tool: 'pdf-merge', name: 'PDF 文件合并', desc: '', iconHtml: '', category: 'pdf' }]),
  setItem: () => {}
};
const favoriteTranslations = {
  'home.toolNames.pdfCategoryTag': 'PDF工具'
};
const favorites = createHomeExplorerRuntime({
  root: favoritesRoot,
  storage: favoriteStorage,
  translate: key => favoriteTranslations[key] || key
});
assert.match(favoritesContent.innerHTML, /PDF工具/);
assert.doesNotMatch(favoritesContent.innerHTML, /PDF \/ LOCAL/);
favorites.dispose();

const toastRoot = makeByIdRoot(['toastContainer']);
const toastManager = createToastManager({
  root: toastRoot,
  getLanguage: () => 'zh',
  createIconElement: name => {
    const icon = new FakeElement();
    icon.dataset.icon = name;
    return icon;
  },
  setTimeoutFn: (callback, duration) => ({ callback, duration }),
  clearTimeoutFn: () => {}
});
const errorToast = toastManager.show('工具加载失败');
assert.equal(errorToast.el.children.length, 3);
assert.equal(errorToast.el.children[0].className, 'app-toast-icon');
assert.equal(errorToast.el.children[0].children[0].dataset.icon, 'error');
assert.equal(errorToast.el.children[2].children[0].dataset.icon, 'close');
assert.equal(errorToast.el.classList.contains('app-toast--error'), true);
assert.equal(errorToast.el.getAttribute('role'), 'alert');
assert.equal(errorToast.el.getAttribute('aria-live'), 'assertive');
const invalidToast = toastManager.show('这个文件不像有效的 PPTX，请换一个文件测试。');
assert.equal(invalidToast.el.classList.contains('app-toast--error'), true);
assert.equal(invalidToast.el.getAttribute('role'), 'alert');
const rawPptxErrorToast = toastManager.show('PPTX must be a valid ZIP-based PowerPoint file.');
assert.equal(rawPptxErrorToast.el.classList.contains('app-toast--error'), true);
assert.equal(rawPptxErrorToast.el.getAttribute('role'), 'alert');
const successToast = toastManager.show('文件保存完成');
assert.equal(successToast.el.classList.contains('app-toast--success'), true);
assert.equal(successToast.el.children[0].children[0].dataset.icon, 'success');
const infoToast = toastManager.show('正在准备文件', { kind: 'info', dismissible: false });
assert.equal(infoToast.el.classList.contains('app-toast--info'), true);
assert.equal(infoToast.el.children[2].style.display, 'none');
toastManager.dispose();

const fallbackToastRoot = makeByIdRoot(['toastContainer']);
const fallbackToastManager = createToastManager({
  root: fallbackToastRoot,
  setTimeoutFn: (callback, duration) => ({ callback, duration }),
  clearTimeoutFn: () => {}
});
const fallbackToast = fallbackToastManager.show('Failed to load tool');
assert.equal(fallbackToast.el.children[0].textContent, '!');
assert.equal(fallbackToast.el.children[2].textContent, '×');
fallbackToastManager.dispose();

// Hiding any modal must clear a focused descendant before aria-hidden/inert.
const modalButton = {
  blurCalled: false,
  blur() { this.blurCalled = true; modalDocument.activeElement = null; }
};
const modalOverlay = {
  nodeType: 1,
  id: 'modalOverlay',
  classList: { contains: () => false },
  contains: node => node === modalButton,
  toggleAttribute(name, value) { this[`${name}Value`] = value; },
  setAttribute(name, value) { this[`${name}Value`] = value; }
};
const modalDocument = {
  nodeType: 9,
  activeElement: modalButton,
  querySelectorAll: () => [modalOverlay],
  addEventListener() {},
  removeEventListener() {}
};
const modalRuntime = createModalRuntime({ documentRef: modalDocument });
modalRuntime.initA11y();
assert.equal(modalButton.blurCalled, true, 'hidden modal sync must remove focus before aria-hidden');
assert.equal(modalOverlay['aria-hiddenValue'], 'true');
assert.equal(modalOverlay.inertValue, true);
modalOverlay.classList.contains = () => true;
setModalInteractivity(modalOverlay, false);
modalRuntime.syncA11y(modalOverlay);
assert.equal(modalOverlay.inertValue, true, 'class observer must not unlock a modal background');
assert.equal(modalOverlay['aria-hiddenValue'], 'true');
setModalInteractivity(modalOverlay, true);
modalRuntime.syncA11y(modalOverlay);
assert.equal(modalOverlay.inertValue, false, 'closing sibling modal restores background interaction');
modalOverlay.classList.contains = () => false;
modalRuntime.syncA11y(modalOverlay);
assert.equal(modalOverlay.inertValue, true, 'a real visibility change still hides the region');
modalRuntime.dispose();

// Every lazy tool shares the document-level chrome delegate, including
// templates that still expose feature-specific data attributes.
const chromeOverlay = {
  classList: { contains: name => name === 'visible' },
  contains: () => false,
  ownerDocument: { activeElement: null }
};
const chromeTarget = ({ dataset = {}, matches = () => false } = {}) => ({
  dataset,
  matches,
  closest(selector) {
    if (selector.includes('[id$="Overlay"]')) return chromeOverlay;
    return this.matches(selector) ? this : null;
  }
});
const chromeRoot = {
  listeners: [],
  addEventListener(type, listener) {
    if (type === 'click') this.listeners.push(listener);
  },
  removeEventListener(type, listener) {
    if (type === 'click') this.listeners = this.listeners.filter(item => item !== listener);
  }
};
const chromeActions = [];
const unbindChrome = bindGlobalToolPageChrome({
  root: chromeRoot,
  onWebsite: () => chromeActions.push('website'),
  onSupport: () => chromeActions.push('support'),
  onSettings: () => chromeActions.push('settings'),
  onWindowAction: action => chromeActions.push(`window:${action}`)
});
const dispatchChromeClick = target => {
  let prevented = false;
  let stopped = false;
  const event = {
    target,
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; }
  };
  for (const listener of chromeRoot.listeners || []) listener(event);
  return { prevented, stopped };
};
const excelSettings = chromeTarget({
  dataset: { excelAction: 'settings' },
  matches: selector => selector.includes('[data-excel-action="settings"]')
});
const excelSettingsEvent = dispatchChromeClick(excelSettings);
assert.equal(excelSettingsEvent.prevented, true);
assert.equal(excelSettingsEvent.stopped, true);
assert.deepEqual(chromeActions, ['settings']);
const legacyWindowClose = chromeTarget({
  dataset: { windowAction: 'close' },
  matches: selector => selector.includes('[data-window-action]')
    || selector.includes('[data-window-action="close"]')
});
const closeEvent = dispatchChromeClick(legacyWindowClose);
assert.equal(closeEvent.prevented, true);
assert.equal(closeEvent.stopped, true);
assert.deepEqual(chromeActions, ['settings', 'window:close']);
const teleWebsite = chromeTarget({
  dataset: { teleAction: 'website' },
  matches: selector => selector.includes('[data-tele-action="website"]')
});
dispatchChromeClick(teleWebsite);
assert.deepEqual(chromeActions, ['settings', 'window:close', 'website']);
const backButton = chromeTarget({
  dataset: { toolClose: '' },
  matches: selector => selector.includes('[data-tool-close]')
});
dispatchChromeClick(backButton);
assert.deepEqual(chromeActions, ['settings', 'window:close', 'website'], 'back must remain feature-owned');
let subpageVisible = true;
const chromeSubpage = {
  classList: { contains: name => name === 'visible' && subpageVisible },
  contains: () => false,
  ownerDocument: { activeElement: null }
};
const subpageTarget = options => {
  const target = chromeTarget(options);
  const closest = target.closest.bind(target);
  target.closest = selector => selector.includes('[data-tool-page-chrome]') ? chromeSubpage
    : selector === '[id$="Overlay"]' ? null : closest(selector);
  return target;
};
for (const action of ['minimize', 'maximize', 'close']) {
  const before = chromeActions.length;
  dispatchChromeClick(subpageTarget({
    dataset: { toolWindow: action },
    matches: selector => selector.includes('[data-tool-window]') || selector.includes(`[data-tool-window="${action}"]`)
  }));
  assert.deepEqual(chromeActions.slice(before), [`window:${action}`], 'a visible subpage forwards each window action once');
}
const subpageSettings = subpageTarget({ matches: selector => selector.includes('[data-tool-settings]') });
dispatchChromeClick(subpageSettings);
assert.equal(chromeActions.at(-1), 'settings');
subpageVisible = false;
const beforeHiddenSubpage = chromeActions.length;
dispatchChromeClick(subpageSettings);
assert.equal(chromeActions.length, beforeHiddenSubpage, 'hidden subpage controls do not navigate');
subpageVisible = true;
unbindChrome();

const unbindTransitionChrome = bindGlobalToolPageChrome({
  root: chromeRoot,
  onToolBack: ({ overlay }) => overlay === chromeOverlay
});
assert.deepEqual(dispatchChromeClick(backButton), { prevented: true, stopped: true },
  'a transition-owned return must not also reach the feature listener');
assert.deepEqual(dispatchChromeClick(subpageTarget({ matches: selector => selector.includes('[data-tool-close]') })),
  { prevented: false, stopped: false }, 'subpage Back reaches its local handler, not the registered tool close');
unbindTransitionChrome();

for (const mode of ['light', 'dark']) {
  const feedbackRoot = new FakeRoot([new FakeElement('feedbackOverlay'), new FakeElement('lightraysBg')]);
  let backgroundsCreated = 0;
  const feedbackRuntime = createHelpCenterRuntime({ root: feedbackRoot, getTheme: () => mode,
    initLightRays: () => { backgroundsCreated++; return { destroy() {} }; } });
  await feedbackRuntime.openFeedbackOverlay();
  await feedbackRuntime.closeFeedbackOverlay();
  await feedbackRuntime.openFeedbackOverlay();
  assert.equal(backgroundsCreated, 0, 'the unified feedback surface never allocates a hidden WebGL effect');
  feedbackRuntime.dispose(); feedbackRuntime.dispose();
}

const legalRoot = new FakeRoot(['legalOverlay', 'legalContentTitle', 'legalTopTag', 'legalContentBody']
  .map(id => new FakeElement(id)));
const legalSettings = new FakeElement('settingsOverlay');
legalSettings.classList.add('visible');
legalSettings.style.zIndex = '50000';
const legalExternalUrls = [];
const legalRuntime = createHelpCenterRuntime({
  root: legalRoot,
  settingsOverlay: legalSettings,
  openExternalUrl: url => legalExternalUrls.push(url),
  getLegalContent: () => ({
    declaration: { title: '程序声明', html: '<p>Declaration</p>' },
    'usage-policy': { title: '使用规范', html: '<p>Policy</p>' }
  })
});
await legalRuntime.openLegalOverlay();
assert.equal(legalSettings.classList.contains('visible'), false, 'legal pages replace settings rather than inherit its raised stacking layer');
assert.equal(legalSettings.style.zIndex, '');
assert.equal(legalRoot.getElementById('legalTopTag').textContent, 'ToolKnit Program Declaration');
legalRuntime.showLegalSection('usage-policy');
assert.equal(legalRoot.getElementById('legalTopTag').textContent, 'ToolKnit Usage Policy');
assert.equal(legalRoot.getElementById('legalContentTitle').textContent, '使用规范');
for (const url of ['https://github.com/ZihangDong', 'https://github.com/hqyx2025']) {
  const click = new Event('click', { cancelable: true });
  Object.defineProperty(click, 'target', { value: {
    closest: selector => selector === 'a[data-legal-external][href]' ? { href: url } : null
  } });
  legalRoot.getElementById('legalContentBody').dispatchEvent(click);
  assert.equal(click.defaultPrevented, true, 'developer links use the app external opener');
  assert.equal(legalExternalUrls.at(-1), url);
}
await legalRuntime.closeLegalOverlay();
legalRuntime.dispose();

for (const [pageId, openPage, closePage, loadOption] of [
  ['helpOverlay', 'openHelpOverlay', 'closeHelpOverlay', 'loadHelpContent'],
  ['legalOverlay', 'openLegalOverlay', 'closeLegalOverlay', 'loadHelpStyles']
]) {
  const root = makeByIdRoot(['settingsOverlay', pageId]);
  const settings = root.getElementById('settingsOverlay');
  const overlay = root.getElementById(pageId);
  settings.classList.add('visible');
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const runtime = createHelpCenterRuntime({
    root,
    settingsOverlay: settings,
    [loadOption]: () => pending,
    onShowSettings: () => settings.classList.add('visible')
  });
  const oldPage = runtime[openPage]();
  runtime.endSettingsSession();
  settings.classList.remove('visible');
  settings.classList.add('visible');
  release();
  await oldPage;
  assert.equal(overlay.classList.contains('visible'), false, `${pageId} belongs to the retired Settings session`);
  assert.equal(settings.classList.contains('visible'), true);
  await runtime[openPage]();
  assert.equal(overlay.classList.contains('visible'), true, 'a new request still opens the page');
  await runtime[closePage]();
  assert.equal(settings.classList.contains('visible'), true);
  runtime.dispose();
}

// A homepage has no .visible class; modal close must restore its prior input state.
{
const modalDocument = new FakeRoot();
const modalBackground = new FakeElement('homepage');
const modalRoot = new FakeElement('customToolsOverlay');
modalRoot.ownerDocument = modalDocument;
modalBackground.inert = false;
const modalSession = createModalSession({ root: modalRoot, background: modalBackground });
modalSession.open();
assert.equal(modalBackground.inert, true);
modalSession.close();
assert.equal(modalBackground.inert, false);
assert.equal(modalRoot.inert, true);
modalBackground.inert = true;
modalSession.open();
modalSession.close();
assert.equal(modalBackground.inert, true, 'an already suspended background must stay suspended');
modalSession.dispose();

{
  const documentRef = new FakeRoot(), modal = new FakeElement('fallbackOverlay');
  const disabledCommand = new FakeElement('install'), closeButton = new FakeElement('close');
  disabledCommand.disabled = true;
  closeButton.tabIndex = 0;
  closeButton.focus = () => { documentRef.activeElement = closeButton; };
  modal.querySelectorAll = () => [disabledCommand, closeButton];
  modal.contains = node => node === closeButton || node === disabledCommand;
  let closed = 0;
  const session = createModalSession({ root: modal, documentRef, initialFocus: disabledCommand, onClose: () => { closed++; } });
  session.open();
  assert.equal(documentRef.activeElement, closeButton, 'a disabled initial command falls back to a focusable control');
  const escape = new Event('keydown', { cancelable: true });
  Object.defineProperty(escape, 'key', { value: 'Escape' });
  documentRef.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(closed, 1, 'the fallback focus keeps Escape owned by the modal');
  session.dispose();
}

{
  const documentRef = new FakeRoot(), modal = new FakeElement('requiredNotice');
  const first = new FakeElement('first'), last = new FakeElement('last');
  for (const item of [first, last]) { item.tabIndex = 0; item.focus = () => { documentRef.activeElement = item; }; }
  modal.querySelectorAll = () => [first, last];
  modal.contains = node => node === first || node === last;
  let closed = 0;
  const session = createModalSession({ root: modal, documentRef, initialFocus: first, canClose: () => false, onClose: () => { closed++; } });
  session.open();last.focus();
  const tab = new Event('keydown', { cancelable: true });Object.defineProperty(tab,'key',{value:'Tab'});documentRef.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented,true);assert.equal(documentRef.activeElement,first,'mandatory notices still trap keyboard focus');
  const escape = new Event('keydown', { cancelable: true });Object.defineProperty(escape,'key',{value:'Escape'});documentRef.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented,true);assert.equal(closed,0,'mandatory notice consumes Escape without dismissal');
  session.dispose();
}

// Late key reads cannot reopen a page the user already left.
let completeKeyRead;
let settingsRestored = 0;
const delayedAiRoot = makeByIdRoot(['apiKeyOverlay', 'apiKeyInput', 'apiKeyBack']);
const delayedAi = createAiSettingsRuntime({ root: delayedAiRoot, storage: null,
  aiKeyStore: { get: () => new Promise(resolve => { completeKeyRead = resolve; }) },
  onOpenSettings: () => { settingsRestored++; }
});
const delayedOpening = delayedAi.openApiKeySettings();
await new Promise(resolve => setImmediate(resolve));
delayedAi.closeApiKeySettings();
completeKeyRead('');
await delayedOpening;
assert.equal(delayedAiRoot.getElementById('apiKeyOverlay').classList.contains('visible'), false);
assert.equal(settingsRestored, 1, 'a cancelled key read must only restore Settings when the API key page closes');
delayedAi.dispose();

// The protected key read stays behind the shared page veil, so Settings never
// becomes visible again between the click and the API key page activation.
let completeVisibleKeyRead;
let transitionCalls = 0;
let settingsOpened = 0;
let settingsClosed = 0;
const transitionRoot = makeByIdRoot(['apiKeyOverlay', 'apiKeyBack', 'apiKeyInput', 'settingsOverlay']);
transitionRoot.getElementById('settingsOverlay').classList.add('visible');
const transitionAi = createAiSettingsRuntime({ root: transitionRoot, storage: null,
  aiKeyStore: { get: () => new Promise(resolve => { completeVisibleKeyRead = resolve; }) },
  settingsOverlay: transitionRoot.getElementById('settingsOverlay'),
  onOpenSettings: () => { settingsOpened++; },
  onCloseSettings: () => { settingsClosed++; },
  pageTransition: { run: async action => { transitionCalls++; return action(); } }
});
const transitionOpening = transitionAi.openApiKeySettings();
await new Promise(resolve => setImmediate(resolve));
assert.equal(transitionCalls, 1);
assert.equal(settingsOpened, 0, 'the current Settings page must not be reopened during key loading');
assert.equal(transitionRoot.getElementById('apiKeyOverlay').classList.contains('visible'), false);
completeVisibleKeyRead('');
await transitionOpening;
assert.equal(settingsClosed, 1);
assert.equal(transitionRoot.getElementById('apiKeyOverlay').classList.contains('visible'), true);
transitionAi.dispose();

for (const { action, outcome, destination } of [
  { action: 'clear', outcome: 'success', destination: 'reopened' },
  { action: 'clear', outcome: 'success', destination: 'edited' },
  { action: 'clear', outcome: 'success', destination: 'same' },
  { action: 'clear', outcome: 'error', destination: 'reopened' },
  { action: 'save', outcome: 'error', destination: 'reopened' },
  { action: 'save', outcome: 'error', destination: 'same' }
]) {
  const root = makeByIdRoot(['apiKeyOverlay', 'apiKeyInput', 'apiKeyCustomUrl', 'apiKeyPrivateHttpSwitch',
    'apiKeyCustomModel', 'apiKeyClear', 'apiKeySave', 'apiKeyStatus']);
  const metadata = new Map([
    ['ai_platform', 'custom'], ['ai_custom_url', 'https://example.invalid/v1/chat/completions'],
    ['ai_custom_model', 'fixture-model'], ['ai_custom_allow_private_http', 'true']
  ]);
  let key = 'stored-fixture';
  let finish;
  let fail;
  const pending = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  const reports = [];
  let changes = 0;
  root.addEventListener('toolknit:ai-key-change', () => { changes++; });
  const runtime = createAiSettingsRuntime({
    root,
    storage: {
      getItem: name => metadata.get(name),
      setItem: (name, value) => metadata.set(name, value),
      removeItem: name => metadata.delete(name)
    },
    aiKeyStore: {
      get: async () => key,
      set: async value => { await pending; key = value; },
      remove: async () => { await pending; key = ''; }
    },
    onError: error => reports.push(error)
  });
  await runtime.openApiKeySettings();
  const button = root.getElementById(action === 'save' ? 'apiKeySave' : 'apiKeyClear');
  const input = root.getElementById('apiKeyInput');
  const status = root.getElementById('apiKeyStatus');
  const privateHttp = root.getElementById('apiKeyPrivateHttpSwitch');
  button.dispatchEvent(new Event('click'));
  assert.equal(button.disabled, true);
  if (destination === 'reopened') {
    runtime.closeApiKeySettings();
    await runtime.openApiKeySettings();
  }
  if (destination !== 'same') {
    input.value = 'unsaved-fixture';
    input.dispatchEvent(new Event('input'));
  }
  if (outcome === 'success') finish();
  else fail(new Error('Fixture storage error'));
  await new Promise(resolve => setImmediate(resolve));
  const label = `${action} ${outcome} in a ${destination} form`;
  const updatesForm = destination === 'same';
  const cleared = action === 'clear' && outcome === 'success';
  assert.equal(button.disabled, false, label);
  assert.equal(changes, Number(cleared), label);
  assert.equal(reports.length, Number(outcome === 'error'), label);
  assert.equal(input.value, updatesForm ? (cleared ? '' : 'stored-fixture') : 'unsaved-fixture', label);
  assert.equal(privateHttp.getAttribute('aria-checked'), cleared && updatesForm ? 'false' : 'true', label);
  assert.equal(status.textContent, updatesForm ? (cleared ? 'apiKey.cleared' : 'apiKey.errStorage') : '', label);
  assert.equal(metadata.has('ai_platform'), !cleared, label);
  runtime.dispose();
}

// Startup state is native-owned: duplicate clicks, tray changes, errors and late teardown.
const startupRoot = makeByIdRoot(['autostartToggle', 'autostartStatus']);
startupRoot.defaultView = new EventTarget();
const startupButton = startupRoot.getElementById('autostartToggle');
let nativeEnabled = false;
let writes = 0;
let completeWrite;
let unlistened = 0;
const startupListeners = new Map();
const startupMessages = [];
const startup = createAutostartRuntime({ root: startupRoot, isTauri: true,
  tauriCorePromise: Promise.resolve({ invoke: async (name, options) => {
    if (name === 'get_autostart') return { supported: true, enabled: nativeEnabled };
    writes++;
    await new Promise(resolve => { completeWrite = resolve; });
    nativeEnabled = options.enabled;
    startupListeners.get('toolknit-autostart-changed')?.({ payload: { supported: true, enabled: nativeEnabled } });
    return { supported: true, enabled: nativeEnabled };
  } }),
  tauriEventPromise: Promise.resolve({ listen: async (name, callback) => {
    startupListeners.set(name, callback);
    return () => { startupListeners.delete(name); unlistened++; };
  } }),
  notify: value => startupMessages.push(value)
});
const flush = () => new Promise(resolve => setImmediate(resolve));
await flush();
assert.equal(startupButton.disabled, false);
startupButton.dispatchEvent(new Event('click'));
startupButton.dispatchEvent(new Event('click'));
await flush();
assert.equal(writes, 1);
assert.equal(startupButton.disabled, true);
completeWrite();
await flush();
assert.equal(startupButton.getAttribute('aria-pressed'), 'true');
assert.equal(startupMessages.at(-1), 'settings.autostartEnabled', 'native event before command response preserves success feedback');
nativeEnabled = false;
startupListeners.get('toolknit-autostart-changed')({ payload: { supported: true, enabled: false } });
assert.equal(startupButton.getAttribute('aria-pressed'), 'false');
startupListeners.get('toolknit-autostart-error')();
await flush();
assert.equal(startupMessages.at(-1), 'settings.autostartError');
startupButton.dispatchEvent(new Event('click'));
await flush();
startup.dispose();
completeWrite();
await flush();
assert.equal(startupButton.getAttribute('aria-pressed'), 'false', 'late writes do not repaint a disposed runtime');
assert.equal(unlistened, 2);
const browserStartup = createAutostartRuntime({ root: startupRoot });
assert.equal(startupButton.disabled, true);
browserStartup.dispose();
}

console.log('Application runtime module contracts passed');
