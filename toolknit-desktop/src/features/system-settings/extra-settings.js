const timeoutFields = ['ScreenAc', 'SleepAc', 'ScreenDc', 'SleepDc'];
const timeoutChoices = [60, 120, 180, 300, 600, 900, 1200, 1800, 3600, 7200, 0];
const pageScroll = 4294967295;
const modeKey = mode => mode ? `${mode.width}×${mode.height} @ ${mode.hz} Hz` : '';

export function initExtraSettings({ find, scope, owner, tr, submit, isPending, requestRead, invoke }) {
  let current;
  let displays = [];
  let displayId = '';
  let modeId = '';
  let screens = [];
  let brightnessId = '';
  let brightnessPending = false;
  let brightnessKnown = false;
  let brightnessError = '';
  let open = false;
  let awake = null;
  let preview = null;
  let timer;
  let clicked = false;

  function options(name, items, value) {
    const select = find(name);
    const signature = JSON.stringify(items);
    if (select.dataset.options !== signature) {
      select.replaceChildren(...items.map(([key, label]) => {
        const option = owner.createElement('option');
        option.value = key;
        option.textContent = label;
        return option;
      }));
      select.dataset.options = signature;
    }
    select.value = value == null ? '' : String(value);
    select.disabled = !items.length;
    return select;
  }

  function range(name, value, key, suffix) {
    const input = find(name);
    input.disabled = value == null;
    if (value != null && !isPending(key)) input.value = value;
    find(`${name}Value`).textContent = value == null ? '—' : `${input.value}${suffix}`;
  }

  function timeoutLabel(seconds) {
    if (!seconds) return tr('never');
    return seconds % 60 ? tr('seconds', { count: seconds }) : tr('minutes', { count: seconds / 60 });
  }

  function renderDisplay() {
    const selected = displays.find(item => item.id === displayId) ?? displays[0];
    if (selected?.id !== displayId) modeId = '';
    displayId = selected?.id ?? '';
    const currentMode = modeKey(selected?.current);
    const modes = (selected?.modes ?? []).map(mode => [modeKey(mode), modeKey(mode)]);
    const currentIsListed = modes.some(([key]) => key === currentMode);
    if (currentMode && !currentIsListed) modes.unshift([currentMode, currentMode]);
    if (!modes.some(([key]) => key === modeId)) modeId = currentMode;
    options('DisplayTarget', displays.map(item => [item.id, item.name]), displayId).disabled = !displays.length || Boolean(preview);
    options('DisplayMode', modes, modeId).disabled = modes.length < 2 || Boolean(preview);
    find('DisplayApply').disabled = !modeId || modeId === currentMode || Boolean(preview) || isPending('previewDisplay');
    find('DisplayUnavailable').hidden = !current?.supported || modes.length >= 2;
    find('DisplayConfirm').hidden = !preview;
    find('DisplayPrompt').textContent = preview ? tr('displayPrompt') : '';
    find('DisplayRevert').disabled = isPending('finishDisplay');
  }

  function remaining(deadline) {
    return Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
  }

  function tick() {
    if (awake) {
      const seconds = remaining(awake.deadline);
      const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      find('AwakeTimer').textContent = tr(awake.screen ? 'awakeScreenTime' : 'awakeTime', { time });
      if (!seconds && !awake.checked) {
        awake.checked = true;
        requestRead();
      }
    }
    if (preview) {
      const seconds = remaining(preview.deadline);
      find('DisplayTimer').textContent = seconds ? tr('displayCountdown', { count: seconds }) : tr('displayExpired');
      find('DisplayKeep').disabled = !seconds || isPending('finishDisplay');
      if (!seconds && !preview.checked) {
        preview.checked = true;
        requestRead();
      }
    }
  }

  function syncTimer() {
    if (open && (awake || preview) && !timer) timer = owner.defaultView.setInterval(tick, 250);
    if ((!open || (!awake && !preview)) && timer) {
      owner.defaultView.clearInterval(timer);
      timer = undefined;
    }
    tick();
  }

  function renderBrightness() {
    const selected = screens.find(screen => screen.id === brightnessId) ?? screens[0];
    brightnessId = selected?.id ?? '';
    options('BrightnessTarget', screens.map((screen, index) => [screen.id, tr('builtInScreen', { number: index + 1 })]), brightnessId)
      .disabled = brightnessPending || !screens.length;
    range('Brightness', selected?.value, 'brightness', '%');
    const slider = find('Brightness');
    slider.disabled = brightnessPending || !selected?.levels?.length;
    find('BrightnessControls').hidden = brightnessKnown && !screens.length;
    find('BrightnessUnavailable').hidden = !current?.supported || !brightnessKnown || Boolean(screens.length);
    find('BrightnessError').hidden = !brightnessError;
    find('BrightnessError').textContent = brightnessError ? tr(`error.${brightnessError}`) : '';
  }

  function render(next) {
    const oldPreview = preview?.id;
    if (current !== next) {
      current = next;
      awake = next?.awake ? { ...next.awake, deadline: performance.now() + next.awake.remainingMs } : null;
      preview = next?.displayPreview ? {
        ...next.displayPreview,
        deadline: performance.now() + next.displayPreview.remainingMs,
        checked: next.displayPreview.id === oldPreview && preview.checked
      } : null;
      displays = next?.displays ?? [];
    }
    range('DoubleClick', current?.doubleClick, 'doubleClick', ' ms');
    find('ClickResult').textContent = clicked ? tr('clickResult') : '';
    find('ClickTest').disabled = current?.doubleClick == null;
    const wheel = current?.wheel;
    const wheelValues = [...new Set([1, 2, 3, 4, 5, 6, 8, 10, pageScroll, ...(wheel == null ? [] : [wheel])])];
    options('Wheel', wheel == null ? [] : wheelValues.map(value => [value, value === pageScroll ? tr('onePage') : tr('lines', { count: value })]), wheel);
    find('Balance').hidden = !current?.balance;
    range('Left', current?.balance?.left, 'left', '%');
    range('Right', current?.balance?.right, 'right', '%');
    const timeouts = current?.power?.timeouts;
    for (const name of timeoutFields) {
      const setting = name[0].toLowerCase() + name.slice(1);
      const value = timeouts?.[setting];
      const selection = find(name);
      const values = [...new Set([...timeoutChoices, ...(value == null ? [] : [value])])];
      options(name, value == null ? [] : values.map(seconds => [seconds, timeoutLabel(seconds)]), isPending(setting) ? selection.value : value);
      selection.disabled ||= isPending('powerPlan');
    }
    find('BatteryTimeouts').hidden = timeouts?.screenDc == null && timeouts?.sleepDc == null;
    const duration = find('AwakeDuration');
    options('AwakeDuration', [30, 60, 120].map(minutes => [minutes, tr('minutes', { count: minutes })]), duration.value || '30');
    duration.disabled = !current?.supported;
    find('AwakeScreen').disabled = !current?.supported;
    find('AwakeStart').disabled = !current?.supported || isPending('startAwake') || isPending('stopAwake');
    find('AwakeStop').disabled = !awake || isPending('stopAwake');
    if (!awake) find('AwakeTimer').textContent = '';
    renderDisplay();
    if (open && preview && preview.id !== oldPreview) find('DisplayRevert').focus({ preventScroll: true });
    renderBrightness();
    syncTimer();
  }

  function bindRange(name, suffix, onChange) {
    const input = find(name);
    scope.event(input, 'input', () => { find(`${name}Value`).textContent = `${input.value}${suffix}`; });
    scope.event(input, 'change', () => onChange(input.valueAsNumber));
  }
  bindRange('DoubleClick', ' ms', value => { clicked = false; submit('doubleClick', value); });
  for (const [name, side] of [['Left', 0], ['Right', 1]]) {
    bindRange(name, '%', value => {
      if (current?.balance) submit('channel', value, { side, device: current.balance.device }, name.toLowerCase());
    });
  }
  scope.event(find('ClickTest'), 'dblclick', () => {
    clicked = true;
    find('ClickResult').textContent = tr('clickResult');
  });
  scope.event(find('Wheel'), 'change', event => submit('wheel', Number(event.target.value)));
  for (const name of timeoutFields) {
    const setting = name[0].toLowerCase() + name.slice(1);
    scope.event(find(name), 'change', event => {
      if (current?.power?.active) submit('timeout', undefined,
        { setting, plan: current.power.active, seconds: Number(event.target.value) }, setting);
    });
  }
  scope.event(find('AwakeStart'), 'click', () => submit('startAwake', undefined,
    { minutes: Number(find('AwakeDuration').value), screen: find('AwakeScreen').checked }));
  scope.event(find('AwakeStop'), 'click', () => submit('stopAwake'));
  scope.event(find('DisplayTarget'), 'change', event => {
    displayId = event.target.value;
    modeId = '';
    renderDisplay();
  });
  scope.event(find('DisplayMode'), 'change', event => { modeId = event.target.value; renderDisplay(); });
  scope.event(find('DisplayApply'), 'click', () => {
    const mode = displays.find(item => item.id === displayId)?.modes.find(mode => modeKey(mode) === modeId);
    if (mode) submit('previewDisplay', undefined, { display: displayId, mode });
  });
  const finish = keep => {
    if (preview) submit('finishDisplay', undefined, { id: preview.id, keep });
  };
  scope.event(find('DisplayRevert'), 'click', () => finish(false));
  scope.event(find('DisplayKeep'), 'click', () => finish(true));

  async function brightness(request) {
    if (brightnessPending) return;
    brightnessPending = true;
    brightnessError = '';
    renderBrightness();
    try {
      screens = await invoke('system_brightness', { request });
      brightnessKnown = true;
    } catch {
      brightnessError = request.action === 'set' ? 'write' : 'read';
    } finally {
      brightnessPending = false;
      if (open) renderBrightness();
    }
  }
  scope.event(find('BrightnessTarget'), 'change', event => {
    brightnessId = event.target.value;
    renderBrightness();
  });
  bindRange('Brightness', '%', value => {
    const levels = screens.find(screen => screen.id === brightnessId)?.levels;
    if (!levels?.length) return;
    const nearest = levels.reduce((best, level) => Math.abs(level - value) < Math.abs(best - value) ? level : best);
    void brightness({ action: 'set', id: brightnessId, value: nearest });
  });

  return {
    render,
    open() { open = true; syncTimer(); },
    refreshBrightness() { if (open) void brightness({ action: 'read' }); },
    close() { open = false; clicked = false; finish(false); syncTimer(); }
  };
}
