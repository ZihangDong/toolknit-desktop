import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { APPEARANCE_STORAGE_KEY, createThemePalette } from '../../src/app/theme-palette.js';

const asRgb = color => `rgb(${[1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16)).join(', ')})`;

export async function checkUpdateDialogTheme(browser, url, output) {
  await mkdir(output, { recursive: true });
  const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  const currentTag = `v${version}`;
  const latestTag = `v${Number(version.split('.')[0]) + 1}.0.0`;
  const errors = [];
  for (const mode of ['light', 'dark']) {
    for (const [language, preset] of [['zh', 'neutral'], ['en', 'neutral'], ['en', 'blue']]) {
      const appearance = { version: 1, mode, preset };
      const colors = createThemePalette(appearance);
      const context = await browser.newContext({ viewport: { width: 1400, height: 887 }, reducedMotion: 'reduce' });
      try {
        await context.route('**/*', route => {
          const target = new URL(route.request().url());
          if (target.origin === new URL(url).origin) return route.continue();
          return route.fulfill({ status: 200, contentType: 'application/json',
            body: target.pathname.endsWith('/tags') ? JSON.stringify([{ name: latestTag }]) : '{}' });
        });
        await context.addInitScript(({ appearance, language, storageKey }) => {
          if (appearance.preset === 'neutral') localStorage.setItem('toolknit.theme.v3', appearance.mode);
          else localStorage.setItem(storageKey, JSON.stringify(appearance));
          localStorage.setItem('toolknit-lang', language);
        }, { appearance, language, storageKey: APPEARANCE_STORAGE_KEY });
        const page = await context.newPage();
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (message.text().includes('Blocked aria-hidden')) errors.push(message.text()); });
        await page.goto(url);
        await page.waitForFunction(() => !document.querySelector('#appStartupMask') && document.querySelector('#homeToolGrid .tool-result-card'));
        await page.locator('#homeV2Settings').click();
        const versionLabel = page.locator('#versionUpdateStatus');
        const installed = (language === 'zh' ? '当前版本 ' : 'Current version ') + version;
        assert.equal(await versionLabel.textContent(), installed);
        await page.locator('#checkVersionUpdateBtn').click();
        const dialog = page.locator('#updateDialog');
        await page.locator('.app-toast-message').filter({ hasText: latestTag.slice(1) }).waitFor();
        assert.equal(await versionLabel.textContent(), installed);
        assert.equal(await dialog.isVisible(), false, 'manual checks only show a toast');
        await page.locator('#openAvailableUpdateBtn').click();
        await dialog.waitFor({ state: 'visible' });
        assert.equal(await page.locator('html').getAttribute('data-theme'), mode);
        assert.equal(await page.locator('html').getAttribute('data-palette'), preset);
        assert.equal(await dialog.evaluate(node => node.matches(':modal')), true);
        assert.equal(await dialog.locator('[data-update-current]').textContent(), currentTag);
        assert.equal(await dialog.locator('[data-update-latest]').textContent(), latestTag);
        assert.equal(await dialog.locator('button:visible').count(), 2, 'Download and close are available in a browser');
        assert.ok(await dialog.locator('[data-update-close]').getAttribute('aria-label'), 'Close has an accessible label');
        const rocket = dialog.locator('.update-dialog-symbol svg');
        const download = dialog.locator('[data-update-download]');
        assert.equal(await rocket.evaluate(node => getComputedStyle(node).stroke),
          asRgb(colors['--tk-accent']), 'Rocket stroke follows the active palette');
        assert.equal(await download.evaluate(node => getComputedStyle(node).backgroundColor),
          asRgb(colors['--tk-accent']), 'Download uses the active accent');
        assert.equal(await download.evaluate(node => getComputedStyle(node).color),
          asRgb(colors['--tk-on-accent']), 'Download text uses the matching foreground');
        assert.equal(await download.evaluate(node => getComputedStyle(node).outlineStyle), 'none', 'Automatic focus has no outline');
        assert.equal(await rocket.evaluate(node => getComputedStyle(node).animationName), 'none', 'Reduced motion disables the loop');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await rocket.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.ready)));
        const motion = await rocket.evaluate(node => {
          const animation = node.getAnimations()[0];
          animation.pause();
          animation.currentTime = 0;
          const start = getComputedStyle(node).transform;
          animation.currentTime = 1344;
          const middle = getComputedStyle(node).transform;
          animation.play();
          return { start, middle, iterations: animation.effect.getTiming().iterations };
        });
        assert.notEqual(motion.start, motion.middle, 'Rocket visibly moves through the loop');
        assert.equal(motion.iterations, Infinity, 'Rocket animation repeats');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        for (const [width, height] of [[1400, 887], [1024, 480], [720, 480], [390, 740]]) {
          await page.setViewportSize({ width, height });
          const metrics = await dialog.evaluate(node => {
            const r = node.getBoundingClientRect(), s = getComputedStyle(node);
            return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, scroll: node.scrollWidth, width: node.clientWidth,
              background: s.backgroundColor, foreground: s.color };
          });
          assert.ok(metrics.x >= 0 && metrics.y >= 0 && metrics.right <= width && metrics.bottom <= height);
          assert.ok(Math.abs(metrics.x - (width - (metrics.right - metrics.x)) / 2) <= 1, 'Dialog is horizontally centered');
          assert.ok(Math.abs(metrics.y - (height - (metrics.bottom - metrics.y)) / 2) <= 1, 'Dialog is vertically centered');
          assert.ok(metrics.scroll <= metrics.width + 1, 'No horizontal overflow');
          assert.equal(metrics.background, asRgb(colors['--tk-page-bg']));
          assert.equal(metrics.foreground, asRgb(colors['--tk-ink']));
          await page.screenshot({ path: path.join(output, `${mode}-${preset}-${language}-${width}x${height}.png`) });
        }
        await page.keyboard.press('Escape');
        assert.equal(await dialog.evaluate(node => node.open), false, 'Escape dismisses the update');
        await page.locator('#openAvailableUpdateBtn').click();
        await dialog.waitFor({ state: 'visible' });
        await page.mouse.click(2, 2);
        assert.equal(await dialog.evaluate(node => node.open), true, 'Backdrop cannot dismiss');
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-update-close')), true);
        await page.keyboard.press('Shift+Tab');
        assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-update-download')), true);
        await page.locator('#settingsBack').evaluate(node => node.focus());
        assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-update-download')), true, 'Native modal prevents background focus');
        // Exercise the same public check action twice; there must still be one modal.
        await page.locator('#checkVersionUpdateBtn').evaluate(node => node.click());
        assert.equal(await page.locator('dialog:modal').count(), 1);
        // Browser opener returns true; native opener failures are tested separately.
        await page.evaluate(() => { window.open = () => null; });
        await dialog.locator('[data-update-download]').click();
        await page.waitForFunction(() => document.querySelector('.update-dialog-status').textContent.length > 0);
        assert.equal(await dialog.evaluate(node => node.open), true, 'Opening the download page keeps the prompt visible');
        assert.ok(await dialog.locator('.update-dialog-status').textContent());
        await dialog.locator('[data-update-close]').click();
        assert.equal(await dialog.evaluate(node => node.open), false, 'X dismisses the update');
        assert.equal(await page.locator('body').evaluate(node => node.classList.contains('update-dialog-open')), false, 'Closing releases the page');
        await page.locator('#settingsBack').click();
      } finally { await context.close(); }
    }
  }
  assert.deepEqual(errors, []);
  return 'Update modal passed: six theme/palette/language combinations, four viewports, keyboard navigation, Escape/X dismissal, focus recovery, repeated check and download.';
}
