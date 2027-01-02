export const TIMER_KEY = 'toolknit.expanded.timer.v1';
export const PLAN_KEY = 'toolknit.expanded.plan.v1';
const DEFAULT_TIMER = Object.freeze({
  mode: 'focus',
  running: false,
  remaining: 1500000,
  started: 0,
  deadline: 0,
  elapsed: 0,
  duration: 1500000,
});
let alarm, reminders;

export function readLocal(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
}
export function saveLocal(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}
export function readTimer() {
  const value = readLocal(TIMER_KEY, DEFAULT_TIMER);
  if (
    !['focus', 'countdown', 'stopwatch'].includes(value?.mode) ||
    !['remaining', 'started', 'deadline', 'elapsed'].every(
      (key) => Number.isFinite(value[key]) && value[key] >= 0,
    )
  )
    return { ...DEFAULT_TIMER };
  const duration = Number.isFinite(value.duration) && value.duration >= 3000 && value.duration <= 86400000
    ? value.duration
    : Math.max(3000, Math.min(86400000, value.remaining || (value.mode === 'focus' ? 1500000 : 300000)));
  return { ...value, duration, running: !!value.running };
}
function notice(message) {
  globalThis.window?.showToast?.(message, { kind: 'info' });
  if (globalThis.Notification?.permission === 'granted')
    try {
      new Notification('ToolKnit', { body: message });
    } catch {}
}
function armTimer() {
  clearTimeout(alarm);
  const state = readTimer();
  if (!state.running || state.mode === 'stopwatch') return;
  alarm = setTimeout(
    () => {
      const latest = readTimer();
      if (!latest.running || latest.mode === 'stopwatch') return;
      if (latest.deadline > Date.now()) {
        armTimer();
        return;
      }
      try {
        saveLocal(TIMER_KEY, { ...latest, running: false, remaining: 0 });
        notice(latest.mode === 'focus' ? '专注计时已结束' : '倒计时已结束');
      } catch {}
    },
    Math.max(0, Math.min(2147483647, state.deadline - Date.now())),
  );
}
export function writeTimer(value) {
  saveLocal(TIMER_KEY, value);
  armTimer();
}
function remind() {
  try {
    const plans = readLocal(PLAN_KEY, []);
    if (!Array.isArray(plans)) return;
    let changed = false;
    const due = [];
    for (const item of plans) {
      const time = Date.parse(`${item.date}T${item.time}`);
      if (!item.done && !item.reminded && item.time && Number.isFinite(time) && time <= Date.now()) {
        item.reminded = true;
        changed = true;
        due.push(item.title);
      }
    }
    if (changed) {
      saveLocal(PLAN_KEY, plans);
      if (due.length > 1) notice(`有 ${due.length} 项日程待处理`);
      else notice(`日程提醒：${due[0]}`);
    }
  } catch {}
}
export function startExpandedReminders() {
  if (typeof window === 'undefined') return;
  if (!reminders) {
    armTimer();
    reminders = setInterval(remind, 15000);
  }
}
