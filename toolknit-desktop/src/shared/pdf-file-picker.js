import { createLifecycleScope } from '../app/tool-lifecycle.js';
import { loadTauriDialog } from '../platform/tauri-runtime.js';

export function createPdfFilePicker({
  isTauri = false, input = null, multiple = false, onFiles, onCancel, onError
}) {
  let pending = null;
  let listeners = null;
  let disposed = false;
  const accept = '.pdf,application/pdf';

  function finish(request) {
    if (pending !== request) return false;
    pending = null;
    request.scope?.dispose();
    return request.isCurrent();
  }

  function listen(element, scope) {
    scope.event(element, 'change', () => {
      const files = Array.from(element.files || []);
      element.value = '';
      if (pending && !finish(pending)) return;
      if (files.length) onFiles(files);
      else onCancel?.();
    });
    scope.event(element, 'cancel', () => {
      if (!pending || finish(pending)) onCancel?.();
    });
  }

  function bindInput() {
    if (!input) return;
    listeners = createLifecycleScope();
    listen(input, listeners);
  }
  bindInput();

  async function choose(isCurrent) {
    if (disposed || pending || !isCurrent()) return;
    const request = { isCurrent, scope: null };
    pending = request;
    if (isTauri) {
      let selected;
      try {
        const { open } = await loadTauriDialog();
        if (pending !== request || !isCurrent()) return;
        selected = await open({ multiple, filters: [{ name: 'PDF Files', extensions: ['pdf'] }] });
      } catch (error) {
        if (finish(request)) onError?.(error);
        return;
      } finally {
        if (pending === request && !isCurrent()) finish(request);
      }
      if (!finish(request) || !selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      onFiles(paths.map(path => ({ path, name: path.split(/[\\/]/).pop() || path, size: 0 })));
      return;
    }

    let browserInput = input;
    if (!browserInput) {
      const scope = createLifecycleScope();
      request.scope = scope;
      browserInput = document.createElement('input');
      browserInput.type = 'file';
      browserInput.accept = accept;
      browserInput.multiple = multiple;
      browserInput.hidden = true;
      document.body.append(browserInput);
      scope.use(() => browserInput.remove());
      listen(browserInput, scope);
    }
    try {
      browserInput.value = '';
      if (typeof browserInput.showPicker === 'function') browserInput.showPicker();
      else browserInput.click();
    } catch (error) {
      if (finish(request)) onError?.(error);
    }
  }

  function reset() {
    const request = pending;
    pending = null;
    request?.scope?.dispose();
    if (!input) return;
    input.value = '';
    if (request && !isTauri) {
      // The OS may still dispatch change or cancel to the original element.
      listeners.dispose();
      const replacement = input.cloneNode();
      input.replaceWith(replacement);
      input = replacement;
      bindInput();
    }
  }

  return {
    choose,
    reset,
    get pending() { return Boolean(pending); },
    dispose() {
      disposed = true;
      pending?.scope?.dispose();
      pending = null;
      listeners?.dispose();
    }
  };
}
