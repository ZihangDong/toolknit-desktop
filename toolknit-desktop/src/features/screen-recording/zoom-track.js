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

export function zoomFrame(segments, points, ms, duration) {
  const i = indexAt(segments, ms);
  let factor = segments[i][1];
  for (const j of [i, i + 1]) {
    if (!j || j >= segments.length) continue;
    const boundary = segments[j][0], next = segments[j + 1]?.[0] ?? duration;
    const radius = Math.floor(Math.min(200, (boundary - segments[j - 1][0]) / 2, (next - boundary) / 2));
    if (radius > 0 && Math.abs(ms - boundary) <= radius) {
      const t = (ms + radius - boundary) / (2 * radius);
      const before = segments[j - 1][1];
      factor = before + (segments[j][1] - before) * t * t * (3 - 2 * t);
      break;
    }
  }
  const k = indexAt(points, ms), a = points[k] ?? [0, 5000, 5000], b = points[k + 1] ?? a;
  const span = Math.max(1, Math.min(100, b[0] - a[0]));
  const t = Math.min(1, Math.max(0, 1 - (b[0] - ms) / span));
  const axis = n => Math.min(factor - 1, Math.max(0, (a[n] * (1 - t) + b[n] * t) / 10000 * factor - .5));
  return { factor, x: axis(1), y: axis(2) };
}

export function createZoomTrack({ find, media, tr, clock, scope, isTauri, onViewing, selection, getCuts }) {
  const panel = find('editor'), lane = find('segments'), seek = find('seek');
  const select = find('segment'), range = find('zoom'), input = find('factor');
  let segments = [[0, 1]], points = [], duration = 0, chosen = 0;
  const head = find('timeline').querySelector('.rec-head'), timeLabel = find('time');
  const rate = find('export-rate'), rateField = find('export-rate-field');
  let lastUi = -Infinity;
  let frame = 0, busy = false, strip = null;
  const now = () => Math.min(duration, Math.round(media.currentTime * 1000) || 0);
  const viewer = createFullscreen({ find, media, scope, isTauri, onViewing, toggle, tr,
    seekTo: ms => {
      const [from, to] = selection();
      let time = Math.max(from, Math.min(to, Math.round(ms)));
      for (const [left, right] of getCuts()) if (time >= left && time < right) time = Math.min(to, right);
      chosen = indexAt(segments, time);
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
    const { factor, x, y } = zoomFrame(segments, points, time, duration);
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
    seek.value = String(time);
    timeLabel.textContent = format(time) + ' / ' + format(duration);
    viewer.sync(time, timeLabel.textContent);
    find('split').disabled = busy || !splitAllowed(time);
    for (const [key, label] of [['toggle-play', media.paused ? 'playEdit' : 'pauseEdit'], ['mute', media.muted ? 'unmuteEdit' : 'muteEdit']]) {
      const button = find(key), value = tr(label);
      if (button.textContent !== value) button.textContent = value;
    }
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
    const index = indexAt(segments, time);
    if (index !== chosen && !busy) {
      chosen = index;
      updateControls();
    } else sync(stamp);
    frame = requestAnimationFrame(follow);
  }

  function updateControls() {
    if (!duration) return;
    rateField.hidden = !segments.some(s => s[1] !== 1);
    rate.disabled = busy;
    const z = segments[chosen][1];
    select.value = String(chosen);
    input.value = range.value = String(z);
    find('merge').disabled = busy || !chosen;
    find('reset-zoom').disabled = busy || z === 1;
    for (const element of [range, input, select]) element.disabled = busy;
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
    button.textContent = z + '×';
    button.title = label;
    button.setAttribute('aria-label', label);
    select.options[i].textContent = label;
  }

  function rebuild() {
    lane.replaceChildren();
    select.replaceChildren();
    segments.forEach(([left], i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.index = String(i);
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

  function change(value) {
    if (busy || !duration || !Number.isFinite(value) || value < 1 || value > 6) return;
    media.pause();
    const z = Math.round(value * 10) / 10;
    segments[chosen][1] = z;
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
    input.setAttribute('aria-label', tr('zoomFactor'));
    seek.setAttribute('aria-label', tr('zoomSeek'));
    find('viewer-seek').setAttribute('aria-label', tr('zoomSeek'));
    find('zoom-hint').textContent = tr(points.length ? 'zoomFollow' : 'zoomCenter');
    updateControls();
  }

  function stopStrip() {
    if (!strip) return;
    const old = strip;
    strip = null;
    old.onloadedmetadata = old.onseeked = old.onerror = null;
    old.removeAttribute('src');
    old.load();
  }

  function thumbnails() {
    const canvas = find('frames'), ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!media.videoWidth || !media.src) return;
    const video = document.createElement('video');
    strip = video;
    video.muted = true;
    const count = 12, width = canvas.width / count, height = canvas.height;
    let i = 0;
    const next = () => { video.currentTime = duration / 1000 * (i + .5) / count; };
    video.onloadedmetadata = next;
    video.onerror = stopStrip;
    video.onseeked = () => {
      if (strip !== video) return;
      const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
      const w = width / scale, h = height / scale;
      ctx.drawImage(video, (video.videoWidth - w) / 2, (video.videoHeight - h) / 2, w, h, i * width, 0, width, height);
      if (++i < count) next();
      else stopStrip();
    };
    video.src = media.src;
  }

  function reset() {
    viewer.reset();
    find('fullscreen').disabled = true;
    cancelAnimationFrame(frame);
    stopStrip();
    duration = frame = chosen = 0;
    segments = [[0, 1]];
    points = [];
    media.style.transform = '';
    rate.value = '0';
    rateField.hidden = true;
    media.muted = false;
    panel.hidden = true;
    lane.replaceChildren();
    select.replaceChildren();
    find('frames').width = 1200;
  }

  function load(trail) {
    reset();
    duration = Math.round(media.duration * 1000);
    if (!Number.isFinite(duration) || duration < 1) { duration = 0; return; }
    points = Array.isArray(trail) ? trail : [];
    const aspect = media.videoWidth && media.videoHeight ? media.videoWidth / media.videoHeight : 16 / 9;
    find('viewport').style.setProperty('--aspect', String(aspect));
    seek.max = String(duration);
    panel.hidden = false;
    find('fullscreen').disabled = false;
    rebuild();
    thumbnails();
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
  scope.event(range, 'input', () => change(range.valueAsNumber));
  scope.event(input, 'change', () => { change(input.valueAsNumber); updateControls(); });
  scope.event(input, 'keydown', event => { if (event.key === 'Enter') input.blur(); });
  scope.event(find('reset-zoom'), 'click', () => change(1));
  scope.event(seek, 'input', () => {
    media.pause();
    const ms = Number(seek.value);
    chosen = indexAt(segments, ms);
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
    edits: () => segments.some(s => s[1] !== 1) ? segments.map(s => [...s]) : []
  };
}
