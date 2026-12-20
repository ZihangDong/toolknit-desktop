const SCALE = 10000;
export const defaultCameraRect = { x: 7200, y: 6800, width: 2600, height: 2900 };

export function positionRect(element, rect) {
  for (const [style, key] of [['left', 'x'], ['top', 'y'], ['width', 'width'], ['height', 'height']]) {
    element.style[style] = (rect[key] / 100) + '%';
  }
}

function pointer(container, event) {
  const bounds = container.getBoundingClientRect();
  return [
    Math.round(Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * SCALE),
    Math.round(Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) * SCALE)
  ];
}

export function createVisualEditor({ find, scope, tr, cameraChanged, onChange }) {
  let masks = [];
  let basis = null;
  let drawing = false;
  let start = null;
  let draft = null;
  let camera = { ...defaultCameraRect };
  let cameraDrag = null;
  const stage = find('source-image');
  const frame = find('source-stage');
  const previewButton = find('preview-source');
  const cameraStage = find('camera-stage');
  const cameraTile = find('camera-position');
  const cameraSize = find('camera-size');
  const maskControl = find('mask-draw');
  const maskUndo = find('mask-undo');

  function renderMasks() {
    stage.querySelectorAll('.screen-recording-mask').forEach(element => element.remove());
    for (const rect of draft ? [...masks, draft] : masks) {
      const mask = stage.ownerDocument.createElement('span');
      mask.className = 'screen-recording-mask';
      mask.setAttribute('aria-hidden', 'true');
      positionRect(mask, rect);
      stage.append(mask);
    }
    maskControl.setAttribute('aria-pressed', String(drawing));
    maskControl.disabled = stage.hidden || masks.length >= 12;
    stage.classList.toggle('is-drawing', drawing);
    maskUndo.disabled = !masks.length;
    if (stage.hidden && !masks.length) find('mask-actions').hidden = true;
  }

  function showStage(visible) {
    stage.hidden = frame.hidden = find('mask-actions').hidden = find('mask-hint').hidden = !visible;
    previewButton.setAttribute('aria-expanded', String(visible));
    const key = visible ? 'collapsePreview' : 'previewSource';
    previewButton.dataset.i18n = 'home.screenRecording.' + key;
    previewButton.textContent = tr(key);
    renderMasks();
  }

  function reset() {
    masks = [];
    basis = null;
    hide();
  }

  function hide() {
    drawing = false;
    draft = start = null;
    stage.replaceChildren();
    stage.style.removeProperty('--source-ratio');
    showStage(false);
  }

  function preview({ jpeg, width, height }) {
    if (masks.length && basis && (basis[0] !== width || basis[1] !== height)) {
      // Do not silently remove privacy masks. Leave Undo reachable when the
      // old source geometry prevents reopening the image.
      find('mask-actions').hidden = false;
      throw 'maskGeometryChanged';
    }
    basis = [width, height];
    stage.style.setProperty('--source-ratio', String(width / height));
    const image = stage.ownerDocument.createElement('img');
    image.className = 'screen-recording-source-image';
    image.src = 'data:image/jpeg;base64,' + jpeg;
    image.alt = tr('sourceImage');
    image.draggable = false;
    stage.replaceChildren(image);
    showStage(true);
  }

  scope.event(maskControl, 'click', () => {
    drawing = !drawing && masks.length < 12;
    renderMasks();
  });
  scope.event(maskUndo, 'click', () => {
    masks.pop();
    renderMasks();
    onChange();
  });
  scope.event(stage, 'pointerdown', event => {
    if (!drawing || event.button !== 0 || masks.length >= 12) return;
    event.preventDefault();
    stage.setPointerCapture(event.pointerId);
    start = pointer(stage, event);
  });
  scope.event(stage, 'pointermove', event => {
    if (!start) return;
    const [x, y] = pointer(stage, event);
    draft = { x: Math.min(start[0], x), y: Math.min(start[1], y), width: Math.abs(x - start[0]), height: Math.abs(y - start[1]) };
    renderMasks();
  });
  scope.event(stage, 'pointerup', () => {
    if (draft?.width >= 80 && draft.height >= 80) masks.push(draft);
    draft = start = null;
    drawing = false;
    renderMasks();
    onChange();
  });
  scope.event(stage, 'pointercancel', () => {
    start = draft = null;
    renderMasks();
  });

  function placeCamera(rect, commit = false) {
    camera = {
      ...rect,
      x: Math.max(0, Math.min(SCALE - rect.width, rect.x)),
      y: Math.max(0, Math.min(SCALE - rect.height, rect.y))
    };
    positionRect(cameraTile, camera);
    cameraSize.value = String(Math.round(camera.width / 100));
    if (commit) cameraChanged(camera);
  }
  scope.event(cameraTile, 'pointerdown', event => {
    if (event.button !== 0) return;
    cameraTile.setPointerCapture(event.pointerId);
    const [x, y] = pointer(cameraStage, event);
    cameraDrag = [x - camera.x, y - camera.y];
  });
  scope.event(cameraTile, 'pointermove', event => {
    if (!cameraDrag) return;
    const [x, y] = pointer(cameraStage, event);
    placeCamera({ ...camera, x: x - cameraDrag[0], y: y - cameraDrag[1] });
  });
  for (const event of ['pointerup', 'pointercancel']) {
    scope.event(cameraTile, event, () => {
      if (!cameraDrag) return;
      cameraDrag = null;
      cameraChanged(camera);
    });
  }
  scope.event(cameraTile, 'keydown', event => {
    const offset = { ArrowUp: [0, -200], ArrowDown: [0, 200], ArrowLeft: [-200, 0], ArrowRight: [200, 0] }[event.key];
    if (!offset) return;
    event.preventDefault();
    placeCamera({ ...camera, x: camera.x + offset[0], y: camera.y + offset[1] }, true);
  });
  scope.event(cameraSize, 'input', () => {
    const width = Number(cameraSize.value) * 100;
    placeCamera({ ...camera, width, height: Math.round(camera.height * width / camera.width) }, true);
  });
  placeCamera(camera);
  return {
    reset, hide, preview,
    options: () => ({ masks: [...masks], maskSize: basis, camera: { ...camera } }),
    syncCamera(rect) { if (rect && !cameraDrag) placeCamera(rect); }
  };
}
