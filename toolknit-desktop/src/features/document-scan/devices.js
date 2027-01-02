import { safeStorage } from '../../platform/safe-storage.js';
import { reconcile } from './core.js';
import { sampleScanners } from './demo.js';

const key = 'toolknit.document-scan.devices.v1';
const papers = { 0: 'A4', 1: 'Letter', 3: 'Legal', 10: 'A3', 11: 'A5' };
export function setupDevices({ bridge, q, tr, scope, listen, sync, describe }) {
  let devices = [], found = [], searching = false, message = '', revision = 0;
  try {
    const saved = JSON.parse(safeStorage.getItem(key));
    if (Array.isArray(saved)) devices = saved.filter(item => typeof item?.id === 'string')
      .map(({ id, name, alias, connection, settings, changed }) => ({ id, name, alias, connection, settings, changed }));
  } catch { /* Corrupted preferences can be restored by discovering devices. */ }
  const samples = sampleScanners(tr);
  const preference = safeStorage.getItem(key + '.sampleMode');
  let sampleMode = !bridge.native || (preference === null ? !devices.length : preference === 'true');
  try {
    const saved = JSON.parse(safeStorage.getItem(key + '.samples'));
    if (saved?.id === samples[1].id) samples.reverse();
    for (const sample of samples) {
      sample.settings = saved?.settings?.[sample.id];
      if (typeof saved?.aliases?.[sample.id] === 'string') sample.alias = saved.aliases[sample.id];
    }
  } catch { /* Use the default sample settings. */ }
  const choices = () => sampleMode ? samples : devices;
  const selected = () => choices()[0];
  function persistSamples() {
    safeStorage.setItem(key + '.samples', JSON.stringify({
      id: samples[0].id, settings: Object.fromEntries(samples.map(d => [d.id, d.settings])),
      aliases: Object.fromEntries(samples.map(d => [d.id, d.alias]))
    }));
  }
  function persist() {
    safeStorage.setItem(key, JSON.stringify(devices.map(({ id, name, alias, connection, settings, changed }) =>
      ({ id, name, alias, connection, settings, changed }))));
  }
  function select(item) {
    if (sampleMode) {
      if (samples[0] !== item) samples.reverse();
      persistSamples();
      render();
      return;
    }
    devices = [item, ...devices.filter(d => d.id !== item.id)];
    message = '';
    persist();
    render();
  }
  function options(id, values, current, label) {
    q(id).replaceChildren(...values.map(value => new Option(label(value), String(value), false, value === current)));
  }
  function render() {
    const active = selected();
    q('demo').checked = sampleMode;
    q('demoToggle').hidden = !bridge.native;
    q('demoControls').hidden = !sampleMode;
    q('forget').hidden = q('refresh').hidden = q('found').hidden = sampleMode;
    q('device').replaceChildren(...choices().map(d => {
      if (sampleMode) d.name = tr(d.id === 'demo-front' ? 'frontDesk' : 'finance');
      const state = d.connecting ? 'connecting' : d.sources ? 'online' : 'offline';
      return new Option(`${d.alias || d.name} · ${tr(d.connection)} · ${tr(state)}`, d.id);
    }));
    if (!active) q('device').add(new Option(tr('noDevice'), ''));
    q('device').disabled = !active;
    q('known').hidden = !active;
    if (document.activeElement !== q('alias')) q('alias').value = active?.alias || '';
    q('manage').hidden = false;
    q('refresh').disabled = searching;
    q('refresh').querySelector('span').textContent = tr(found.length ? 'refresh' : 'discover');
    q('reconnect').disabled = searching || Boolean(active?.connecting);
    q('found').replaceChildren();
    if (searching) q('found').textContent = tr('searching');
    else {
      for (const device of found.filter(d => !devices.some(known => known.id === d.id))) {
        const button = document.createElement('button');
        button.textContent = `${tr('add')} · ${device.name} (${tr(device.connection)} · ${device.id.slice(-6)})`;
        button.title = device.id;
        button.onclick = () => {
          select({ ...device });
          void connect(selected());
        };
        q('found').append(button);
      }
      if (!found.length) q('found').textContent = tr('emptyDevice');
    }
    q('deviceStatus').textContent = sampleMode ? active?.error || tr('sampleNote') :
      message || active?.error || (active?.alias ? active.name : '');
    q('deviceStatus').classList.toggle('ds-error', Boolean(!sampleMode && message || active?.error));
    q('settings').hidden = !active?.sources;
    if (active?.sources) {
      const { source, settings } = reconcile(active.sources, active.settings);
      active.settings = settings;
      options('source', active.sources.map(s => s.feeder), settings.feeder, value => tr(value ? 'feeder' : 'flatbed'));
      q('source').disabled = active.sources.length === 1;
      options('dpi', source.dpi, settings.dpi, value => value + ' DPI');
      options('paper', source.paper, settings.paper, value => papers[value] || tr(value === 100 ? 'auto' : 'default'));
      options('color', source.color, settings.color, value => tr(value === -1 ? 'default' : value === 100 ? 'auto' : 'c' + value));
      q('duplexField').hidden = !source.duplex;
      q('duplex').checked = settings.duplex;
      q('changed').hidden = !active.changed;
    }
    sync();
  }

  async function connect(device, closeManager = true) {
    if (sampleMode) {
      device.sources = sampleScanners(tr).find(sample => sample.id === device.id).sources;
      device.error = '';
      q('manager').hidden = true;
      render();
      return;
    }
    const attempt = ++revision;
    Object.assign(device, { attempt, connecting: true, sources: null, error: '' });
    message = '';
    render();
    try {
      const sources = await bridge.connect(device.id);
      if (attempt !== device.attempt || scope.disposed) return;
      const { settings, changed } = reconcile(sources, device.settings);
      Object.assign(device, { settings, sources, changed: device.changed || changed });
      persist();
      if (device === selected() && closeManager) q('manager').hidden = true;
    } catch (error) {
      if (attempt !== device.attempt) return;
      device.error = describe(error, 'driver');
      if (device === selected()) q('manager').hidden = false;
    } finally {
      if (attempt === device.attempt && !scope.disposed) {
        device.connecting = false;
        render();
      }
    }
  }

  async function refresh() {
    if (sampleMode || !bridge.native || searching) return render();
    searching = true;
    found = [];
    message = '';
    render();
    try {
      found = await bridge.discover();
      if (scope.disposed || sampleMode) return;
      for (const d of devices) {
        const info = found.find(item => item.id === d.id);
        if (info) {
          Object.assign(d, info);
          void connect(d, false);
        } else {
          Object.assign(d, { sources: null, connecting: false, attempt: ++revision, error: tr('error.offline') });
          if (d === selected()) q('manager').hidden = false;
        }
      }
    } catch (error) {
      if (sampleMode) return;
      message = describe(error, 'driver');
      q('manager').hidden = false;
    }
    finally { searching = false; if (!scope.disposed) render(); }
  }
  listen('device', 'change', () => {
    const device = choices().find(d => d.id === q('device').value);
    select(device);
    q('manager').hidden = Boolean(device.sources || device.connecting || !q('cancel').hidden);
  });
  listen('manage', 'click', () => { q('manager').hidden = !q('manager').hidden; });
  const savePreferences = () => sampleMode ? persistSamples() : persist();
  listen('demo', 'change', () => {
    sampleMode = q('demo').checked;
    safeStorage.setItem(key + '.sampleMode', sampleMode);
    q('manager').hidden = sampleMode || !!devices.length;
    q('event').value = 'normal';
    void refresh();
  });
  listen('alias', 'change', () => { selected().alias = q('alias').value.trim(); savePreferences(); render(); });
  listen('forget', 'click', () => {
    devices.shift();
    persist();
    render();
  });
  listen('refresh', 'click', refresh);
  listen('reconnect', 'click', () => connect(selected()));
  listen('confirm', 'click', () => { selected().changed = false; savePreferences(); render(); });
  for (const key of ['dpi','color','paper','source','duplex']) listen(key, 'change', () => {
    const device = selected();
    if (key === 'source') {
      const { settings, changed } = reconcile(device.sources, { ...device.settings, feeder: q(key).value === 'true' });
      device.settings = settings;
      device.changed ||= changed;
    } else device.settings[key] = key === 'duplex' ? q(key).checked : Number(q(key).value);
    savePreferences();
    render();
  });
  return {
    selected, render, isSample: () => sampleMode,
    open() {
      for (const d of devices) {
        d.sources = null;
        d.attempt = ++revision;
        d.connecting = false;
      }
      q('manager').hidden = sampleMode || !!devices.length;
      void refresh();
    },
    offline(id, error) {
      const d = choices().find(item => item.id === id);
      if (d) {
        Object.assign(d, { sources: null, error });
        if (selected() === d) q('manager').hidden = false;
        render();
      }
    }
  };
}
