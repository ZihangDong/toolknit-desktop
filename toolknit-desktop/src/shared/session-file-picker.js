import { loadTauriDialog } from '../platform/tauri-runtime.js';

function readBrowserSelection(owner, { document, accept, multiple }) {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = Boolean(multiple);
    const cleanup = owner.use(() => {
      input.removeEventListener('change', finish);
      input.removeEventListener('cancel', finish);
      resolve([]);
    });
    function finish() {
      resolve(Array.from(input.files || []));
      cleanup();
    }
    input.addEventListener('change', finish);
    input.addEventListener('cancel', finish);
    try {
      input.click();
    } catch (error) {
      reject(error);
      cleanup();
    }
  });
}

export function createSessionFilePicker({ getSession, isCurrent, isTauri, canPick = () => true, loadDialog = loadTauriDialog }) {
  let pendingOwner = null;

  return async function pick({ nativeOptions, browserOptions, onSelected, onError }) {
    const owner = getSession();
    const canApply = () => owner && !owner.disposed && isCurrent(owner) && canPick();
    if (!canApply() || pendingOwner === owner) return;
    pendingOwner = owner;
    try {
      let selected;
      if (isTauri) {
        const { open } = await loadDialog();
        if (!canApply()) return;
        selected = await open(nativeOptions);
      } else if (browserOptions) {
        selected = await readBrowserSelection(owner, browserOptions);
      }
      if (canApply() && selected && (!Array.isArray(selected) || selected.length)) {
        await onSelected(selected, owner);
      }
    } catch (error) {
      if (canApply()) onError?.(error);
    } finally {
      if (pendingOwner === owner) pendingOwner = null;
    }
  };
}
