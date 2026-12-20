import { createElement, icons } from '../../shared/icons.js';
import { createFullscreen } from './fullscreen.js';

// All timestamps use the original media clock, including after a cut.
function indexAt(rows, time) {
  let low = 0, high = rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (rows[mid][0] <= time) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low - 1);
}

// Hold samples by time rather than by event count. Skip long static intervals.
// Keep these normalized anchor rules in sync with screen_recording/zoom.rs.
export function planCamera(segments, points) {
  if (!points.length || segments.every(([, z]) => z === 1)) return [[0, .5, .5]];
  const anchors = [[0, points[0][1] / 10000, points[0][2] / 10000]];
  let i = 0, j = 0;
  const sample = at => points[indexAt(points, at)];
  for (let ms = 0; ; ms += 50) {
    while (i + 1 < points.length && points[i+1][0] <= ms) i++;
    while (j + 1 < segments.length && segments[j+1][0] <= ms) j++;
    const a = points[i], b = sample(ms + 100), c = sample(ms + 250);
    const z = segments[j][1], last = anchors.at(-1);
    const axis = n => {
      if (z === 1) return c[n] / 10000;
      const focus = Math.min(1 - .5 / z, Math.max(.5 / z, last[n]));
      const delta = p => (p[n] / 10000 - focus) * z;
      const d = delta(a), sign = Math.sign(d);
      // A fast excursion must not pull the camera back and forth. For a
      // sustained drag aim ahead, leaving some room in the travel direction.
      if (Math.abs(d) <= .35 + 1e-9 || sign * delta(b) < .22 ||
          sign * delta(c) < .22) return last[n];
      const destination = c[n] / 10000;
      return Math.abs(d) >= .46 ? destination : destination - sign * .12 / z;
    };
    const x = axis(1), y = axis(2);
    if (x !== last[1] || y !== last[2]) anchors.push([ms, x, y]);
    const next = Math.min(points[i+1]?.[0] ?? Infinity, segments[j+1]?.[0] ?? Infinity);
    if (!Number.isFinite(next)) break;
    ms = Math.max(ms, Math.ceil(next / 50) * 50 - 300);
  }
  return anchors;
}

function ease(t) {
  return t * t * t * (10 + t * (6 * t - 15));
}

// Blend steps in log space. Adjacent windows may overlap on short clips;
// bounding differences in their radii keeps step weights ordered.
export function zoomFrame(segments, anchors, ms) {
  const i = indexAt(segments, ms - 550);
  let log = Math.log(segments[i][1]);
  for (let j = i + 1; j < segments.length && segments[j][0] <= ms + 550; j++) {
    const [at, z] = segments[j], prev = segments[j-1][1];
    if (prev === z) continue;
    const delta = Math.log(z / prev);
    const room = Math.min(at - segments[j-1][0], (segments[j+1]?.[0] ?? Infinity) - at) / 2;
    const base = delta > 0 ? 425 : 375;
    const radius = Math.floor(Math.max(450 - room, Math.min(450 + room,
      base + Math.min(1, Math.abs(delta) / Math.log(3)) * (delta > 0 ? 125 : 100))));
    const t = Math.min(1, Math.max(0, (ms - at + radius) / (2 * radius)));
    log += delta * ease(t);
  }
  const factor = Math.max(1, Math.round(Math.exp(log) * 1e10) / 1e10);
  const k = indexAt(anchors, ms - 500);
  let [, cx, cy] = anchors[k];
  for (let p = k + 1; p < anchors.length && anchors[p][0] < ms + 300; p++) {
    const mix = ease((ms + 300 - anchors[p][0]) / 800);
    cx += (anchors[p][1] - anchors[p-1][1]) * mix;
    cy += (anchors[p][2] - anchors[p-1][2]) * mix;
  }
  const axis = c => Math.min(factor - 1, Math.max(0, c * factor - .5));
  return { factor, x: axis(cx), y: axis(cy) };
}

export function createZoomTrack({ find, media, tr, clock, scope, isTauri, onViewing, selection, getCuts }) {
  const panel = find('editor'), lane = find('segments'), seek = find('seek');
  const select = find('segment'), presets = find('zoom').querySelectorAll('[data-rec-factor]');
  const playButtons = [find('toggle-play'), find('viewer-play')];
  let segments = [[0, 1]], points = [], duration = 0, chosen = 0;
  const head = find('timeline').querySelector('.rec-head'), timeLabel = find('time');
  const rate = find('export-rate'), rateField = find('export-rate-field');
  let shots = [];
  function planShots() {
    shots = segments.filter((s, i) => !i || s[1] !== segments[i-1][1]);
    anchors = planCamera(shots, points);
  }
  let lastUi = -Infinity, magnification = 1, anchors = [];
  const rail = find('rail'), scrub = find('scrub'), timeline = find('timeline');
  function scaleRail(next) {
    magnification = Math.max(1, Math.min(64, next));
    const ticks = (duration < 4000 || rail.clientWidth < 340 ? 2 : 4) * magnification;
    timeline.style.width = (magnification * 100) + '%';
    find('in').disabled = magnification === 64;
    find('out').disabled = magnification === 1;
    find('ruler').replaceChildren(...Array.from({length: ticks + 1}, (_, i) => {
      const tick = document.createElement('span');
      const at = Math.round(duration * i / ticks);
      tick.style.left = (i * 100 / ticks) + '%';
      tick.textContent = (at % 1000 ? format(at).replace(/0+$/, '') : clock(at)).replace(/^00:/, '');
      return tick;
    }));
    rail.scrollLeft = now() / duration * rail.scrollWidth - rail.clientWidth / 2;
    scheduleStrip();
  }
  for (const [key, step] of [['in', 2], ['out', .5]]) {
    scope.event(find(key), 'click', () => scaleRail(magnification * step));
  }
  scope.event(find('volume'), 'input', event => {
    media.volume = event.target.valueAsNumber;
    media.muted = media.volume === 0;
    sync();
  });
  let frame = 0, busy = false, strip = null;
  const now = () => Math.min(duration, Math.round(media.currentTime * 1000) || 0);
  const viewer = createFullscreen({ find, media, scope, isTauri, onViewing, toggle, tr,
    seekTo: ms => {
      const [from, to] = selection();
      let time = Math.max(from, Math.min(to, Math.round(ms)));
      for (const [left, right] of getCuts()) if (time >= left && time < right) time = Math.min(to, right);
      seekTo(time);
      updateControls();
    }
  });
  const endOf = i => segments[i + 1]?.[0] ?? duration;
  const format = ms => clock(ms) + '.' + String(ms % 1000).padStart(3, '0');
  const percent = ms => (ms / duration * 100) + '%';
  const splitAllowed = ms => {
    const i = indexAt(segments, ms);
    return segments.length < 10000 && ms - segments[i][0] >= 100 && endOf(i) - ms >= 100;
  };

  function paint(time) {
    const { factor, x, y } = zoomFrame(shots, anchors, time);
    media.style.transform = factor === 1 ? '' : 'translate(' + (-x * 100) + '%, ' + (-y * 100) + '%) scale(' + factor + ')';
    head.style.transform = 'translateX(' + percent(time) + ')';
  }

  function sync(stamp) {
    if (!duration) return;
    const time = now();
    paint(time);
    // Keep the camera and playhead on the display clock. Limit form and text updates.
    if (typeof stamp === 'number' && stamp - lastUi < 60) return;
    lastUi = performance.now();
    seek.value = scrub.value = String(time);
    timeLabel.textContent = format(time) + ' / ' + format(duration);
    find('edit-time').textContent = timeLabel.textContent;
    if (!media.paused && magnification > 1) {
      const x = time / duration * rail.scrollWidth;
      if (x < rail.scrollLeft || x > rail.scrollLeft + rail.clientWidth) rail.scrollLeft = x - rail.clientWidth * .15;
    }
    viewer.sync(time, timeLabel.textContent);
    find('split').disabled = busy || !splitAllowed(time);
    const label = tr(media.paused ? 'playEdit' : 'pauseEdit');
    for (const button of playButtons) {
      if (button.title === label) continue;
      button.title = label;
      button.setAttribute('aria-label', label);
      const icon = createElement(media.paused ? icons.Play : icons.Pause);
      icon.setAttribute('aria-hidden', 'true');
      button.replaceChildren(icon);
    }
    const mute = find('mute'), value = tr(media.muted ? 'unmuteEdit' : 'muteEdit');
    if (mute.textContent !== value) mute.textContent = value;
  }

  function seekTo(ms) {
    media.currentTime = Math.max(0, Math.min(duration, ms)) / 1000;
    sync();
  }

  function follow(stamp) {
    frame = 0;
    if (!duration || media.paused) return;
    const [from, to] = selection();
    const current = now();
    let time = Math.max(current, from);
    for (const [left, right] of getCuts()) if (time >= left && time < right) time = right;
    if (time >= to) {
      media.pause();
      seekTo(to);
      return;
    }
    if (time !== current) seekTo(time);
    sync(stamp);
    frame = requestAnimationFrame(follow);
  }

  function updateControls() {
    if (!duration) return;
    rateField.hidden = !segments.some(s => s[1] !== 1);
    rate.disabled = busy;
    const z = segments[chosen][1];
    select.value = String(chosen);
    for (const button of presets) {
      button.disabled = busy;
      button.setAttribute('aria-pressed', String(Number(button.dataset.recFactor) === z));
    }
    find('merge').disabled = busy || !chosen;
    find('reset-zoom').disabled = busy || z === 1;
    select.disabled = busy;
    for (const button of lane.children) {
      button.disabled = busy;
      button.setAttribute('aria-pressed', String(Number(button.dataset.index) === chosen));
    }
    sync();
  }

  function describe(i) {
    const [start, z] = segments[i];
    const label = format(start) + ' – ' + format(endOf(i)) + ' · ' + z + '×';
    const button = lane.children[i];
    button.firstElementChild.textContent = z + '×';
    button.title = label;
    button.setAttribute('aria-label', label);
    select.options[i].textContent = label;
  }

  function rebuild() {
    planShots();
    lane.replaceChildren();
    select.replaceChildren();
    segments.forEach(([left], i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.index = String(i);
      button.append(document.createElement('span'));
      button.style.width = percent(endOf(i) - left);
      lane.append(button);
      select.add(new Option('', String(i)));
      describe(i);
    });
    updateControls();
  }

  function choose(i, time) {
    if (!duration || busy || !segments[i]) return;
    media.pause();
    chosen = i;
    seekTo(time ?? Math.floor((segments[i][0] + endOf(i)) / 2));
    updateControls();
  }

  function change(z) {
    if (busy || !duration || !Number.isInteger(z * 2) || z < 1 || z > 3 || segments[chosen][1] === z) return;
    media.pause();
    segments[chosen][1] = z;
    planShots();
    describe(chosen);
    updateControls();
  }

  function render(locked) {
    busy = locked;
    if (!duration) return;
    const [from, to] = selection();
    const removed = [[0, from], ...getCuts(), [to, duration]];
    find('cut-shading').replaceChildren(...removed.filter(([l, r]) => r > l).map(([l, r]) => {
      const region = document.createElement('span');
      region.style.left = percent(l);
      region.style.width = percent(r - l);
      return region;
    }));
    select.setAttribute('aria-label', tr('zoomSection'));
    find('zoom').setAttribute('aria-label', tr('zoomFactor'));
    seek.setAttribute('aria-label', tr('zoomSeek'));
    scrub.setAttribute('aria-label', tr('zoomSeek'));
    for (const [key, title] of [['in','timelineIn'], ['out','timelineOut']]) {
      find(key).title = tr(title);
      find(key).setAttribute('aria-label', tr(title));
    }
    find('viewer-seek').setAttribute('aria-label', tr('zoomSeek'));
    find('zoom-hint').textContent = tr(points.length ? 'zoomFollow' : 'zoomCenter');
    updateControls();
  }

  // Decode a bounded strip around the viewport, not a day-long film at 64x.
  let stripTimer = 0, coverage = null;
  function scheduleStrip() {
    clearTimeout(stripTimer);
    if (!duration || !rail.clientWidth) return;
    if (coverage && coverage.width === rail.scrollWidth && coverage.left <= rail.scrollLeft
      && coverage.right >= rail.scrollLeft + rail.clientWidth) return;
    stripTimer = setTimeout(thumbnails, 90);
  }
  scope.event(rail, 'scroll', scheduleStrip, { passive: true });
  const observer = new ResizeObserver(scheduleStrip);
  observer.observe(rail);
  scope.use(() => observer.disconnect());

  function stopStrip() {
    if (!strip) return;
    const old = strip;
    strip = null;
    old.onloadeddata = old.onseeked = old.oncanplay = old.onerror = null;
    old.removeAttribute('src');
    old.load();
  }

  function thumbnails() {
    if (!duration || !media.videoWidth || !media.src || !rail.clientWidth) return;
    stopStrip();
    const total = timeline.clientWidth, viewport = rail.clientWidth;
    const countAll = Math.max(1, Math.ceil(total / 70));
    const step = total / countAll;
    const first = Math.max(0, Math.floor((rail.scrollLeft - viewport / 2) / step));
    const last = Math.min(countAll, Math.ceil((rail.scrollLeft + viewport * 1.5) / step));
    coverage = { width: total, left: first * step, right: last * step };
    const canvas = find('frames'), ctx = canvas.getContext('2d', { willReadFrequently: true });
    const count = last - first, height = 92, width = Math.round(step * 2);
    canvas.width = count * width;
    canvas.height = height;
    canvas.style.left = percent(duration * first / countAll);
    canvas.style.width = percent(duration * count / countAll);
    const video = document.createElement('video');
    strip = video;
    video.muted = true;
    let i = 0, canSample = true;
    const next = () => { video.currentTime = duration / 1000 * (first + i + .5) / countAll; };
    video.onloadeddata = () => {
      video.onloadeddata = null;
      next();
    };
    video.onerror = stopStrip;
    const draw = (retry = 0) => {
      if (strip !== video) return;
      const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
      const w = width / scale, h = height / scale;
      ctx.drawImage(video, (video.videoWidth - w) / 2, (video.videoHeight - h) / 2, w, h, i * width, 0, width, height);
      if (canSample && retry < 5) {
        try {
          if (!ctx.getImageData(i * width + 1, 1, 1, 1).data[3]) {
            requestAnimationFrame(() => draw(retry + 1));
            return;
          }
        } catch {
          // The native asset origin may permit drawing but prohibit pixel reads.
          canSample = false;
          requestAnimationFrame(() => draw(retry + 1));
          return;
        }
      }
      if (++i < count) next();
      else stopStrip();
    };
    // WebView2 may fire seeked before its compositor has a drawable frame.
    video.onseeked = () => {
      const ready = () => {
        video.oncanplay = null;
        requestAnimationFrame(() => draw());
      };
      if (video.readyState >= 2) ready();
      else video.oncanplay = ready;
    };
    video.src = media.src;
  }

  function reset() {
    viewer.reset();
    find('toggle-play').disabled = find('mute').disabled = scrub.disabled = true;
    find('fullscreen').disabled = true;
    cancelAnimationFrame(frame);
    clearTimeout(stripTimer);
    coverage = null;
    stopStrip();
    duration = frame = chosen = 0;
    segments = [[0, 1]];
    points = anchors = shots = [];
    lastUi = -Infinity;
    media.style.transform = '';
    rate.value = '0';
    rateField.hidden = true;
    media.muted = false;
    panel.hidden = true;
    lane.replaceChildren();
    select.replaceChildren();
    find('frames').width = 1;
    scrub.value = seek.value = '0';
    timeLabel.textContent = find('edit-time').textContent = '';
  }

  function load(trail) {
    reset();
    duration = Math.round(media.duration * 1000);
    if (!Number.isFinite(duration) || duration < 1) { duration = 0; return; }
    points = Array.isArray(trail) ? trail : [];
    const aspect = media.videoWidth && media.videoHeight ? media.videoWidth / media.videoHeight : 16 / 9;
    find('viewport').style.setProperty('--aspect', String(aspect));
    seek.max = scrub.max = String(duration);
    panel.hidden = false;
    scaleRail(1);
    find('fullscreen').disabled = false;
    find('toggle-play').disabled = find('mute').disabled = scrub.disabled = false;
    rebuild();
    scheduleStrip();
  }

  scope.event(find('split'), 'click', () => {
    const time = now();
    if (busy || !splitAllowed(time)) return;
    media.pause();
    const i = indexAt(segments, time);
    segments.splice(i + 1, 0, [time, segments[i][1]]);
    chosen = i + 1;
    rebuild();
  });
  scope.event(find('merge'), 'click', () => {
    if (busy || !chosen) return;
    media.pause();
    segments.splice(chosen--, 1);
    rebuild();
  });
  scope.event(lane, 'click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const i = Number(button.dataset.index);
    const box = lane.getBoundingClientRect();
    const time = Math.round((event.clientX - box.left) / box.width * duration);
    choose(i, event.detail ? Math.max(segments[i][0], Math.min(time, endOf(i)-1)) : undefined);
  });
  scope.event(select, 'change', () => choose(Number(select.value)));
  for (const button of presets) scope.event(button, 'click', () => change(Number(button.dataset.recFactor)));
  scope.event(find('reset-zoom'), 'click', () => change(1));
  for (const slider of [seek, scrub]) scope.event(slider, 'input', () => {
    media.pause();
    const ms = Number(slider.value);
    seekTo(ms);
    updateControls();
  });
  scope.event(find('mute'), 'click', () => { media.muted = !media.muted; sync(); });
  async function toggle() {
    if (!duration) return;
    if (!media.paused) { media.pause(); return; }
    const [from, to] = selection();
    if (now() < from || now() >= to - 1) seekTo(from);
    try { await media.play(); } catch { sync(); }
  }
  scope.event(find('toggle-play'), 'click', toggle);
  scope.event(media, 'play', () => { cancelAnimationFrame(frame); follow(); });
  for (const event of ['pause', 'timeupdate', 'seeked', 'ended']) scope.event(media, event, sync);
  return {
    reset, render, load,
    exportRate: () => Number(rate.value),
    snapshot: () => segments,
    edits: () => segments.some(s => s[1] !== 1) ? segments.map(s => [...s]) : []
  };
}
