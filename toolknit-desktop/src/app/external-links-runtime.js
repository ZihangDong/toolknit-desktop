import projectStats from './project-stats.json' with { type: 'json' };
import { getLocalStorage } from '../platform/safe-storage.js';
import { reportFeatureFailure } from '../platform/feature-diagnostics.js';
import { createLifecycleScope } from './tool-lifecycle.js';

const HOME_LINKS = Object.freeze({
  website: 'https://toolknit.com',
  github: 'https://github.com/ZihangDong/toolknit-desktop',
  ffmpegSource: 'https://github.com/ZihangDong/toolknit-ffmpeg-sources',
  feedback: 'https://github.com/ZihangDong/toolknit-desktop/issues',
  niuniu: 'https://cf.cowxapi.com/register?aff=28G79Z33FT63',
  malian: 'https://www.mlai.online/register?aff=5Q2VVMD7YJVB',
  doufu: 'https://doufuapi.com/register?aff=TWKCBH9RGLN3'
});
const GITHUB_REPOSITORY = 'ZihangDong/toolknit-desktop';
const STARS_KEY = 'toolknit_github_stars_v2';
const VIEWS_KEY = 'toolknit_content_views_minimum';
const PROJECT_STATS_URL = `https://raw.githubusercontent.com/${GITHUB_REPOSITORY}/main/toolknit-desktop/src/app/project-stats.json`;
const REFRESH_MS = 5 * 60_000;
const GITHUB_REQUEST_TIMEOUT_MS = 8_000;
const GITHUB_RESPONSE_MAX_BYTES = 512 * 1024;

/** Owns validated external navigation and non-blocking homepage GitHub metrics. */
export function createExternalLinksRuntime({
  root = globalThis.document,
  storage = getLocalStorage(),
  windowRef = globalThis.window,
  isTauri = false,
  getLang = () => 'zh',
  tauriCorePromise,
  readResponseTextLimited,
  translate = key => key,
  onOpenHelp = () => {},
  onError = error => reportFeatureFailure('external-links', 'open', error)
} = {}) {
  const scope = createLifecycleScope({ onError });
  const bindEvent = (target, type, listener, options) => target?.addEventListener
    ? scope.event(target, type, listener, options)
    : () => {};
  const openExternalUrl = async url => {
    let parsedUrl;
    try {
      if (typeof url !== 'string' || url.length > 2048 || /[\u0000-\u001f\u007f]/.test(url)) throw new Error('invalid');
      parsedUrl = new URL(url);
      if (!['http:', 'https:'].includes(parsedUrl.protocol) || !parsedUrl.hostname || parsedUrl.username || parsedUrl.password) throw new Error('unsupported');
    } catch {
      onError(new Error('Blocked an invalid external URL.'));
      return false;
    }
    if (isTauri) {
      try {
        const { invoke } = await tauriCorePromise;
        await invoke('open_url', { url: parsedUrl.href });
        return true;
      } catch (error) {
        onError(error);
        windowRef?.showToast?.(translate('common.openLinkFailed'));
        return false;
      }
    }
    windowRef?.open?.(parsedUrl.href, '_blank', 'noopener,noreferrer');
    return true;
  };

  root?.querySelectorAll?.('[data-home-link]').forEach(link => {
      bindEvent(link, 'click', event => {
      const url = HOME_LINKS[link.dataset.homeLink];
      if (!url) return;
      event.preventDefault();
      void openExternalUrl(url);
    });
  });
  bindEvent(root?.getElementById?.('homeLatestUpdates'), 'click', () => onOpenHelp('update'));
  bindEvent(root?.getElementById?.('homeAboutAuthor'), 'click', () => void openExternalUrl('https://github.com/ZihangDong'));

  const fetchGithubJson = async (url, options = {}) => {
    const controller = new AbortController();
    const release = scope.use(() => controller.abort());
    const timeoutId = windowRef?.setTimeout?.(() => controller.abort(), GITHUB_REQUEST_TIMEOUT_MS);
    try {
      const response = await windowRef.fetch(url, { ...options, cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error(`GitHub request failed: ${response.status}`);
      return JSON.parse(await readResponseTextLimited(response, GITHUB_RESPONSE_MAX_BYTES));
    } finally {
      release();
      if (timeoutId !== undefined) windowRef?.clearTimeout?.(timeoutId);
    }
  };
  const validCount = value => Number.isSafeInteger(value) && value >= 0;
  function cached(key) {
    try {
      const count = JSON.parse(storage?.getItem(key) ?? 'null');
      return validCount(count) ? count : null;
    } catch { return null; }
  }
  function save(key, count) {
    try { storage?.setItem(key, String(count)); } catch { /* Optional cache. */ }
  }

  let stars = cached(STARS_KEY);
  let synced = false;
  let views = Math.max(projectStats.contentViewsMinimum, cached(VIEWS_KEY) ?? 0);
  function render() {
    for (const id of ['githubStars', 'donationGithubStars']) {
      const node = root?.getElementById?.(id);
      if (!node) continue;
      node.textContent = stars === null ? '--' : String(stars);
      node.title = !synced && stars !== null ? translate('home.supportPage.cachedStars') : '';
      node.closest?.('.github-stat')?.classList.toggle('is-synced', synced);
    }
    const node = root?.getElementById?.('donationViews');
    if (node) {
      const format = new Intl.NumberFormat(getLang(), { notation: 'compact', maximumFractionDigits: 1, roundingMode: 'floor' });
      node.textContent = format.format(views) + '+';
    }
  }

  function refreshable(load) {
    let pending;
    let next = 0;
    return (force) => {
      if (pending || (!force && Date.now() < next)) return pending;
      next = Date.now() + REFRESH_MS;
      pending = load().finally(() => {
        pending = null;
        if (!scope.disposed) render();
      });
      return pending;
    };
  }
  const refreshStars = refreshable(async () => {
    try {
      const repo = await fetchGithubJson(`https://api.github.com/repos/${GITHUB_REPOSITORY}`, {
        headers: { Accept: 'application/vnd.github+json' }
      });
      if (!validCount(repo?.stargazers_count)) throw new Error('Invalid GitHub star count');
      stars = repo.stargazers_count;
      synced = true;
      save(STARS_KEY, stars);
    } catch (error) {
      synced = false;
      if (!scope.disposed) onError(error);
    }
  });
  // This is a published milestone, not a live counter across video platforms.
  const refreshViews = refreshable(async () => {
    try {
      const stats = await fetchGithubJson(PROJECT_STATS_URL);
      if (validCount(stats?.contentViewsMinimum) && stats.contentViewsMinimum > views) {
        views = stats.contentViewsMinimum;
        save(VIEWS_KEY, views);
      }
    } catch { /* Keep the latest published milestone offline. */ }
  });
  function loadGithubActivity(force = false) {
    if (scope.disposed) return;
    render();
    return Promise.all([refreshStars(force), root?.getElementById?.('donationViews') && refreshViews(force)]);
  }
  const refreshVisible = () => { if (!root?.hidden) void loadGithubActivity(); };
  bindEvent(root, 'visibilitychange', refreshVisible);
  bindEvent(windowRef, 'online', () => void loadGithubActivity(true));
  bindEvent(windowRef, 'pagehide', () => scope.dispose());
  if (windowRef?.setInterval) scope.interval(refreshVisible, REFRESH_MS);

  return Object.freeze({ dispose: scope.dispose, loadGithubActivity, openExternalUrl });
}
