import { createModalSession } from '../../app/modal-runtime.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { taskCenter } from '../../app/task-center.js';
import { applyTranslations, getLang } from '../../i18n.js';
import { prepareToolPageChrome } from '../../shared/tool-page-chrome.js';
import { toolTopbarMarkup } from '../../shared/tool-page-shell.js';
import { createIcons, icons } from '../../shared/icons.js';
import { tauriCorePromise, loadTauriDialog } from '../../platform/tauri-runtime.js';
import { writeUniqueBinaryFile } from '../../platform/binary-output.js';
import { readLimitedBinaryFile } from '../../platform/binary-input.js';
import { EXPANDED_TOOLS } from './catalog.js';
import './expanded-tools.css';

const families = {
  pdf: () => import('./pdf.js'),
  image: () => import('./image.js'),
  native: () => import('./native.js'),
  creative: () => import('./creative.js'),
  utility: () => import('./utility.js'),
};
const local = (zh, en) => (getLang() === 'en' ? en : zh);
const fileStem = (name) =>
  String(name || 'ToolKnit')
    .replace(/\.[^.]+$/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim()
    .slice(0, 100) || 'ToolKnit';
export const field = (label, body) => `<label><span>${label}</span>${body}</label>`;
export const action = (id, text, primary = false) =>
  `<button type="button" data-action="${id}"${primary ? ' class="expanded-primary"' : ''}>${text}</button>`;
export const num = (id, value, min, max, step = 1) =>
  `<input data-field="${id}" type="number" value="${value}" min="${min}" max="${max}" step="${step}" required>`;
export const select = (id, options) =>
  `<select data-field="${id}">${options.map(([value, title]) => `<option value="${value}">${title}</option>`).join('')}</select>`;
export const file = (id, accept, multiple = false) =>
  `<input type="file" data-field="${id}" accept="${accept}"${multiple ? ' multiple' : ''}>`;
export const textInput = (id, value = '', placeholder = '') =>
  `<input type="text" data-field="${id}" value="${value}" placeholder="${placeholder}">`;
export const canvasBlob = (canvas, mime = 'image/png', quality = 0.92) =>
  new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('无法编码图片 / Image encoding failed'))),
      mime,
      quality,
    ),
  );
export function makeCanvas(width, height) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > 40_000_000 ||
    Math.max(width, height) > 16384
  )
    throw new Error('图片尺寸超过处理范围 / Image size exceeds the limit');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
export async function loadImage(file, signal) {
  if (!file || file.size > 100 * 1024 * 1024)
    throw new Error('请选择有效图片（最大 100 MB） / Choose an image up to 100 MB');
  const image = await createImageBitmap(file);
  if (signal?.aborted || image.width * image.height > 40_000_000) {
    image.close();
    throw new Error('图片尺寸过大或已取消 / Image too large or cancelled');
  }
  return image;
}
export const check = (signal) => {
  if (signal?.aborted) throw new DOMException('已取消 / Cancelled', 'AbortError');
};

export function initExpandedTools(context) {
  const { overlay, isTauri, getOutputDir, notify = () => {} } = context;
  let owner,
    modal,
    task = null;
  const invoke =
    context.invoke ||
    ((command, args, options) => tauriCorePromise.then((api) => api.invoke(command, args, options)));
  function close() {
    owner?.dispose();
    owner = null;
    task = null;
    modal?.dispose();
    modal = null;
    overlay.classList.remove('visible');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.replaceChildren();
    return true;
  }
  const api = {
    async open(id) {
      close();
      const tool = EXPANDED_TOOLS.find((item) => item.id === id);
      if (!tool) return;
      const scope = (owner = createLifecycleScope());
      const lifetime = scope.abortController();
      const title = local(tool.zh, tool.en),
        description = local(tool.desc, tool.enDesc);
      overlay.innerHTML = `<div class="tool-page-v2-shell tool-page-v2-light expanded-shell">
        ${toolTopbarMarkup({ tag: 'ToolKnit · ' + title, closeAttr: 'data-expand-close' })}
        <main class="tool-page-v2-body expanded-layout">
          <aside class="tool-page-v2-rail expanded-rail">
            <h1 id="expandedToolTitle">${title}</h1>
            <p>${description}</p>
            <div class="expanded-controls" data-expand-controls></div>
          </aside>
          <section class="tool-page-v2-workspace expanded-panel">
            <div class="expanded-workspace" data-expand-workspace></div>
            <footer class="expanded-feedback">
              <span class="tk-mascot-inline" data-expand-mascot aria-hidden="true" hidden></span>
              <p class="expanded-status" data-expand-status role="status" aria-live="polite"></p>
              <button type="button" data-expand-cancel hidden>${local('取消', 'Cancel')}</button>
            </footer>
          </section>
        </main>
      </div>`;
      // The overlay is reused by every expanded tool. Retain this session's
      // elements so late async continuations cannot query another tool's UI.
      const shell = overlay.firstElementChild;
      prepareToolPageChrome(shell);
      context.refreshWindowDrag?.();
      applyTranslations(shell);
      const q = (selector) => shell.querySelector(selector),
        controls = q('[data-expand-controls]'),
        workspace = q('[data-expand-workspace]'),
        mascot = q('[data-expand-mascot]'),
        cancelButton = q('[data-expand-cancel]');
      const status = (message = '', error = false) => {
        if (scope.disposed) return;
        const node = q('[data-expand-status]');
        node.textContent = String(message);
        node.classList.toggle('productivity-error', error);
      };
      const current = () => owner === scope && !scope.disposed;
      const fieldValue = (id) => q(`[data-field="${id}"]`);
      const ctx = {
        ...context,
        tool,
        root: overlay,
        controls,
        workspace,
        q,
        local,
        status,
        signal: lifetime.signal,
        invoke,
        getOutputDir,
        notify: (message) => { if (current()) notify(message); },
        value: (id) => fieldValue(id)?.value ?? '',
        values: (id) => Array.from(fieldValue(id)?.files || []),
        checked: (id) => !!fieldValue(id)?.checked,
        on(target, event, handler) {
          if (typeof target === 'string') target = q(target);
          if (target) scope.event(target, event, (...args) => {
            if (!current()) return;
            try {
              Promise.resolve(handler(...args)).catch((error) => status(error.message || error, true));
            } catch (error) {
              status(error.message || error, true);
            }
          });
        },
        cleanup(fn) {
          scope.use(fn);
        },
        bind(id, handler) {
          const button = q(`[data-action="${id}"]`);
          if (!button) return;
          scope.event(button, 'click', () =>
            Promise.resolve()
              .then(() => current() && handler())
              .catch((error) => status(error.message || error, true)),
          );
        },
        async run(handler) {
          if (!current() || task) return;
          const active = { abort: new AbortController(), owner: scope, outputs: [] };
          task = active;
          active.record = taskCenter.begin({ label: title, tool: id, cancel: () => active.abort.abort() });
          const relay = () => active.abort.abort();
          lifetime.signal.addEventListener('abort', relay, { once: true });
          const disabled = Array.from(controls.querySelectorAll('button,input,select,textarea')).filter(
            (node) => !node.disabled,
          );
          const invalidNumber = disabled.some((node) => node.type === 'number' && !node.validity.valid);
          disabled.forEach((node) => (node.disabled = true));
          cancelButton.hidden = false;
          mascot.hidden = false;
          status(local('处理中…', 'Processing…'));
          try {
            if (invalidNumber)
              throw new Error(local('请输入有效范围内的数值', 'Enter numbers within the allowed range'));
            await handler(active.abort.signal);
            check(active.abort.signal);
            if (active.failure) throw new Error(active.failure);
            active.record.finish({ outputs: active.outputs });
            if (current()) status(local('处理完成', 'Completed'));
          } catch (error) {
            const failure = active.abort.signal.aborted
              ? new DOMException(local('已取消', 'Cancelled'), 'AbortError')
              : error;
            active.record.fail(failure, { outputs: active.outputs });
            if (current()) status(failure.message || failure, failure.name !== 'AbortError');
          } finally {
            lifetime.signal.removeEventListener('abort', relay);
            if (task === active) task = null;
            if (current()) {
              disabled.forEach((node) => (node.disabled = false));
              cancelButton.hidden = true;
              mascot.hidden = true;
            }
          }
        },
        async choose(extensions, multiple = false) {
          if (!isTauri)
            throw new Error(local('此功能需要桌面版本地文件访问', 'This tool requires desktop file access'));
          const { open } = await loadTauriDialog();
          check(lifetime.signal);
          const selected = await open({
            multiple,
            ...(extensions.includes('*') ? {} : { filters: [{ name: 'Files', extensions }] }),
          });
          check(lifetime.signal);
          return Array.isArray(selected) ? selected : selected ? [selected] : [];
        },
        async read(path, maxBytes = 100 * 1024 * 1024) {
          return readLimitedBinaryFile(invoke, { path, maxBytes });
        },
        async save(value, name, folder = 'Tools', signal = lifetime.signal) {
          check(signal);
          const active = task?.owner === scope ? task : null;
          const bytes =
            value instanceof Uint8Array
              ? value
              : new Uint8Array(await (value instanceof Blob ? value.arrayBuffer() : value));
          check(signal);
          if (!bytes.length) throw new Error('没有可保存的内容 / Empty output');
          if (isTauri) {
            const directory = await getOutputDir(folder);
            check(signal);
            const path = await writeUniqueBinaryFile(invoke, { directory, fileName: name, bytes });
            active?.outputs.push(path);
            if (current()) notify(String(path));
            return path;
          }
          const url = URL.createObjectURL(new Blob([bytes]));
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = name;
          anchor.click();
          setTimeout(() => URL.revokeObjectURL(url), 1500);
          return name;
        },
        fileStem,
        async nativeCommand(operation, args, signal, folder) {
          const active = task?.owner === scope ? task : null;
          check(signal);
          const outputDir = await getOutputDir(folder);
          check(signal);
          const requestId = crypto.randomUUID();
          const abort = () => {
            void invoke('expanded_cancel', { requestId }).catch(() => {});
          };
          signal.addEventListener('abort', abort, { once: true });
          try {
            const result = await invoke('expanded_execute', {
              request: { operation, requestId, outputDir, ...args },
            });
            active?.outputs.push(...(result.outputs || []));
            if (active && result.failures) active.failure = result.note || local('部分文件处理失败', 'Some files failed');
            return result;
          } finally {
            signal.removeEventListener('abort', abort);
          }
        },
      };
      scope.event(cancelButton, 'click', () => task?.abort.abort());
      modal = createModalSession({
        root: overlay,
        background: document.querySelector('.app'),
        initialFocus: q('[data-expand-close]'),
        onClose: close,
      });
      modal.open();
      createIcons({ icons });
      try {
        const module = await families[tool.family]();
        if (!current()) return;
        await module.mountExpandedTool(ctx);
        if (current()) createIcons({ icons });
      } catch (error) {
        if (current()) status(error.message || error, true);
      }
    },
    close,
    dispose: close,
  };
  return api;
}
