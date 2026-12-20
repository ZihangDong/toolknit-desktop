import { tauriCorePromise } from './platform/tauri-runtime.js';
import { safeStorage } from './platform/safe-storage.js';

const localeLoaders = {
  en: () => import('./locales/en.json'),
  zh: () => import('./locales/zh.json')
};
const locales = {};
const pendingLocales = {};
const STORAGE_KEY = 'toolknit-lang';
const INSTALLER_LANG_KEY = 'toolknit-installer-lang';
const auxiliaryWindow = globalThis.document?.documentElement?.hasAttribute?.('data-tk-auxiliary');
const langChangeCallbacks = [];
let langRequest = 0;
let fadeTimer;

function normalizeLang(lang) {
  return lang === 'en' ? 'en' : 'zh';
}

function loadLocale(lang) {
  return pendingLocales[lang] ??= localeLoaders[lang]().then(({ default: messages }) => {
    locales[lang] = messages;
  }).finally(() => { delete pendingLocales[lang]; });
}

async function resolveStartupLanguage() {
  const saved = safeStorage.getItem(STORAGE_KEY);
  if (auxiliaryWindow || !globalThis.window?.__TAURI_INTERNALS__) return normalizeLang(saved);

  // Installer IPC must not leave the startup screen waiting indefinitely.
  let timer;
  try {
    const config = await Promise.race([
      tauriCorePromise.then(({ invoke }) => invoke('get_install_config')),
      new Promise(resolve => { timer = setTimeout(resolve, 800); })
    ]);
    if (!config) return normalizeLang(saved);
    const installerLang = normalizeLang(config.language);
    const previousInstallerLang = safeStorage.getItem(INSTALLER_LANG_KEY);
    safeStorage.setItem(INSTALLER_LANG_KEY, installerLang);
    if (!saved || previousInstallerLang !== installerLang) {
      safeStorage.setItem(STORAGE_KEY, installerLang);
      return installerLang;
    }
  } catch { /* Keep the saved preference if installer settings are unavailable. */ }
  finally { clearTimeout(timer); }
  return normalizeLang(saved);
}

let currentLang = await resolveStartupLanguage();
try {
  await loadLocale(currentLang);
} catch {
  currentLang = currentLang === 'en' ? 'zh' : 'en';
  await loadLocale(currentLang).catch(() => {});
}
if (globalThis.document?.body) applyDocumentLanguage();

export function onLangChange(cb) {
  if (typeof cb !== 'function') return () => {};
  langChangeCallbacks.push(cb);
  return () => {
    const index = langChangeCallbacks.indexOf(cb);
    if (index >= 0) langChangeCallbacks.splice(index, 1);
  };
}

function get(obj, path) {
  return path.split('.').reduce((acc, key) => acc && acc[key], obj);
}

export function t(key, vars = {}) {
  const val = get(locales[currentLang], key) || get(locales.en, key) || key;
  return Object.entries(vars).reduce(
    (str, [k, v]) => str.replace(new RegExp(`\\{${k}\\}`, 'g'), v),
    val
  );
}

export function getLang() {
  return currentLang;
}

export async function setLang(lang) {
  const normalized = normalizeLang(lang);
  const body = document.body;
  const request = ++langRequest;
  body.classList.remove('fade-out');
  if (!locales[normalized]) await loadLocale(normalized).catch(() => {});
  if (request !== langRequest || !locales[normalized] || normalized === currentLang) return;
  clearTimeout(fadeTimer);
  body.classList.remove('fade-in');
  body.classList.add('fade-out');
  await new Promise(resolve => setTimeout(resolve, 300));
  if (request !== langRequest) return;
  setLangInternal(normalized);
  body.classList.remove('fade-out');
  body.classList.add('fade-in');
  fadeTimer = setTimeout(() => body.classList.remove('fade-in'), 300);
}

export function setLangWithoutFade(lang) {
  const normalized = normalizeLang(lang);
  const request = ++langRequest;
  document.body.classList.remove('fade-out');
  const apply = () => {
    if (request === langRequest && normalized !== currentLang) setLangInternal(normalized);
  };
  if (locales[normalized]) return apply();
  return loadLocale(normalized).then(apply, () => {});
}

function applyDocumentLanguage() {
  document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : 'en';
  document.body.classList.toggle('lang-zh', currentLang === 'zh');
}

function setLangInternal(lang) {
  currentLang = lang;
  safeStorage.setItem(STORAGE_KEY, lang);
  applyDocumentLanguage();
  applyTranslations();
  // Update system tray menu language
  if (!auxiliaryWindow && window.__TAURI_INTERNALS__) tauriCorePromise.then(({ invoke }) => {
    invoke('set_tray_lang', { lang }).catch(() => {});
  }).catch(() => {});
  // Fire registered callbacks
  langChangeCallbacks.forEach(cb => { try { cb(); } catch (e) {} });
  // Re-render marquee if needed
  if (window.__refreshMarquee) window.__refreshMarquee();
}

export function toggleLang() {
  return setLang(currentLang === 'zh' ? 'en' : 'zh');
}

export function applyTranslations(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') root = document;
  const nodes = selector => root.matches?.(selector) ? [root, ...root.querySelectorAll(selector)] : root.querySelectorAll(selector);
  nodes('[data-i18n]').forEach(el => {
    const key = el.dataset.i18n;
    const text = t(key);
    if (el.hasAttribute('placeholder')) {
      el.placeholder = text;
    } else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      el.placeholder = text;
    } else {
      el.textContent = text;
    }
  });

  nodes('[data-i18n-title]').forEach(el => {
    el.title = t(el.dataset.i18nTitle);
  });

  nodes('[data-i18n-aria-label]').forEach(el => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  });

  nodes('[data-i18n-placeholder]').forEach(el => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });

  // Update document title
  const titleEl = root.querySelector('title');
  if (titleEl) titleEl.textContent = t('app.title');
}
