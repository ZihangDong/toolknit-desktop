export function reconcile(sources, previous = {}) {
  const source = sources.find(item => item.feeder === previous.feeder) || sources[0];
  const settings = { feeder: source.feeder, duplex: source.duplex && Boolean(previous.duplex) };
  for (const key of ['dpi', 'paper', 'color']) {
    settings[key] = source[key].includes(previous[key]) ? previous[key] : source[key][0];
  }
  const changed = Object.keys(settings).some(key => key in previous && previous[key] !== settings[key]);
  return { source, settings, changed };
}

export function startBatchJob(pages, selected, mode, device) {
  const index = pages.indexOf(selected);
  if (index < 0 && mode !== 'append') throw new Error('target');
  const limit = mode === 'replace' ? 1 : 100 - pages.length;
  if (limit < 1) throw new Error('limit');
  return {
    mode, index: mode === 'append' ? pages.length : index + Number(mode === 'after'),
    before: pages.slice(), selected, incoming: [],
    deviceId: device.id, label: device.alias || device.name,
    settings: { ...device.settings, duplex: mode !== 'replace' && device.settings.duplex, limit }
  };
}

// During acquisition the editor is locked. Every intermediate view derives
// from the same snapshot, even if the device selector has already changed.
export function applyBatchJob(job, confirm = false) {
  const pages = job.before.slice();
  if (job.mode === 'replace' && !confirm || !job.incoming.length) return { pages, selected: job.selected };
  if (job.mode === 'replace') {
    const next = { ...job.incoming[0], checked: job.selected.checked };
    pages.splice(job.index, 1, next);
  } else {
    pages.splice(job.index, 0, ...job.incoming);
  }
  return { pages, selected: pages[job.index] };
}

export function outputPlan(pages, checkedOnly, name, format) {
  const selected = pages.filter(p => !checkedOnly || p.checked);
  const base = name.trim().replace(/\.(pdf|png|jpe?g)$/i, '');
  if (!selected.length) throw new Error('selection');
  if (!base || base.length > 160 || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(base)
    || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base)) throw new Error('name');
  if (format === 'pdf') return [{ name: base + '.pdf', format, pages: selected }];
  return selected.map((page, i) => ({
    name: base + '-' + String(i + 1).padStart(3, '0') + '.' + format, format, pages: [page]
  }));
}

export async function saveItems(items, conflicts, write, progress) {
  const results = [];
  for (const item of items) {
    progress(item.name);
    try {
      const path = await write(item, conflicts.includes(item.name));
      results.push({ ...item, path });
    } catch (error) {
      results.push({ ...item, error: String(error?.message || error || 'write') });
    }
  }
  return results;
}
