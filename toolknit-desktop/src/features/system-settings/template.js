import { toolTopbarMarkup } from '../../shared/tool-page-shell.js';

const text = key => `data-i18n="home.systemSettings.${key}"`;
const widget = (id, icon, title, content) => `<section class="system-settings-widget" aria-labelledby="systemSettings${id}Title">
  <h2 id="systemSettings${id}Title"><i data-lucide="${icon}" aria-hidden="true"></i><span ${text(title)}></span></h2>
  ${content}
  <p class="system-settings-widget-error" data-settings-error="${id}" role="alert" hidden></p>
</section>`;
const range = (id, label, min, max) => `<div class="system-settings-field">
  <label for="systemSettings${id}" ${text(label)}></label>
  <output id="systemSettings${id}Value" for="systemSettings${id}">—</output>
  <input type="range" id="systemSettings${id}" min="${min}" max="${max}" step="1" disabled>
</div>`;
const toggle = (id, label) => `<div class="system-settings-toggle-row">
  <span id="systemSettings${id}Label" ${text(label)}></span>
  <button id="systemSettings${id}" class="settings-switch" type="button" role="switch" aria-checked="false" aria-labelledby="systemSettings${id}Label" disabled><span></span></button>
</div>`;
const select = (id, label) => `<div class="system-settings-field">
  <label for="systemSettings${id}" ${text(label)}></label><select id="systemSettings${id}" disabled></select>
</div>`;
const note = (id, label) => `<p id="systemSettings${id}" class="system-settings-note" ${text(label)} hidden></p>`;
const button = (id, label) => `<button id="systemSettings${id}" class="system-settings-retry" type="button" ${text(label)}></button>`;

export default `<div id="systemSettingsOverlay" class="pdf-merge-overlay pdf-merge-v2 tool-page-v2-light system-settings" data-tool-page-chrome data-tool-help-section="taskbar-appearance" role="dialog" aria-modal="true" aria-labelledby="systemSettingsTitle" aria-hidden="true" inert>
  ${toolTopbarMarkup({ tag: '' })}
  <main class="system-settings-content">
    <h1 id="systemSettingsTitle" ${text('title')}></h1>
    <p id="systemSettingsStatus" class="system-settings-note" role="status" hidden></p>
    <div class="system-settings-notice">
      <p id="systemSettingsError" role="alert" hidden></p>
      <button id="systemSettingsRetry" type="button" class="system-settings-retry" ${text('retry')} hidden></button>
    </div>
    <div class="system-settings-widgets">
      ${widget('Sound', 'volume-2', 'sound', `
        ${range('Volume', 'volume', 0, 100)}
        ${toggle('Mute', 'mute')}
        <p id="systemSettingsAudioUnavailable" class="system-settings-note" ${text('audioUnavailable')} hidden></p>
        <div id="systemSettingsBalance" class="system-settings-fields" hidden>
          ${range('Left', 'left', 0, 100)}
          ${range('Right', 'right', 0, 100)}
        </div>
      `)}
      ${widget('Pointer', 'mouse', 'mouse', `
        ${range('MouseSpeed', 'mouseSpeed', 1, 20)}
        ${range('DoubleClick', 'doubleClick', 1, 5000)}
        ${button('ClickTest', 'clickTest')} <span id="systemSettingsClickResult" role="status"></span>
        ${select('Wheel', 'wheel')}
      `)}
      ${widget('Energy', 'battery-charging', 'power', `
        ${select('PowerPlan', 'powerPlan')}
        <div class="system-settings-fields">
          ${select('ScreenAc', 'screenAc')}${select('SleepAc', 'sleepAc')}
        </div>
        <div id="systemSettingsBatteryTimeouts" class="system-settings-fields" hidden>
          ${select('ScreenDc', 'screenDc')}${select('SleepDc', 'sleepDc')}
        </div>
      `)}
      ${widget('Awake', 'clock', 'awake', `
        ${select('AwakeDuration', 'duration')}
        <label class="system-settings-check"><input type="checkbox" id="systemSettingsAwakeScreen"><span ${text('awakeScreen')}></span></label>
        <div class="system-settings-actions">${button('AwakeStart', 'start')}${button('AwakeStop', 'stop')}
          <span id="systemSettingsAwakeTimer" role="timer"></span>
        </div>
      `)}
      ${widget('Display', 'monitor', 'display', `
        ${select('DisplayTarget', 'monitor')}
        ${select('DisplayMode', 'resolution')}
        ${button('DisplayApply', 'preview')}
        ${note('DisplayUnavailable', 'displayUnavailable')}
        <div id="systemSettingsDisplayConfirm" class="system-settings-confirm" hidden>
          <p id="systemSettingsDisplayPrompt" role="status"></p>
          <p id="systemSettingsDisplayTimer" role="timer"></p>
          <div class="system-settings-actions">${button('DisplayRevert', 'revert')}${button('DisplayKeep', 'keep')}</div>
        </div>
      `)}
      ${widget('BrightnessWidget', 'sun', 'brightness', `
        <div id="systemSettingsBrightnessControls">
          ${select('BrightnessTarget', 'monitor')}
          ${range('Brightness', 'brightness', 0, 100)}
        </div>
        ${note('BrightnessUnavailable', 'brightnessUnavailable')}
        <p id="systemSettingsBrightnessError" class="system-settings-note" role="alert" hidden></p>
      `)}
      ${widget('Appearance', 'panel-bottom', 'appearance', `
        ${toggle('Transparency', 'transparency')}
        <p class="system-settings-note" ${text('transparencyHint')}></p>
        <section class="system-settings-taskbar" aria-labelledby="systemSettingsTaskbarTitle">
          <h3 id="systemSettingsTaskbarTitle" ${text('taskbarTitle')}></h3>
          <div id="systemSettingsTaskbarControls">
            ${toggle('TaskbarCustom', 'taskbarCustom')}
            ${range('TaskbarOpacity', 'taskbarOpacity', 0, 100)}
            <div class="system-settings-toggle-row">
              <label for="systemSettingsTaskbarColor" ${text('taskbarColor')}></label>
              <input id="systemSettingsTaskbarColor" type="color" value="#202020" disabled>
            </div>
            ${button('TaskbarRestore', 'taskbarRestore')}
          </div>
          <p id="systemSettingsTaskbarState" class="system-settings-note" role="status"></p>
          <p id="systemSettingsTaskbarError" class="system-settings-widget-error" role="alert" hidden></p>
        </section>
      `)}
    </div>
  </main>
</div>`;
