import { decodeImageBase64, encodeImageBase64 } from './image-base64.js';
import { convertCssLength } from './core.js';
import { writeUniqueBinaryFile } from '../../platform/binary-output.js';
import { tauriCorePromise } from '../../platform/tauri-runtime.js';

export function cssLengthMarkup(local) {
  return `<div class="developer-toolbox-single"><div class="developer-toolbox-control-row">
    <label>${local('基准字体大小 (px)', 'Root font size (px)')} <input type="number" min="0.1" step="any" value="16" data-root-size></label>
    <label>${local('方向', 'Direction')} <select data-length-direction><option value="px-to-rem">PX → REM</option><option value="rem-to-px">REM → PX</option></select></label>
    </div><label class="developer-toolbox-field"><span>${local('输入数值', 'Input value')}</span><input type="number" step="any" value="16" data-length-value></label>
    <label class="developer-toolbox-field"><span>${local('结果', 'Result')}</span><textarea data-dev-output readonly rows="2"></textarea></label>
    <div class="developer-toolbox-actions"><button type="button" data-dev-copy>${local('复制结果', 'Copy result')}</button></div></div>`;
}

export function bindCssLengthPanel(panel, setStatus, local) {
  const q = selector => panel.querySelector(selector);
  const update = () => {
    try {
      const direction = q('[data-length-direction]').value;
      q('[data-dev-output]').value = `${convertCssLength(q('[data-length-value]').value, q('[data-root-size]').value, direction)}${direction === 'px-to-rem' ? 'rem' : 'px'}`;
      setStatus(local('处理完成', 'Ready'));
    } catch {
      q('[data-dev-output]').value = '';
      setStatus(local('请输入有限数值，基准值须大于零', 'Enter finite numbers and a positive root size'), true);
    }
  };
  panel.addEventListener('input', update);
  update();
  return () => panel.removeEventListener('input', update);
}

export function imageBase64Markup(local) {
  return `<div class="developer-toolbox-editor"><div class="developer-toolbox-control-row"><input type="file" data-image-file accept="image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif" hidden><button type="button" data-image-pick>${local('选择图片', 'Choose image')}</button><button type="button" data-image-decode>${local('解码并预览', 'Decode and preview')}</button></div>
    <label class="developer-toolbox-field"><span>Base64 / Data URL</span><textarea data-image-code spellcheck="false" placeholder="data:image/png;base64,…"></textarea></label>
    <div class="developer-toolbox-image-preview"><span data-image-hint>${local('图片预览', 'Image preview')}</span><img data-image-preview alt="${local('图片预览', 'Image preview')}" hidden></div>
    <div class="developer-toolbox-actions"><button type="button" data-image-copy>${local('复制内容', 'Copy content')}</button><button type="button" data-image-copy-raw>${local('复制纯 Base64', 'Copy raw Base64')}</button><button type="button" data-image-save disabled>${local('保存图片', 'Save image')}</button><button type="button" data-image-clear>${local('清空', 'Clear')}</button></div></div>`;
}

export function bindImageBase64Panel(panel, { setStatus, local, isTauri, getOutputDir, notify }) {
  const q = selector => panel.querySelector(selector), input = q('[data-image-code]'), preview = q('[data-image-preview]');
  const fileInput = q('[data-image-file]'), save = q('[data-image-save]');
  const abort = new AbortController(), { signal } = abort;
  let image = null, url = null, run = 0;
  function resetPreview() {
    image = null; save.disabled = true; preview.hidden = true; preview.removeAttribute('src');
    if (url) URL.revokeObjectURL(url);
    url = null;
    q('[data-image-hint]').hidden = false;
  }
  function showError() {
    setStatus(local('图片格式无效或超过 10 MB', 'Invalid image or exceeds 10 MB'), true);
  }
  async function decode() {
    const id = ++run;
    resetPreview();
    let candidateUrl;
    try {
      const candidate = decodeImageBase64(input.value);
      candidateUrl = URL.createObjectURL(new Blob([candidate.bytes], { type: candidate.mime }));
      const probe = new Image(); probe.src = candidateUrl; await probe.decode();
      if (signal.aborted || id !== run) return;
      image = candidate; url = candidateUrl; candidateUrl = null;
      preview.src = url; preview.hidden = false; save.disabled = false;
      q('[data-image-hint]').hidden = true;
      setStatus(`${probe.naturalWidth} × ${probe.naturalHeight} px`);
    } catch { if (!signal.aborted && id === run) showError(); }
    finally { if (candidateUrl) URL.revokeObjectURL(candidateUrl); }
  }
  q('[data-image-pick]').addEventListener('click',()=>fileInput.click(),{signal});
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0]; fileInput.value = '';
    if (!file) return;
    const id = ++run;
    resetPreview(); input.value = '';
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('size');
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (signal.aborted || id !== run) return;
      input.value = encodeImageBase64(bytes); await decode();
    } catch { if (!signal.aborted && id === run) showError(); }
  }, { signal });
  input.addEventListener('input', () => { ++run; resetPreview(); }, { signal });
  q('[data-image-decode]').addEventListener('click', decode, { signal });
  q('[data-image-clear]').addEventListener('click', () => { ++run; input.value = ''; resetPreview(); setStatus(local('已清空', 'Cleared')); }, { signal });
  async function copyText(raw = false) {
    const value = raw ? input.value.trim().replace(/^data:image\/[a-z0-9.+-]+;base64,/i,'').replace(/\s/g,'') : input.value;
    if (!value) return;
    try { await navigator.clipboard.writeText(value); if (!signal.aborted) notify(local('已复制结果', 'Result copied')); }
    catch { if (!signal.aborted) setStatus(local('复制失败', 'Copy failed'), true); }
  }
  q('[data-image-copy]').addEventListener('click', () => copyText(), { signal });
  q('[data-image-copy-raw]').addEventListener('click', () => copyText(true), { signal });
  save.addEventListener('click', async () => {
    const current = image;
    if (!current) return;
    save.disabled = true;
    const fileName = `ToolKnit-image.${current.extension}`;
    try {
      if (isTauri) {
        const { invoke } = await tauriCorePromise;
        const directory = await getOutputDir('Images/Base64');
        if (signal.aborted || image !== current) return;
        const path = await writeUniqueBinaryFile(invoke, { directory, fileName, bytes: current.bytes });
        if (!signal.aborted) notify(String(path));
      } else {
        const anchor = document.createElement('a'); anchor.href = url; anchor.download = fileName; anchor.click();
      }
      if (!signal.aborted) setStatus(local('已保存', 'Saved'));
    } catch { if (!signal.aborted) setStatus(local('保存失败', 'Save failed'), true); }
    finally { if (!signal.aborted && image === current) save.disabled = false; }
  }, { signal });
  return () => { abort.abort(); ++run; resetPreview(); input.value = ''; };
}
