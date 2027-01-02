import { field, action, num, select, textInput } from './tool.js';
import {
  PLAN_KEY,
  readLocal,
  saveLocal,
  readTimer,
  writeTimer,
  startExpandedReminders,
} from './scheduler.js';

export const UNITS = {
  length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344 },
  area: {
    'm²': 1,
    'km²': 1e6,
    'cm²': 1e-4,
    'mm²': 1e-6,
    'ft²': 0.09290304,
    acre: 4046.8564224,
    ha: 10000,
    亩: 2000 / 3,
  },
  mass: { kg: 1, g: 0.001, mg: 1e-6, t: 1000, lb: 0.45359237, oz: 0.028349523125, 斤: 0.5 },
  volume: {
    L: 1,
    mL: 0.001,
    'm³': 1000,
    'cm³': 0.001,
    'US gal': 3.785411784,
    'UK gal': 4.54609,
    'US fl oz': 0.0295735295625,
  },
  speed: { 'm/s': 1, 'km/h': 1 / 3.6, mph: 0.44704, knot: 0.5144444444444 },
  temperature: { '°C': 1, '°F': 1, K: 1 },
};
export function convertUnit(value, group, from, to) {
  if (!Number.isFinite(value) || !Object.hasOwn(UNITS[group] || {}, from) || !Object.hasOwn(UNITS[group], to))
    throw new Error('输入数值无效');
  if (group === 'temperature') {
    const c = from === '°F' ? ((value - 32) * 5) / 9 : from === 'K' ? value - 273.15 : value;
    if (c < -273.15 - 1e-9) throw new Error('温度不能低于绝对零度');
    return to === '°F' ? (c * 9) / 5 + 32 : to === 'K' ? c + 273.15 : c;
  }
  return (value * UNITS[group][from]) / UNITS[group][to];
}
const CN = '零壹贰叁肆伍陆柒捌玖',
  EN_SMALL = [
    'zero',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
    'twelve',
    'thirteen',
    'fourteen',
    'fifteen',
    'sixteen',
    'seventeen',
    'eighteen',
    'nineteen',
  ],
  EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function cnGroup(n) {
  let out = '',
    zero = false;
  for (let i = 3; i >= 0; i--) {
    const digit = Math.floor(n / 10 ** i) % 10;
    if (digit) {
      if (zero && out) out += '零';
      out += CN[digit] + ['', '拾', '佰', '仟'][i];
      zero = false;
    } else if (out) zero = true;
  }
  return out;
}
function chineseInteger(n) {
  if (n === 0n) return '零';
  const groups = ['', '万', '亿', '兆', '京'];
  let level = 0,
    parts = [],
    gap = false;
  while (n > 0n) {
    const section = Number(n % 10000n);
    if (section) {
      if (parts.length && (gap || Number(parts[0].number) < 1000)) parts[0].text = '零' + parts[0].text;
      parts.unshift({ number: section, text: cnGroup(section) + groups[level] });
      gap = false;
    } else gap = true;
    n /= 10000n;
    level++;
  }
  return parts.map((p) => p.text).join('');
}
function enGroup(n) {
  let words = [];
  if (n >= 100) {
    words.push(EN_SMALL[Math.floor(n / 100)], 'hundred');
    n %= 100;
  }
  if (n >= 20) {
    words.push(EN_TENS[Math.floor(n / 10)] + (n % 10 ? '-' + EN_SMALL[n % 10] : ''));
  } else if (n) words.push(EN_SMALL[n]);
  return words.join(' ');
}
function englishInteger(n) {
  if (n === 0n) return 'zero';
  let level = 0,
    parts = [];
  const names = ['', 'thousand', 'million', 'billion', 'trillion', 'quadrillion', 'quintillion'];
  while (n > 0n) {
    const group = Number(n % 1000n);
    if (group) parts.unshift([enGroup(group), names[level]].filter(Boolean).join(' '));
    n /= 1000n;
    level++;
  }
  return parts.join(' ');
}
export function numberWords(value) {
  const match = /^([+-]?)(\d{1,18})(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) throw new Error('请输入最多 18 位整数及 2 位小数');
  const whole = BigInt(match[2]),
    cents = Number((match[3] || '').padEnd(2, '0')),
    negative = match[1] === '-' && (whole || cents),
    jiao = Math.floor(cents / 10),
    fen = cents % 10;
  const chinese =
    (negative ? '负' : '') +
    chineseInteger(whole) +
    '元' +
    (cents ? (jiao ? CN[jiao] + '角' : whole ? '零' : '') + (fen ? CN[fen] + '分' : '') : '整');
  const english =
    (negative ? 'minus ' : '') +
    englishInteger(whole) +
    (cents
      ? ' point ' +
        String(cents)
          .padStart(2, '0')
          .split('')
          .map((d) => EN_SMALL[Number(d)])
          .join(' ')
      : '');
  const amount =
    (negative ? 'minus ' : '') +
    englishInteger(whole) +
    (whole === 1n ? ' dollar' : ' dollars') +
    (cents ? ' and ' + englishInteger(BigInt(cents)) + (cents === 1 ? ' cent' : ' cents') : '');
  return { chinese, english, amount };
}
export function percentage(mode, a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error('请输入有效数值');
  switch (mode) {
    case 'part':
      if (!b) throw new Error('总数不能为零');
      return (a / b) * 100;
    case 'change':
      if (!a) throw new Error('原值不能为零');
      return ((b - a) / a) * 100;
    case 'percent':
      return (a * b) / 100;
    case 'discount':
      return a * (1 - b / 100);
    case 'inverse':
      if (!b) throw new Error('百分比不能为零');
      return a / (b / 100);
    default:
      throw new Error('未知计算方式');
  }
}
const format = (n) =>
  Number.isFinite(n) ? Number(n.toPrecision(12)).toLocaleString('en-US', { maximumFractionDigits: 12 }) : '—';
function calculator(ctx) {
  const { tool, controls, workspace, q, value, on, status, bind } = ctx;
  function numeric(id) {
    const input = q(`[data-field="${id}"]`);
    if (!input.value || !input.validity.valid) throw new Error('请输入有效范围内的数值');
    return Number(input.value);
  }
  workspace.innerHTML =
    '<div class="expanded-preview"><div class="expanded-result" data-result></div></div><button type="button" data-action="copy">复制结果</button>';
  let update;
  if (tool.id === 'unit-converter') {
    controls.innerHTML =
      field(
        '类别',
        select('group', [
          ['length', '长度'],
          ['area', '面积'],
          ['mass', '重量'],
          ['volume', '容量'],
          ['speed', '速度'],
          ['temperature', '温度'],
        ]),
      ) +
      field('输入数值', num('value', 1, -1e15, 1e15, 'any')) +
      '<div class="expanded-row"><label>原单位<select data-field="from"></select></label><label>目标单位<select data-field="to"></select></label></div>' +
      action('swap', '交换单位');
    const refresh = () => {
      const units = Object.keys(UNITS[value('group')]);
      for (const [i, id] of ['from', 'to'].entries()) {
        const element = q(`[data-field="${id}"]`);
        element.replaceChildren(...units.map((unit) => new Option(unit, unit)));
        element.selectedIndex = i;
      }
      update();
    };
    update = () => {
      try {
        q('[data-result]').textContent =
          `${format(convertUnit(numeric('value'), value('group'), value('from'), value('to')))} ${value('to')}`;
        status();
      } catch (e) {
        q('[data-result]').textContent = '—';
        status(e.message, true);
      }
    };
    on('[data-field="group"]', 'change', refresh);
    bind('swap', () => {
      const from = q('[data-field="from"]'),
        to = q('[data-field="to"]');
      [from.value, to.value] = [to.value, from.value];
      update();
    });
    refresh();
  } else if (tool.id === 'number-to-words') {
    controls.innerHTML = field('金额或数字', textInput('value', '12345.67'));
    workspace.innerHTML =
      '<h2>人民币大写</h2><div class="expanded-result" data-result></div><h2>英文数字</h2><div class="expanded-result" data-english></div><h2>英文金额（美元）</h2><div class="expanded-result" data-amount></div>' +
      action('copy', '复制人民币大写') +
      action('copy-en', '复制英文数字') +
      action('copy-amount', '复制英文金额');
    update = () => {
      try {
        const result = numberWords(value('value'));
        q('[data-result]').textContent = result.chinese;
        q('[data-english]').textContent = result.english;
        q('[data-amount]').textContent = result.amount;
        status();
      } catch (e) {
        q('[data-result]').textContent = '—';
        q('[data-english]').textContent = '—';
        q('[data-amount]').textContent = '—';
        status(e.message, true);
      }
    };
    bind('copy-en', () => navigator.clipboard.writeText(q('[data-english]').textContent));
    bind('copy-amount', () => navigator.clipboard.writeText(q('[data-amount]').textContent));
  } else {
    controls.innerHTML =
      field(
        '计算方式',
        select('mode', [
          ['part', 'A 占 B 的百分比'],
          ['change', '从 A 到 B 的变化率'],
          ['percent', 'A 的 B%'],
          ['discount', 'A 减去 B%'],
          ['inverse', 'A 是原值的 B%'],
        ]),
      ) +
      field('数值 A', num('a', 100, -1e15, 1e15, 'any')) +
      field('数值 B', num('b', 20, -1e15, 1e15, 'any'));
    update = () => {
      try {
        const mode = value('mode');
        q('[data-result]').textContent =
          format(percentage(mode, numeric('a'), numeric('b'))) +
          (['part', 'change'].includes(mode) ? '%' : '');
        status();
      } catch (e) {
        q('[data-result]').textContent = '—';
        status(e.message, true);
      }
    };
  }
  on(controls, 'input', update);
  on(controls, 'change', update);
  bind('copy', () => navigator.clipboard.writeText(q('[data-result]').textContent));
  update();
}

function timer(ctx) {
  startExpandedReminders();
  let timerState = readTimer();
  const { controls, workspace, q, value, bind, on, cleanup } = ctx;
  controls.innerHTML =
    field(
      '模式',
      select('mode', [
        ['focus', '番茄钟'],
        ['countdown', '倒计时'],
        ['stopwatch', '秒表'],
      ]),
    ) +
    field('分钟', num('minutes', 25, 0.05, 1440, 0.05)) +
    action('start', '开始 / 暂停', true) +
    action('reset', '重置') +
    action('notice', '启用系统通知');
  workspace.innerHTML =
    '<div class="expanded-preview"><div class="expanded-result" data-clock></div></div><p>计时器在应用运行期间继续计时，切换工具后可返回查看。</p>';
  q('[data-field="mode"]').value = timerState.mode;
  q('[data-field="minutes"]').value = timerState.duration / 60000;
  function render() {
    timerState = readTimer();
    const elapsed =
      timerState.mode === 'stopwatch'
        ? timerState.elapsed + (timerState.running ? Date.now() - timerState.started : 0)
        : timerState.running
          ? Math.max(0, timerState.deadline - Date.now())
          : timerState.remaining;
    const seconds = Math.max(0, Math.ceil(elapsed / 1000));
    q('[data-clock]').textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map((x) => String(x).padStart(2, '0'))
      .join(':');
    q('[data-action="start"]').textContent = timerState.running ? '暂停' : '开始';
    q('[data-field="minutes"]').disabled = timerState.running || timerState.mode === 'stopwatch';
  }
  function reset() {
    const minutes = Number(value('minutes'));
    if (!Number.isFinite(minutes) || minutes < 0.05 || minutes > 1440)
      throw new Error('有效分钟范围 0.05–1440');
    timerState = {
      mode: value('mode'),
      running: false,
      remaining: Math.round(minutes * 60000),
      duration: Math.round(minutes * 60000),
      started: 0,
      deadline: 0,
      elapsed: 0,
    };
    writeTimer(timerState);
    render();
  }
  bind('reset', reset);
  on('[data-field="minutes"]', 'change', () => {
    if (!readTimer().running) reset();
  });
  on('[data-field="mode"]', 'change', () => {
    q('[data-field="minutes"]').value = value('mode') === 'focus' ? 25 : 5;
    reset();
  });
  bind('start', () => {
    timerState = readTimer();
    const now = Date.now();
    if (timerState.running) {
      if (timerState.mode === 'stopwatch') timerState.elapsed += now - timerState.started;
      else timerState.remaining = Math.max(0, timerState.deadline - now);
      timerState.running = false;
    } else {
      if (timerState.mode !== 'stopwatch' && timerState.remaining === 0) reset();
      timerState.running = true;
      timerState.started = now;
      timerState.deadline = now + timerState.remaining;
    }
    writeTimer(timerState);
    render();
  });
  bind('notice', () => globalThis.Notification?.requestPermission());
  const interval = setInterval(render, 250);
  cleanup(() => clearInterval(interval));
  render();
}

function planner(ctx) {
  const { controls, workspace, q, value, bind, on, status } = ctx;
  startExpandedReminders();
  const today = new Date();
  const localDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  controls.innerHTML =
    field('日期', '<input type="date" data-field="date">') +
    field('提醒时间（可选）', '<input type="time" data-field="time">') +
    field('待办内容', textInput('title', '', '待办事项')) +
    action('add', '添加日程', true) +
    action('notice', '启用系统通知') +
    action('export', '导出 JSON');
  q('[data-field="date"]').value = localDate;
  workspace.innerHTML = '<h2 data-date></h2><ul class="expanded-list" data-plan></ul>';
  function render() {
    q('[data-date]').textContent = value('date');
    const list = q('[data-plan]');
    list.replaceChildren();
    for (const entry of readLocal(PLAN_KEY, [])
      .filter((item) => item.date === value('date'))
      .sort((a, b) => a.time.localeCompare(b.time))) {
      const li = document.createElement('li'),
        check = document.createElement('input'),
        label = document.createElement('span'),
        remove = document.createElement('button');
      check.type = 'checkbox';
      check.checked = entry.done;
      check.setAttribute('aria-label', '完成');
      label.textContent = `${entry.time || '全天'}  ${entry.title}`;
      label.style.textDecoration = entry.done ? 'line-through' : '';
      remove.textContent = '删除';
      check.onchange = () => {
        saveLocal(
          PLAN_KEY,
          readLocal(PLAN_KEY, []).map((item) =>
            item.id === entry.id ? { ...item, done: check.checked } : item,
          ),
        );
        render();
      };
      remove.onclick = () => {
        saveLocal(
          PLAN_KEY,
          readLocal(PLAN_KEY, []).filter((item) => item.id !== entry.id),
        );
        render();
      };
      li.append(check, label, remove);
      list.append(li);
    }
    if (!list.children.length) list.textContent = '今天没有待办事项';
  }
  on('[data-field="date"]', 'change', render);
  bind('add', () => {
    const title = value('title').trim(),
      date = value('date'),
      time = value('time'),
      plans = readLocal(PLAN_KEY, []);
    if (!title || !date || title.length > 300 || plans.length >= 1000)
      throw new Error('请输入有效的日程（最多 1000 项）');
    plans.push({ id: crypto.randomUUID(), date, time, title, done: false, reminded: false });
    saveLocal(PLAN_KEY, plans);
    q('[data-field="title"]').value = '';
    render();
    status('已添加');
  });
  bind('notice', () => globalThis.Notification?.requestPermission());
  bind('export', () =>
    ctx.save(
      new Blob([JSON.stringify(readLocal(PLAN_KEY, []), null, 2)], { type: 'application/json' }),
      'toolknit-planner.json',
      'Planner',
    ),
  );
  render();
}

const KEY_ROWS = [
  'Escape F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12',
  'Backquote Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace',
  'Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Backslash',
  'CapsLock KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Enter',
  'ShiftLeft KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight',
  'ControlLeft MetaLeft AltLeft Space AltRight ControlRight ArrowLeft ArrowUp ArrowDown ArrowRight',
];
function deviceTest(ctx) {
  const { controls, workspace, q, value, bind, on, cleanup, status } = ctx;
  controls.innerHTML =
    field(
      '检测设备',
      select('device', [
        ['keyboard', '键盘'],
        ['mouse', '鼠标'],
        ['gamepad', '手柄'],
        ['mic', '麦克风'],
        ['camera', '摄像头'],
        ['screen', '屏幕'],
      ]),
    ) +
    action('start', '开始检测', true) +
    action('stop', '停止检测');
  workspace.innerHTML = '<div data-device-content class="expanded-preview" tabindex="0"></div>';
  let deviceScope = null,
    stream = null,
    audioContext = null,
    frame = 0;
  const target = q('[data-device-content]');
  function stop() {
    deviceScope?.abort();
    deviceScope = null;
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    audioContext?.close().catch(() => {});
    audioContext = null;
    cancelAnimationFrame(frame);
    if (document.fullscreenElement === target) document.exitFullscreen().catch(() => {});
    target.style.background = '';
    target.style.color = '';
  }
  async function start() {
    stop();
    const active = (deviceScope = new AbortController()),
      signal = active.signal;
    target.replaceChildren();
    const mode = value('device');
    if (mode === 'keyboard') {
      const keys = document.createElement('div');
      for (const row of KEY_ROWS) {
        const line = document.createElement('div');
        line.className = 'expanded-keys';
        for (const code of row.split(' ')) {
          const key = document.createElement('span');
          key.className = 'expanded-key';
          key.dataset.code = code;
          key.textContent = code.replace(/^Key|^Digit/, '');
          line.append(key);
        }
        keys.append(line);
      }
      target.append(keys);
      const activate = (e, down) => {
        e.preventDefault();
        const key = Array.from(target.querySelectorAll('[data-code]')).find(
          (node) => node.dataset.code === e.code,
        );
        key?.classList.toggle('is-pressed', down);
        status(`${e.code} · ${e.key}`);
      };
      target.addEventListener('keydown', (e) => activate(e, true), { signal });
      target.addEventListener('keyup', (e) => activate(e, false), { signal });
      target.focus();
      return;
    }
    if (mode === 'mouse') {
      const info = document.createElement('div');
      info.className = 'expanded-result';
      info.textContent = '在这里点击、移动或滚动';
      target.append(info);
      let clicks = 0,
        wheel = 0;
      target.addEventListener(
        'pointerdown',
        (e) => {
          info.textContent = `按键 ${e.button} · ${++clicks} 次`;
        },
        { signal },
      );
      target.addEventListener(
        'pointermove',
        (e) => status(`X ${Math.round(e.offsetX)} · Y ${Math.round(e.offsetY)}`),
        { signal },
      );
      target.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          wheel += e.deltaY;
          info.textContent = `滚轮 ${Math.round(wheel)}`;
        },
        { signal, passive: false },
      );
      target.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
      return;
    }
    if (mode === 'gamepad') {
      const report = document.createElement('pre');
      target.append(report);
      const tick = () => {
        if (signal.aborted) return;
        const pads = Array.from(navigator.getGamepads?.() || []).filter(Boolean);
        report.textContent = pads.length
          ? pads
              .map(
                (p) =>
                  `${p.id}\n轴 ${p.axes.map((x) => x.toFixed(2)).join(' · ')}\n按键 ${p.buttons
                    .map((b, i) => (b.pressed ? i : ''))
                    .filter((x) => x !== '')
                    .join(', ')}`,
              )
              .join('\n\n')
          : '连接并按下手柄任意键';
        frame = requestAnimationFrame(tick);
      };
      tick();
      return;
    }
    if (mode === 'screen') {
      const colors = ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#808080'];
      let index = 0;
      target.style.background = colors[0];
      target.style.color = '#888';
      target.textContent = '点击切换颜色；Esc 退出全屏';
      target.addEventListener(
        'click',
        () => {
          index = (index + 1) % colors.length;
          target.style.background = colors[index];
        },
        { signal },
      );
      await target.requestFullscreen?.().catch(() => {});
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前环境无法访问音视频设备');
    const selected = await navigator.mediaDevices.getUserMedia(
      mode === 'mic' ? { audio: true } : { video: true },
    );
    if (signal.aborted) {
      selected.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = selected;
    if (mode === 'camera') {
      const video = document.createElement('video');
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      target.append(video);
      return;
    }
    const meter = document.createElement('meter');
    meter.min = 0;
    meter.max = 1;
    meter.style.width = '90%';
    target.append(meter);
    audioContext = new AudioContext();
    const analyser = audioContext.createAnalyser();
    audioContext.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (signal.aborted) return;
      analyser.getByteTimeDomainData(data);
      meter.value = Math.min(
        1,
        Math.sqrt(data.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / data.length) * 3,
      );
      frame = requestAnimationFrame(tick);
    };
    tick();
  }
  bind('start', start);
  bind('stop', () => {
    stop();
    target.textContent = '检测已停止';
  });
  on('[data-field="device"]', 'change', () => {
    stop();
    target.textContent = '点击开始检测';
  });
  cleanup(stop);
  target.textContent = '选择设备并开始检测';
}

export function mountExpandedTool(ctx) {
  const id = ctx.tool.id;
  if (id === 'focus-timer') return timer(ctx);
  if (id === 'daily-planner') return planner(ctx);
  if (id === 'device-test') return deviceTest(ctx);
  return calculator(ctx);
}
