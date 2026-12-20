import { reportFeatureFailure } from '../../platform/feature-diagnostics.js';
import {
  COLOR_SPACE_SLIDER_CONFIG,
  fmtColorNumber,
  getSpaceValues,
  oklabInAdobeRgb,
  oklabInDisplayP3,
  oklabInRec2020,
  oklabInSrgbGamut,
  parseHexColor,
  rgbToHex,
  spaceToDisplayRgb,
  spaceToXyz,
  xyzToAllSpaces,
  xyzToDisplayRgb,
} from './core.js';
import {
  bindColorNumberInput,
  getColorSliderPresentation,
  preserveColorSpaceValues,
  replaceColorSpaceChannel,
  stepColorValue,
} from './controls.js';
import { createColorWheels } from './wheel.js';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { onLangChange, t } from '../../i18n.js';
import { createIcons, icons } from '../../shared/icons.js';

const INITIAL_RGB = Object.freeze({ r: 128, g: 128, b: 128 });

const SPACE_META = Object.freeze([
  { id: 'oklch', label: 'OKLCH', icon: 'sparkles' },
  { id: 'oklab', label: 'OKLab', icon: 'orbit' },
  { id: 'lch', label: 'CIELCH', icon: 'circle-dashed' },
  { id: 'lab', label: 'CIELAB', icon: 'triangle' },
  { id: 'rgb', label: 'RGB', icon: 'panel-top' },
  { id: 'hsl', label: 'HSL', icon: 'diamond' },
  { id: 'hsv', label: 'HSV', icon: 'scan' },
  { id: 'cmyk', label: 'CMYK', icon: 'blend' },
]);

const CODE_FORMATS = Object.freeze([
  { id: 'oklch', label: 'OKLCH' },
  { id: 'oklab', label: 'OKLab' },
  { id: 'lch', label: 'LCh D65' },
  { id: 'lab', label: 'Lab D65' },
  { id: 'cmyk', label: 'CMYK ≈' },
  { id: 'rgb', label: 'RGB' },
  { id: 'hsl', label: 'HSL' },
  { id: 'hsv', label: 'HSV' },
]);

const GAMUTS = Object.freeze([
  { id: 'srgb', label: 'sRGB', test: oklabInSrgbGamut },
  { id: 'p3', label: 'Display P3', test: oklabInDisplayP3 },
  { id: 'adobe', label: 'Adobe RGB', test: oklabInAdobeRgb },
  { id: 'rec2020', label: 'Rec.2020', test: oklabInRec2020 },
]);

function createCopyIcon() {
  const icon = document.createElement('i');
  icon.dataset.lucide = 'copy';
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

function createStepIcon(direction) {
  const icon = document.createElement('i');
  icon.dataset.lucide = direction > 0 ? 'chevron-up' : 'chevron-down';
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // WebView clipboard permissions can be denied even when the API exists.
    }
  }

  const textarea = document.createElement('textarea');
  const previousActive = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
  textarea.value = text;
  textarea.dataset.allowProgrammaticCopy = 'true';
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  let copied = false;
  try {
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    copied = document.execCommand('copy');
  } finally {
    textarea.remove();
    if (previousActive?.isConnected) previousActive.focus({ preventScroll: true });
  }
  if (!copied) throw new Error('Clipboard write failed');
}

function formatCodeValues(all, displayRgb) {
  const oklchHue = Number.isFinite(all.oklch.H) ? fmtColorNumber(all.oklch.H, 1) : 'none';
  const lchHue = Number.isFinite(all.lch.H) ? fmtColorNumber(all.lch.H, 1) : 'none';
  return {
    oklch: `oklch(${fmtColorNumber(all.oklch.L, 3)} ${fmtColorNumber(all.oklch.C, 3)} ${oklchHue})`,
    oklab: `oklab(${fmtColorNumber(all.oklab.L, 3)} ${fmtColorNumber(all.oklab.a, 3)} ${fmtColorNumber(all.oklab.b, 3)})`,
    lab: `Lab D65(${fmtColorNumber(all.lab.L, 1)} ${fmtColorNumber(all.lab.a, 1)} ${fmtColorNumber(all.lab.b, 1)})`,
    lch: `LCh D65(${fmtColorNumber(all.lch.L, 1)} ${fmtColorNumber(all.lch.C, 1)} ${lchHue})`,
    cmyk: `CMYK≈(${fmtColorNumber(all.cmyk.c, 0)}% ${fmtColorNumber(all.cmyk.m, 0)}% ${fmtColorNumber(all.cmyk.y, 0)}% ${fmtColorNumber(all.cmyk.k, 0)}%)`,
    rgb: `rgb(${Math.round(displayRgb.r)} ${Math.round(displayRgb.g)} ${Math.round(displayRgb.b)})`,
    hsl: `hsl(${fmtColorNumber(all.hsl.h, 1)} ${fmtColorNumber(all.hsl.s, 1)}% ${fmtColorNumber(all.hsl.l, 1)}%)`,
    hsv: `hsv(${fmtColorNumber(all.hsv.h, 1)} ${fmtColorNumber(all.hsv.s, 1)}% ${fmtColorNumber(all.hsv.v, 1)}%)`,
  };
}

export function createColorSpaceCompareController(root, notify) {
  if (!root) {
    return { open() {}, close() {}, destroy() {} };
  }

  const preview = root.querySelector('[data-role="preview"]');
  const hexValue = root.querySelector('[data-role="hex"]');
  const hexInput = root.querySelector('[data-role="hex-input"]');
  const hexRow = root.querySelector('[data-role="hex-row"]');
  const wheelsRoot = root.querySelector('[data-role="wheels"]');
  const gamutBadge = root.querySelector('[data-role="gamut-badge"]');
  const gamutList = root.querySelector('[data-role="gamut-list"]');
  const previewStatus = root.querySelector('[data-role="preview-status"]');
  const codeList = root.querySelector('[data-role="code-list"]');
  const slidersRoot = root.querySelector('[data-role="sliders"]');
  const controlsRoot = root.querySelector('.color-space-compare-controls');

  if (!preview || !hexValue || !hexInput || !hexRow || !wheelsRoot || !gamutBadge || !gamutList || !previewStatus || !codeList || !slidersRoot) {
    throw new Error('Color space compare markup is incomplete.');
  }

  const codeElements = new Map();
  const lifecycle = createLifecycleScope();
  const sliderElements = {};
  let displayRgb = { ...INITIAL_RGB };
  let canonicalState = { space: 'rgb', values: { ...INITIAL_RGB } };
  let lastPresentedAll = null;
  let isUpdating = false;
  let isOpen = false;
  let trackDrawFrame = null;
  let pendingTrackAll = null;
  let openDrawFrame = null;
  let unsubscribeLanguage = null;
  let copyGeneration = 0;
  let hexEditing = false;
  let hexSnapshot = null;
  let lastHue = 0;
  const wheels = createColorWheels(wheelsRoot, {
    getValues: getEditableSpaceValues,
    applyValues: updateAll,
    getDisplayRgb: () => displayRgb,
    beforeInteraction: finishEditing,
  });

  function setHexInvalid(invalid) {
    hexRow.classList.toggle('is-invalid', invalid);
    hexInput.setAttribute('aria-invalid', String(invalid));
    hexInput.title = t(invalid ? 'home.colorSpaceCompare.hexInvalid' : 'home.colorSpaceCompare.hexLabel');
  }

  function finishHexEditing() {
    hexEditing = false;
    // The shared Escape handler blurs before the input receives keydown.
    // Keep its snapshot until that keydown or the next explicit takeover.
    hexInput.value = rgbToHex(displayRgb.r, displayRgb.g, displayRgb.b).slice(1);
    setHexInvalid(false);
  }

  function finishEditing() {
    for (const channels of Object.values(sliderElements)) {
      for (const slider of Object.values(channels)) slider.inputController?.finishEditing();
    }
    finishHexEditing();
    hexSnapshot = null;
  }

  function wireHexInput() {
    lifecycle.event(hexInput, 'focus', () => {
      finishEditing();
      hexEditing = true;
      hexSnapshot = { space: canonicalState.space, values: { ...canonicalState.values }, hue: lastHue };
    });
    lifecycle.event(hexInput, 'input', () => {
      const rgb = parseHexColor(hexInput.value);
      setHexInvalid(!rgb);
      if (rgb) updateAll('rgb', rgb);
    });
    lifecycle.event(hexInput, 'blur', finishHexEditing);
    lifecycle.event(hexInput, 'keydown', event => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape' && hexSnapshot) {
        lastHue = hexSnapshot.hue;
        updateAll(hexSnapshot.space, hexSnapshot.values);
      }
      finishHexEditing();
      hexSnapshot = null;
      hexInput.blur();
    });
  }

  function buildCodeCards() {
    const fragment = document.createDocumentFragment();
    for (const format of CODE_FORMATS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'color-space-compare-code-card';
      button.dataset.format = format.id;

      const label = document.createElement('span');
      label.className = 'color-space-compare-code-label';
      label.textContent = format.label;

      const value = document.createElement('span');
      value.className = 'color-space-compare-code-value';

      button.append(label, value, createCopyIcon());
      button.addEventListener('click', async () => {
        const generation = copyGeneration;
        try {
          await copyText(value.textContent || '');
          if (isOpen && generation === copyGeneration) notify(t('home.colorSpaceCompare.copySuccess', { format: format.label }));
        } catch (error) {
          reportFeatureFailure('color-space-compare', 'clipboard-copy', error);
          if (isOpen && generation === copyGeneration) notify(t('home.colorSpaceCompare.copyFailed'));
        }
      });

      codeElements.set(format.id, { button, value, format });
      fragment.appendChild(button);
    }
    codeList.replaceChildren(fragment);
  }

  function getEditableSpaceValues(space) {
    if (canonicalState.space === space) return { ...canonicalState.values };
    if (!lastPresentedAll) return preserveColorSpaceValues(space, INITIAL_RGB);
    return preserveColorSpaceValues(space, getSpaceValues(space, lastPresentedAll, displayRgb));
  }

  function buildSliders() {
    const fragment = document.createDocumentFragment();

    for (const meta of SPACE_META) {
      const section = document.createElement('section');
      section.className = 'color-space-compare-section';
      section.dataset.space = meta.id;

      const title = document.createElement('h2');
      title.className = 'color-space-compare-section-title';
      const icon = document.createElement('span');
      icon.className = 'color-space-compare-section-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = `<i data-lucide="${meta.icon}"></i>`;
      const name = document.createElement('span');
      name.textContent = meta.label;
      const description = document.createElement('span');
      description.className = 'color-space-compare-section-desc';
      title.append(icon, name, description);
      section.appendChild(title);

      sliderElements[meta.id] = {};
      for (const config of COLOR_SPACE_SLIDER_CONFIG[meta.id].channels) {
        const row = document.createElement('div');
        row.className = 'color-space-compare-slider-row';
        row.dataset.space = meta.id;
        row.dataset.channel = config.key;

        const channelLabel = document.createElement('span');
        channelLabel.className = 'color-space-compare-slider-label';
        channelLabel.textContent = config.key;

        const track = document.createElement('div');
        track.className = 'color-space-compare-track';
        const canvas = document.createElement('canvas');
        canvas.setAttribute('aria-hidden', 'true');
        const handle = document.createElement('span');
        handle.className = 'color-space-compare-handle';
        handle.setAttribute('aria-hidden', 'true');
        const hit = document.createElement('div');
        hit.className = 'color-space-compare-track-hit';
        hit.setAttribute('role', 'slider');
        hit.tabIndex = 0;
        hit.setAttribute('aria-valuemin', String(config.min));
        hit.setAttribute('aria-valuemax', String(config.max));
        track.append(canvas, handle, hit);

        const valueGroup = document.createElement('div');
        valueGroup.className = 'color-space-compare-value-group';
        const prefix = document.createElement('span');
        prefix.className = 'color-space-compare-value-prefix';
        prefix.textContent = config.key;
        const input = document.createElement('input');
        input.type = 'number';
        input.className = 'color-space-compare-value-input';
        input.min = String(config.min);
        input.max = String(config.max);
        input.step = String(config.step);
        input.inputMode = config.decimals === 0 ? 'numeric' : 'decimal';
        const unit = document.createElement('span');
        unit.className = 'color-space-compare-value-unit';
        unit.textContent = config.unit || '';
        const stepButtons = document.createElement('span');
        stepButtons.className = 'color-space-compare-step-buttons';
        const increase = document.createElement('button');
        increase.type = 'button';
        increase.className = 'color-space-compare-step-button';
        increase.dataset.direction = '1';
        increase.appendChild(createStepIcon(1));
        const decrease = document.createElement('button');
        decrease.type = 'button';
        decrease.className = 'color-space-compare-step-button';
        decrease.dataset.direction = '-1';
        decrease.appendChild(createStepIcon(-1));
        stepButtons.append(increase, decrease);
        valueGroup.append(prefix, input, unit, stepButtons);
        row.append(channelLabel, track, valueGroup);
        section.appendChild(row);

        const elements = {
          meta,
          config,
          row,
          canvas,
          handle,
          hit,
          input,
          increase,
          decrease,
          description,
        };
        sliderElements[meta.id][config.key] = elements;
        wireSlider(elements);
      }

      fragment.appendChild(section);
    }
    slidersRoot.replaceChildren(fragment);
  }

  function wireSlider(elements) {
    const { meta, config, hit, input, increase, decrease } = elements;
    let dragging = false;
    let pointerId = null;
    let dragValues = null;

    function pointerToValue(event) {
      const rect = hit.getBoundingClientRect();
      const ratio = rect.width > 0
        ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
        : 0;
      return config.min + ratio * (config.max - config.min);
    }

    function applyValue(rawValue, baseValues = null, normalize = true) {
      const values = replaceColorSpaceChannel(
        meta.id,
        baseValues ?? getEditableSpaceValues(meta.id),
        config.key,
        rawValue,
        { normalize }
      );
      if (!values) return;
      updateAll(meta.id, values);
    }

    function currentValue() {
      return getEditableSpaceValues(meta.id)[config.key];
    }

    function updateButtonState(rawValue = currentValue()) {
      const value = Number(rawValue);
      increase.disabled = !Number.isFinite(value) || value >= config.max;
      decrease.disabled = !Number.isFinite(value) || value <= config.min;
    }
    elements.updateButtonState = updateButtonState;

    function stepValue(direction, multiplier = 1) {
      const next = stepColorValue(currentValue(), direction, config, multiplier);
      if (next === null) return;
      applyValue(next, null, false);
      input.value = fmtColorNumber(next, config.decimals);
      updateButtonState(next);
    }

    hit.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      // pointerdown is prevented so the active input does not naturally blur.
      // Finish every active draft before snapshotting the model for this drag;
      // otherwise a later blur could replay stale text over the slider result.
      finishEditing();
      hit.focus({ preventScroll: true });
      dragging = true;
      pointerId = event.pointerId;
      dragValues = getEditableSpaceValues(meta.id);
      hit.setPointerCapture(event.pointerId);
      event.preventDefault();
      applyValue(pointerToValue(event), dragValues);
    });
    hit.addEventListener('pointermove', (event) => {
      if (!dragging || event.pointerId !== pointerId) return;
      event.preventDefault();
      applyValue(pointerToValue(event), dragValues);
    });
    const stopDrag = (event) => {
      if (event && pointerId !== null && event.pointerId !== pointerId) return;
      const capturedPointerId = pointerId;
      dragging = false;
      pointerId = null;
      dragValues = null;
      if (capturedPointerId !== null) {
        try {
          if (hit.hasPointerCapture?.(capturedPointerId)) hit.releasePointerCapture(capturedPointerId);
        } catch {}
      }
    };
    elements.stopDrag = stopDrag;
    hit.addEventListener('pointerup', stopDrag);
    hit.addEventListener('pointercancel', stopDrag);
    hit.addEventListener('lostpointercapture', stopDrag);
    hit.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
        event.preventDefault();
        stepValue(1);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
        event.preventDefault();
        stepValue(-1);
      } else if (event.key === 'PageUp' || event.key === 'PageDown') {
        event.preventDefault();
        stepValue(event.key === 'PageUp' ? 1 : -1, 10);
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        applyValue(event.key === 'Home' ? config.min : config.max);
      }
    });

    elements.inputController = bindColorNumberInput(input, {
      config,
      getCurrentValue: currentValue,
      applyTransientValue: value => {
        applyValue(value, null, false);
        updateButtonState(value);
      },
      applyCommittedValue: value => {
        applyValue(value);
        updateButtonState(value);
      },
      stepValue,
    });
    increase.addEventListener('click', () => stepValue(1));
    decrease.addEventListener('click', () => stepValue(-1));
  }

  function updateAll(sourceSpace, sourceValues) {
    if (isUpdating) return;
    isUpdating = true;
    try {
      const presentedSource = preserveColorSpaceValues(sourceSpace, sourceValues);
      canonicalState = { space: sourceSpace, values: { ...presentedSource } };

      const xyz = spaceToXyz(sourceSpace, presentedSource);
      displayRgb = xyzToDisplayRgb(xyz.x, xyz.y, xyz.z);
      const all = xyzToAllSpaces(xyz, displayRgb);
      if (sourceSpace !== 'rgb') all[sourceSpace] = { ...presentedSource };
      if (sourceSpace === 'hsv' || sourceSpace === 'hsl') lastHue = presentedSource.h;
      else if (all.hsv.s > 1e-7 && all.hsv.v > 1e-7) lastHue = all.hsv.h;
      // An achromatic color has no unique hue; retain the user's chosen hue.
      if (all.hsv.s <= 1e-7 || all.hsv.v <= 1e-7) {
        all.hsv.h = lastHue;
        all.hsl.h = lastHue;
      }
      lastPresentedAll = all;

      const hex = rgbToHex(displayRgb.r, displayRgb.g, displayRgb.b);
      preview.style.backgroundColor = hex;
      hexValue.textContent = hex;
      if (!hexEditing) hexInput.value = hex.slice(1);

      const codeValues = formatCodeValues(all, displayRgb);
      for (const [id, entry] of codeElements) entry.value.textContent = codeValues[id];

      for (const meta of SPACE_META) {
        const values = getSpaceValues(meta.id, all, displayRgb);
        for (const config of COLOR_SPACE_SLIDER_CONFIG[meta.id].channels) {
          const elements = sliderElements[meta.id]?.[config.key];
          if (!elements) continue;
          const presentation = getColorSliderPresentation(values[config.key], config);
          if (!elements.inputController?.isEditing()) {
            elements.input.value = fmtColorNumber(presentation.value, config.decimals);
          }
          elements.updateButtonState?.(presentation.value);
          elements.handle.style.left = `${presentation.ratio * 100}%`;
          elements.row.classList.toggle('is-value-outside-range', presentation.isOutsideRange);
          elements.hit.setAttribute('aria-valuenow', String(presentation.sliderValue));
          elements.hit.setAttribute('aria-valuetext', `${fmtColorNumber(presentation.value, config.decimals)}${config.unit || ''}`);
        }
      }

      updateGamutInfo(all.oklab);
      scheduleCanvasTracks(all);
    } finally {
      isUpdating = false;
    }
  }

  function updateGamutInfo(oklab) {
    const results = GAMUTS.map(gamut => ({ ...gamut, inside: gamut.test(oklab.L, oklab.a, oklab.b) }));
    const allInside = results.every(result => result.inside);
    const srgbInside = results[0].inside;

    const badge = document.createElement('span');
    badge.className = `color-space-compare-gamut-badge ${allInside ? 'is-in' : 'is-out'}`;
    badge.textContent = t(allInside
      ? 'home.colorSpaceCompare.allGamutsIn'
      : 'home.colorSpaceCompare.partialGamutsOut');
    gamutBadge.replaceChildren(badge);

    previewStatus.textContent = t(srgbInside
      ? 'home.colorSpaceCompare.previewNative'
      : 'home.colorSpaceCompare.previewMapped');

    const fragment = document.createDocumentFragment();
    for (const result of results) {
      const item = document.createElement('div');
      item.className = `color-space-compare-gamut-item ${result.inside ? 'is-in' : 'is-out'}`;
      item.title = t(result.inside
        ? 'home.colorSpaceCompare.gamutInside'
        : 'home.colorSpaceCompare.gamutOutside');
      const label = document.createElement('span');
      label.textContent = result.label;
      item.appendChild(label);
      fragment.appendChild(item);
    }
    gamutList.replaceChildren(fragment);
  }

  function scheduleCanvasTracks(all) {
    pendingTrackAll = all;
    if (!isOpen || trackDrawFrame !== null) return;
    trackDrawFrame = requestAnimationFrame(() => {
      const latest = pendingTrackAll;
      pendingTrackAll = null;
      trackDrawFrame = null;
      if (isOpen && latest) {
        wheels.sync();
        drawAllCanvasTracks(latest);
      }
    });
  }

  function drawAllCanvasTracks(all) {
    const viewport = controlsRoot?.getBoundingClientRect();
    for (const meta of SPACE_META) {
      const section = slidersRoot.querySelector(`[data-space="${meta.id}"]`);
      const rect = section?.getBoundingClientRect();
      if (viewport && rect && (rect.bottom < viewport.top || rect.top > viewport.bottom)) continue;
      for (const config of COLOR_SPACE_SLIDER_CONFIG[meta.id].channels) {
        const elements = sliderElements[meta.id]?.[config.key];
        if (elements) drawCanvasTrack(meta.id, config, elements.canvas, all);
      }
    }
  }

  function drawCanvasTrack(space, config, canvas, all) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.floor(rect.width * dpr));
    const height = Math.max(1, Math.floor(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const context = canvas.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, width, height);
    const samples = Math.min(144, Math.max(64, Math.ceil(rect.width * 0.65)));
    const baseValues = getSpaceValues(space, all, displayRgb);

    for (let index = 0; index < samples; index += 1) {
      const ratio = samples === 1 ? 0 : index / (samples - 1);
      const values = { ...baseValues, [config.key]: config.min + ratio * (config.max - config.min) };
      const rgb = spaceToDisplayRgb(space, values);
      context.fillStyle = `rgb(${Math.round(rgb.r)}, ${Math.round(rgb.g)}, ${Math.round(rgb.b)})`;
      const x = Math.floor(index * width / samples);
      context.fillRect(x, 0, Math.ceil(width / samples) + 1, height);
    }
  }

  function refreshLanguage() {
    hexInput.setAttribute('aria-label', t('home.colorSpaceCompare.hexLabel'));
    setHexInvalid(hexRow.classList.contains('is-invalid'));
    wheels.refreshLabels((key, values) => t(`home.colorSpaceCompare.wheels.${key}`, values));
    root.querySelectorAll('[data-csc-i18n]').forEach(element => {
      element.textContent = t(element.dataset.cscI18n);
    });
    for (const meta of SPACE_META) {
      const section = slidersRoot.querySelector(`[data-space="${meta.id}"]`);
      const description = section?.querySelector('.color-space-compare-section-desc');
      if (description) description.textContent = t(`home.colorSpaceCompare.spaces.${meta.id}`);

      for (const config of COLOR_SPACE_SLIDER_CONFIG[meta.id].channels) {
        const elements = sliderElements[meta.id]?.[config.key];
        if (!elements) continue;
        const label = t('home.colorSpaceCompare.sliderLabel', {
          space: meta.label,
          channel: config.key,
          min: config.min,
          max: config.max,
        });
        elements.input.setAttribute('aria-label', label);
        elements.hit.setAttribute('aria-label', label);
        elements.increase.setAttribute('aria-label', t('home.colorSpaceCompare.increase', {
          channel: config.key,
          step: config.step,
        }));
        elements.decrease.setAttribute('aria-label', t('home.colorSpaceCompare.decrease', {
          channel: config.key,
          step: config.step,
        }));
      }
    }

    for (const entry of codeElements.values()) {
      entry.button.setAttribute('aria-label', t('home.colorSpaceCompare.copyValue', {
        format: entry.format.label,
      }));
    }
    if (lastPresentedAll) updateGamutInfo(lastPresentedAll.oklab);
  }

  function reset() {
    lastHue = 0;
    hexEditing = false;
    hexSnapshot = null;
    setHexInvalid(false);
    displayRgb = { ...INITIAL_RGB };
    canonicalState = { space: 'rgb', values: { ...INITIAL_RGB } };
    updateAll('rgb', INITIAL_RGB);
    if (controlsRoot) controlsRoot.scrollTop = 0;
    const summaryRoot = root.querySelector('.color-space-compare-summary');
    if (summaryRoot) summaryRoot.scrollTop = 0;
  }

  function open() {
    if (isOpen) return;
    isOpen = true;
    wheels.open();
    copyGeneration += 1;
    unsubscribeLanguage?.();
    unsubscribeLanguage = onLangChange(refreshLanguage);
    if (resizeObserver && controlsRoot) resizeObserver.observe(controlsRoot);
    window.addEventListener('resize', handleResize);
    controlsRoot?.addEventListener('scroll', handleResize, { passive: true });
    refreshLanguage();
    reset();
    if (openDrawFrame !== null) cancelAnimationFrame(openDrawFrame);
    openDrawFrame = requestAnimationFrame(() => {
      openDrawFrame = requestAnimationFrame(() => {
        openDrawFrame = null;
        if (isOpen && lastPresentedAll) scheduleCanvasTracks(lastPresentedAll);
      });
    });
  }

  function close() {
    finishEditing();
    isOpen = false;
    wheels.close();
    copyGeneration += 1;
    pendingTrackAll = null;
    if (trackDrawFrame !== null) cancelAnimationFrame(trackDrawFrame);
    if (openDrawFrame !== null) cancelAnimationFrame(openDrawFrame);
    trackDrawFrame = null;
    openDrawFrame = null;
    for (const channels of Object.values(sliderElements)) {
      for (const slider of Object.values(channels)) slider.stopDrag?.();
    }
    resizeObserver?.disconnect();
    unsubscribeLanguage?.();
    unsubscribeLanguage = null;
    window.removeEventListener('resize', handleResize);
    controlsRoot?.removeEventListener('scroll', handleResize);
    for (const canvas of root.querySelectorAll('.color-space-compare-track canvas')) {
      canvas.width = 1;
      canvas.height = 1;
    }
  }

  function handleResize() {
    if (isOpen && lastPresentedAll) scheduleCanvasTracks(lastPresentedAll);
  }

  buildCodeCards();
  buildSliders();
  wireHexInput();
  createIcons({ icons, attrs: { 'stroke-width': 1.8 } });
  refreshLanguage();
  updateAll('rgb', INITIAL_RGB);

  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(handleResize)
    : null;

  return {
    open,
    close,
    destroy() {
      close();
      wheels.destroy();
      lifecycle.dispose();
    },
  };
}
