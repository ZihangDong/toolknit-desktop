const absolute = value => typeof value === 'string' && value.length <= 4096
  && !/[\0\r\n]/.test(value) && /^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/]|\/)/i.test(value);

/** A filename is a suggestion; only an absolute path or an explicit File is transferable. */
export function launcherFiles(values, { native = false } = {}) {
  if (!Array.isArray(values) || !values.length || values.length > 100) return [];
  if (native) {
    if (!values.every(absolute)) return [];
    return [...new Set(values)].map(path => ({ path, name: path.split(/[\\/]/).pop(), size: 0 }));
  }
  return values.every(file => typeof file?.name === 'string' && typeof file.arrayBuffer === 'function') ? [...values] : [];
}

export function launcherPath(query) {
  const path = String(query || '').trim().replace(/^"(.*)"$/, '$1');
  return absolute(path) ? path : null;
}

export async function handoffLauncherFiles(instance, files) {
  const receiver = instance?.raw || instance;
  if (!files.length || typeof receiver?.openFiles !== 'function') return false;
  return await receiver.openFiles(files) !== false;
}
