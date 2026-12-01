
import { normalizeColor } from './theme-palette.js';

export const CUSTOM_BACKGROUND_STORAGE_KEY = 'toolknit.customBackground.v1';
export const BACKGROUND_DEFAULT_INITIALIZED_KEY = 'toolknit.customBackground.defaultInitialized.v1';
export const DEFAULT_DARK_BACKGROUND_SRC = '/assets/backgrounds/default-dark-mountain.jpg';
export const DEFAULT_DARK_BACKGROUND = Object.freeze({
  type: 'image',
  src: DEFAULT_DARK_BACKGROUND_SRC,
  name: 'default-dark-mountain.jpg'
});

export function normalizeBackgroundGradient({ startColor, endColor, angle }) {
  const start = normalizeColor(startColor);
  const end = normalizeColor(endColor);
  if (!start || !end || !Number.isInteger(angle) || angle < 0 || angle > 360) return null;
  return { type: 'gradient', startColor: start, endColor: end, angle };
}

export function backgroundGradientCss({ startColor, endColor, angle }) {
  return `linear-gradient(${angle}deg, ${startColor}, ${endColor})`;
}

/** Preserve legacy initialization markers; new profiles start with a plain surface. */
export function initializeDefaultBackground(windowRef = globalThis.window) {
  try {
    const storage = windowRef?.localStorage;
    if (!storage || storage.getItem(BACKGROUND_DEFAULT_INITIALIZED_KEY) !== null) return;
    storage.setItem(BACKGROUND_DEFAULT_INITIALIZED_KEY, '1');
  } catch {
    // Restricted storage keeps the existing plain-background fallback.
  }
}
