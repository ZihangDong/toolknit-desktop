/** Preferences remain usable in memory when browser storage is blocked or full. */
export function getLocalStorage() {
  try { return globalThis.localStorage; } catch { return undefined; }
}

export function createSafeStorage(resolveStorage = () => globalThis.localStorage) {
  const session = new Map();
  return {
    getItem(key) {
      if (session.has(key)) return session.get(key);
      try { return resolveStorage()?.getItem(key) ?? null; } catch { return null; }
    },
    setItem(key, value) {
      const text = String(value);
      session.set(key, text);
      try { resolveStorage()?.setItem(key, text); return true; } catch { return false; }
    },
    removeItem(key) {
      session.set(key, null);
      try { resolveStorage()?.removeItem(key); return true; } catch { return false; }
    }
  };
}

export const safeStorage = createSafeStorage();
