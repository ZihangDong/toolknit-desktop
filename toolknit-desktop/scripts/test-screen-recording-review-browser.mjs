import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const output = path.resolve('tmp/test-runs', `recording-review-${Date.now()}`);
await mkdir(output, { recursive: true });
const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, entries: [] }, logLevel: 'error', cacheDir: path.join(output, 'vite-cache'),
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch({ headless: true,
  ...(process.env.TOOLKNIT_TEST_BROWSER ? { executablePath: process.env.TOOLKNIT_TEST_BROWSER } : {}) });
const results = [];
const errors = [];

async function fixture(lang = 'zh') {
  const page = await browser.newPage({ viewport: { width: 1024, height: 900 } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/review-fixture', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body></body></html>' }));
  await page.goto(server.resolvedUrls.local[0] + 'review-fixture');
  await page.evaluate(async lang => {
    const [{ default: template }, { createRecordingReview }, { createLifecycleScope }, { default: locale }] = await Promise.all([
      import('/src/features/screen-recording/template.js'), import('/src/features/screen-recording/review.js'),
      import('/src/app/tool-lifecycle.js'), import(`/src/locales/${lang}.json?import`)
    ]);
    await import('/src/styles/index.css');
    await import('/src/features/screen-recording/screen-recording.css');
    document.body.innerHTML = template;
    const overlay = document.querySelector('#screenRecordingOverlay');
    overlay.inert = false;
    overlay.classList.add('visible');
    overlay.setAttribute('aria-hidden', 'false');
    const q = window.q = key => document.querySelector(`[data-rec-${key}]`);
    // Control metadata and IPC timing independently of codecs and installed runtimes.
    q('video').load = () => {};
    q('video').pause = () => {};
    Object.defineProperty(q('video'), 'duration', { get: () => 5 });
    Object.defineProperty(q('video'), 'src', { get: () => '', set() {} });
    const pending = new Map();
    window.qa = { calls: [], dialogs: [], gates: [], available: true, saved: 0, holds: [] };
    const hold = async (key, value) => {
      if (!qa.holds.includes(key)) return value;
      return new Promise((resolve, reject) => pending.set(key, { resolve, reject }));
    };
    qa.release = (key, value, reject = false) => {
      const deferred = pending.get(key);
      if (!deferred) throw Error(`No pending operation: ${key}`);
      pending.delete(key);
      qa.holds = qa.holds.filter(item => item !== key);
      deferred[reject ? 'reject' : 'resolve'](value);
    };
    qa.pending = key => pending.has(key);
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      convertFileSrc: () => '',
      invoke: async (command, args) => {
        if (command === 'plugin:window|is_fullscreen') return !!qa.full;
        if (command === 'plugin:window|set_fullscreen') {
          qa.changes.push(args.value);
          await hold('resize');
          qa.full = args.value;
          return;
        }
        if (command !== 'plugin:dialog|save') throw Error(command);
        qa.dialogs.push(args);
        return hold('saveDialog', 'C:/Videos/output.mp4');
      }
    };
    const scope = qa.scope = createLifecycleScope();
    const tr = key => locale.home.screenRecording[key] ?? key;
    overlay.querySelectorAll('[data-i18n]').forEach(node => {
      node.textContent = node.dataset.i18n.split('.').reduce((value, key) => value?.[key], locale) ?? '';
    });
    const clock = ms => new Date(ms).toISOString().slice(11, 19);
    q('setup').hidden = true;
    qa.changes = [];
    qa.viewing = [];
    qa.review = createRecordingReview({ find: q, scope, tr, clock, isTauri: true,
      onViewing: value => qa.viewing.push(value),
      ensureFfmpegAvailable: () => hold('dependency', qa.available),
      showDependencyGate: options => qa.gates.push(options),
      openLazyTool: async () => ({ raw: { openRecording() {} } }),
      onSaved: () => { qa.saved++; },
      async call(action, fields) {
        qa.calls.push({ action, ...fields });
        if (action === 'previewHistory' || action === 'previewSaved') {
          return hold('preview', { id: fields?.id ?? null, path: `C:/Videos/clip-${fields?.id ?? 'saved'}.mp4`, markers: [1000], chapters: [], cursorTrail: fields?.id === 1 ? [[0,7500,5000],[3000,7500,5000]] : [] });
        }
        if (action === 'defaultVideoPath') return hold('defaultPath', 'C:/Videos/output.mp4');
        if (action === 'playHistory') return hold('player', null);
        if (action === 'estimateTargetSize') return hold('estimate', { quality: 'targetQualityStandard', estimatedBytes: 80000000 });
        if (action === 'exportTargetSize') return hold('export', { bytes: 80000000 });
        return null;
      }
    });
    qa.open = async id => { await qa.review.open(id); q('video').dispatchEvent(new Event('loadedmetadata')); };
    await qa.open(1);
  }, lang);
  return page;
}

const cases = [
  ['Space toggles once on the stage and after segment clicks, never inside a form or dialog', async page => {
    await page.evaluate(() => {
      const video = q('video');
      qa.toggles = 0;
      Object.defineProperty(video, 'paused', { get: () => qa.toggles % 2 === 0 });
      video.play = async () => { qa.toggles++; video.dispatchEvent(new Event('play')); };
      video.pause = () => { if (!video.paused) { qa.toggles++; video.dispatchEvent(new Event('pause')); } };
    });
    await page.keyboard.down('Space');
    await page.keyboard.down('Space');
    await page.keyboard.up('Space');
    assert.equal(await page.evaluate(() => qa.toggles), 1);
    await page.keyboard.press('Space');
    await page.locator('[data-rec-segments] button').first().click();
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => qa.toggles), 3);
    assert.ok(await page.locator('[data-rec-toggle-play] svg').isVisible());
    await page.locator('[data-rec-factor="2.5"]').click();
    await page.keyboard.press('Space');
    await page.keyboard.press('Shift+Space');
    assert.equal(await page.evaluate(() => qa.toggles), 5);
    await page.evaluate(() => { q('extras').open = true; q('target-mb').focus(); });
    await page.keyboard.press('Space');
    await page.evaluate(() => q('discard').showModal());
    await page.keyboard.press('Space');
    await page.evaluate(() => q('discard').close());
    assert.equal(await page.evaluate(() => qa.toggles), 5);
    await page.locator('[data-rec-fullscreen]').click();
    await page.waitForFunction(() => qa.full);
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => qa.toggles), 6);
    assert.ok(await page.locator('[data-rec-viewer-play] svg').isVisible());
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.body.appendChild(document.createElement('button')).focus());
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => qa.toggles), 7);
  }],
  ['pan holds inside the reading zone and discards a short excursion', async page => {
    const evidence = await page.evaluate(async () => {
      const { planCamera, zoomFrame } = await import('/src/features/screen-recording/zoom-track.js');
      return [1.5,2,2.5,3,4,6].map(z => {
        const segments = [[0,z]], anchors = planCamera(segments, [
          [0,5000,5000],[100,5460,4520],[250,9000,5000],[280,4999,4999],[1000,9000,1000],[5000,9000,1000]
        ]);
        const frame = ms => zoomFrame(segments, anchors, ms, 6000);
        const stable = frame(0);
        const rates = [30,60,120,180].every(fps => {
          let previous = stable;
          for (let i=0; i<fps*2; i++) {
            const ms = Math.round(i * 1000 / fps), current = frame(ms);
            if (ms < 700 && (current.x !== stable.x || current.y !== stable.y)) return false;
            if (current.x < previous.x || current.y > previous.y || current.x > z - 1 || current.y < 0) return false;
            previous = current;
          }
          return true;
        });
        return rates && Math.abs(frame(1100).x - Math.min(z - 1, z * .7 - .5)) < 1e-8
          && frame(1500).x === frame(5900).x && frame(1500).y === frame(5900).y;
      });
    });
    assert.deepEqual(evidence, [true,true,true,true,true,true]);
  }],
  ['timeline navigation preserves manual selection and discard requires confirmation', async (page, lang) => {
    await page.evaluate(async lang => {
      const { applyTheme } = await import('/src/app/theme-palette.js');
      applyTheme(document.documentElement, { mode: lang === 'zh' ? 'light' : 'dark', preset: 'custom', customColor: '#905226' });
    }, lang);
    const field = name => page.locator('[data-rec-' + name + ']');
    await page.evaluate(() => {
      q('seek').value = '1500';
      q('seek').dispatchEvent(new Event('input'));
      q('split').click();
      document.querySelector('[data-rec-factor="3"]').click();
      q('scrub').value = '100';
      q('scrub').dispatchEvent(new Event('input'));
    });
    const hasDraft = () => page.evaluate(() => {
      const detail = [];
      window.dispatchEvent(new CustomEvent('toolknit:uninstall-local-work', { detail }));
      return detail.length > 0;
    });
    assert.ok(await hasDraft());
    await field('in').click();
    assert.equal(await field('segment').inputValue(), '1');
    assert.equal(await page.locator('[data-rec-factor="3"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await field('segments').locator('[aria-pressed="true"]').innerText(), '3×');
    await page.screenshot({ path: path.join(output, lang + '-edit.png') });
    assert.ok(await page.evaluate(() => q('rail').scrollWidth > q('rail').clientWidth));
    await field('review-close').click();
    await field('discard').locator('[value="stay"]').click();
    assert.equal(await page.locator('[data-rec-factor="3"]').getAttribute('aria-pressed'), 'true');
    await field('review-close').click();
    await field('discard').locator('[value="leave"]').click();
    await field('review-panel').waitFor({state:'hidden'});
    assert.equal(await hasDraft(), false);
  }],
  ['full screen preserves the zoom track, current time and mute state', async page => {
    const field = name => page.locator('[data-rec-' + name + ']');
    await page.evaluate(() => {
      q('seek').value = '1200';
      q('seek').dispatchEvent(new Event('input'));
      q('split').click();
      document.querySelector('[data-rec-factor="2"]').click();
    });
    await field('fullscreen').click();
    await page.waitForFunction(() => qa.full);
    assert.deepEqual(await field('player').boundingBox(), { x: 0, y: 0, width: 1024, height: 900 });
    await field('viewer-mute').click();
    await page.evaluate(() => {
      q('viewer-seek').value = '2700';
      q('viewer-seek').dispatchEvent(new Event('input'));
    });
    const transform = await page.evaluate(() => q('video').style.transform);
    assert.match(transform, /scale\(2\)/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !qa.full);
    assert.ok(await field('viewer-controls').isHidden());
    assert.equal(await field('segments').locator('button').count(), 2);
    assert.deepEqual(await page.evaluate(() => [q('video').style.transform, q('video').currentTime, q('video').muted]), [transform, 2.7, true]);
    assert.deepEqual(await page.evaluate(() => qa.viewing), [true, false]);
    await field('video').dblclick();
    await page.waitForFunction(() => qa.full);
    await field('exit-fullscreen').click();
    await page.waitForFunction(() => !qa.full);
    assert.deepEqual(await page.evaluate(() => qa.changes), [true, false, true, false]);
  }],
  ['full screen leaves an existing fullscreen host alone and cleans up on replacement', async page => {
    await page.evaluate(() => { qa.full = true; q('fullscreen').click(); });
    await page.locator('[data-rec-exit-fullscreen]').click();
    assert.deepEqual(await page.evaluate(() => qa.changes), []);
    await page.evaluate(() => { qa.full = false; qa.holds.push('resize'); q('fullscreen').click(); });
    await page.waitForFunction(() => qa.pending('resize'));
    await page.evaluate(async () => { await qa.open(2); qa.release('resize'); });
    await page.waitForFunction(() => qa.changes.length === 2 && !qa.full);
    assert.deepEqual(await page.evaluate(() => qa.changes), [true, false]);
    assert.equal(await page.locator('[data-rec-viewer-controls]').isHidden(), true);
  }],
  ['zoom segments follow the cursor, ease across joins and export against the original clock', async page => {
    const seek = ms => page.evaluate(ms => {
      q('seek').value = String(ms);
      q('seek').dispatchEvent(new Event('input'));
    }, ms);
    const factor = value => page.locator('[data-rec-factor="' + value + '"]').click();
    assert.equal(await page.locator('[data-rec-segments] button').count(), 1);
    assert.deepEqual(await page.locator('[data-rec-factor]').allTextContents(), ['1×','1.5×','2×','2.5×','3×']);
    assert.equal(await page.locator('[data-rec-factor][aria-pressed=true]').textContent(), '1×');
    assert.ok(await page.locator('[data-rec-export-rate-field]').isHidden());
    await seek(1000);
    await page.locator('[data-rec-split]').click();
    await factor(1.5);
    const rate = page.locator('[data-rec-export-rate]');
    assert.equal(await rate.inputValue(), '0');
    await rate.selectOption('180');
    await seek(2500);
    await page.locator('[data-rec-split]').click();
    await factor(2);
    await seek(4000);
    await page.locator('[data-rec-split]').click();
    await factor(1);
    assert.deepEqual(await page.locator('[data-rec-segments] button').allTextContents(), ['1×','1.5×','2×','1×']);
    for (const [ms, z] of [[0,1],[1000,Math.sqrt(1.5)],[1800,1.5],[2500,Math.sqrt(3)],[3500,2],[4000,Math.sqrt(2)],[4900,1]]) {
      await seek(ms);
      const transform = await page.evaluate(() => q('video').style.transform);
      if (z === 1) assert.equal(transform, '');
      else assert.ok(Math.abs(Number(transform.match(/scale\(([\d.]+)\)/)?.[1]) - z) < .00001, transform);
      if (z === 2) assert.match(transform, /-100%/);
    }
    await page.locator('[data-rec-trim]').click();
    await page.waitForFunction(() => qa.calls.some(c => c.action === 'trim'));
    assert.deepEqual(await page.evaluate(() => qa.calls.find(c => c.action === 'trim').zoom), [[0,1],[1000,1.5],[2500,2],[4000,1]]);
    assert.equal(await page.evaluate(() => qa.calls.find(c => c.action === 'trim').zoomFrameRate), 180);
    await page.locator('[data-rec-merge]').click();
    assert.equal(await page.locator('[data-rec-segments] button').count(), 3);
    await page.evaluate(() => qa.open(2));
    assert.equal(await page.locator('[data-rec-segments] button').count(), 1);
    await factor(2);
    assert.equal(await rate.inputValue(), '0');
    assert.match(await page.evaluate(() => q('video').style.transform), /-50%/);
    await page.locator('[data-rec-reset-zoom]').click();
    assert.equal(await page.evaluate(() => q('video').style.transform), '');
  }],
  ['chapter dependency check cannot open a dialog after switching recordings', async page => {
    await page.evaluate(() => qa.holds.push('dependency'));
    await page.locator('[data-rec-chapter-export]').click();
    await page.waitForFunction(() => qa.pending('dependency'));
    await page.evaluate(async () => { await qa.open(2); qa.release('dependency', true); });
    await page.waitForFunction(() => !q('estimate-target').disabled);
    assert.equal(await page.evaluate(() => qa.dialogs.length), 0);
  }],
  ['trim dependency check cannot open a dialog after closing the review', async page => {
    await page.evaluate(() => qa.holds.push('dependency'));
    await page.locator('[data-rec-trim]').click();
    await page.waitForFunction(() => qa.pending('dependency'));
    await page.evaluate(() => { qa.review.close(); qa.release('dependency', true); });
    await page.waitForFunction(() => q('trim').disabled);
    // Flush the asynchronous dialog module and default path calls.
    await page.evaluate(async () => { await import('/src/platform/tauri-runtime.js').then(module => module.loadTauriDialog()); });
    assert.equal(await page.evaluate(() => qa.dialogs.length), 0);
    assert.equal(await page.evaluate(() => qa.calls.some(call => call.action === 'defaultVideoPath')), false);
  }],
  ['stale dependency retry cannot export a different recording', async page => {
    await page.evaluate(() => qa.available = false);
    await page.locator('[data-rec-chapter-export]').click();
    await page.waitForFunction(() => qa.gates.length === 1 && !q('estimate-target').disabled);
    await page.evaluate(async () => { await qa.open(2); qa.available = true; await qa.gates[0].openFn(); });
    assert.equal(await page.evaluate(() => qa.calls.some(call => call.action === 'exportChapters')), false);
    assert.equal(await page.evaluate(() => qa.dialogs.length), 0);
  }],
  ['late default path cannot open an export dialog in a new review', async page => {
    await page.evaluate(() => qa.holds.push('defaultPath'));
    await page.locator('[data-rec-chapter-export]').click();
    await page.waitForFunction(() => qa.pending('defaultPath'));
    await page.evaluate(async () => { await qa.open(2); qa.release('defaultPath', 'C:/Videos/output.mp4'); });
    await page.waitForFunction(() => !q('estimate-target').disabled);
    assert.equal(await page.evaluate(() => qa.dialogs.length), 0);
  }],
  ['old player failure cannot replace the new review message', async page => {
    await page.evaluate(() => { qa.holds.push('player'); q('video').dispatchEvent(new Event('error')); });
    await page.locator('[data-rec-open-player]').click();
    await page.waitForFunction(() => qa.pending('player'));
    await page.evaluate(async () => { await qa.open(2); qa.release('player', 'playFailed', true); });
    await page.evaluate(() => Promise.resolve());
    assert.equal(await page.locator('[data-rec-review-message]').textContent(), '');
  }],
  ['trim identifies the previewed file even without history metadata', async page => {
    await page.evaluate(() => qa.open(null));
    await page.locator('[data-rec-trim]').click();
    await page.waitForFunction(() => qa.calls.some(call => call.action === 'trim'));
    assert.equal(await page.evaluate(() => qa.calls.find(call => call.action === 'trim').inputPath), 'C:/Videos/clip-saved.mp4');
  }],
  ['valid estimate, export and chapter save still work', async page => {
    await page.locator('[data-rec-estimate-target]').click();
    await page.waitForFunction(() => !q('export-target').disabled);
    await page.locator('[data-rec-export-target]').click();
    await page.waitForFunction(() => qa.saved === 1);
    await page.locator('[data-rec-chapter-save]').click();
    await page.waitForFunction(() => qa.calls.some(call => call.action === 'saveChapterTitles'));
    assert.equal(await page.evaluate(() => qa.calls.find(call => call.action === 'exportTargetSize').inputPath), 'C:/Videos/clip-1.mp4');
  }],
  ['dependency retry still exports the original recording when its review stays open', async page => {
    await page.evaluate(() => qa.available = false);
    await page.locator('[data-rec-chapter-export]').click();
    await page.waitForFunction(() => qa.gates.length === 1 && !q('estimate-target').disabled);
    await page.evaluate(async () => { qa.available = true; await qa.gates[0].openFn(); });
    assert.equal(await page.evaluate(() => qa.calls.find(call => call.action === 'exportChapters').inputPath), 'C:/Videos/clip-1.mp4');
    assert.equal(await page.evaluate(() => qa.saved), 1);
  }],
  ['closing the review lets a submitted export finish', async page => {
    await page.evaluate(() => qa.holds.push('export'));
    await page.locator('[data-rec-estimate-target]').click();
    await page.waitForFunction(() => !q('export-target').disabled);
    await page.locator('[data-rec-export-target]').click();
    await page.waitForFunction(() => qa.pending('export'));
    await page.evaluate(() => qa.review.close());
    assert.equal(await page.locator('[data-rec-review-panel]').isHidden(), true);
    assert.equal(await page.evaluate(() => qa.pending('export')), true);
    await page.evaluate(() => qa.release('export', { bytes: 80000000 }));
    await page.waitForFunction(() => qa.saved === 1);
    assert.equal(await page.locator('[data-rec-review-panel]').isHidden(), true);
  }],
  ['closing the review while the save dialog is open cannot start an export', async page => {
    await page.evaluate(() => qa.holds.push('saveDialog'));
    await page.locator('[data-rec-trim]').click();
    await page.waitForFunction(() => qa.pending('saveDialog'));
    await page.evaluate(async () => { await qa.open(2); qa.release('saveDialog', 'C:/Videos/output.mp4'); });
    await page.waitForFunction(() => !q('estimate-target').disabled);
    assert.equal(await page.evaluate(() => qa.calls.some(call => call.action === 'trim')), false);
  }],
  ['disposal releases media and prevents a late preview from reopening', async page => {
    await page.evaluate(() => { qa.holds.push('preview'); qa.opening = qa.review.open(2); });
    await page.waitForFunction(() => qa.pending('preview'));
    await page.evaluate(async () => {
      qa.scope.dispose();
      qa.release('preview', { id: 2, path: 'C:/Videos/clip-2.mp4', markers: [] });
      await qa.opening;
    });
    assert.equal(await page.locator('[data-rec-review-panel]').isHidden(), true);
    assert.equal(await page.locator('[data-rec-video]').getAttribute('src'), null);
  }],
  ['target export cannot open a delayed dialog after switching recordings', async page => {
    await page.locator('[data-rec-estimate-target]').click();
    await page.waitForFunction(() => !q('export-target').disabled);
    await page.evaluate(() => qa.holds.push('defaultPath'));
    await page.locator('[data-rec-export-target]').click();
    await page.waitForFunction(() => qa.pending('defaultPath'));
    await page.evaluate(async () => { await qa.open(2); qa.release('defaultPath', 'C:/Videos/output.mp4'); });
    await page.waitForFunction(() => !q('estimate-target').disabled);
    assert.equal(await page.evaluate(() => qa.dialogs.length), 0);
  }]
];

try {
  for (const lang of ['zh', 'en']) {
    for (const [name, run] of cases) {
      const page = await fixture(lang);
      try { await run(page, lang); results.push({ lang, name, passed: true }); }
      catch (error) { results.push({ lang, name, passed: false, error: error.message }); }
      await page.close();
    }
  }
  for (const [lang, theme, width] of [['zh', 'light', 1024], ['en', 'dark', 700]]) {
    const page = await fixture(lang);
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(async theme => {
      const { applyTheme } = await import('/src/app/theme-palette.js');
      applyTheme(document.documentElement, { mode: theme, preset: 'neutral' });
    }, theme);
    assert.equal(await page.locator('[data-rec-review-panel]').evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1), true, 'review fits the viewport');
    await page.locator('[data-rec-review-panel]').screenshot({ path: path.join(output, `${lang}-${theme}-${width}.png`) });
    await page.close();
  }
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ results, errors }, null, 2));
  for (const result of results) console.log(`${result.passed ? 'PASS' : 'FAIL'} ${result.lang}: ${result.name}${result.error ? ': ' + result.error : ''}`);
  console.log(`Evidence: ${output}`);
  assert.deepEqual(errors, [], 'no browser exceptions');
  assert.equal(results.filter(result => !result.passed).length, 0, 'recording review regressions');
} finally {
  await browser.close();
  await server.close();
}
