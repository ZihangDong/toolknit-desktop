import { PDFArray, PDFDict, PDFName, PDFNumber } from 'pdf-lib';
const N = PDFName.of;
const devices = new Set(['DeviceGray', 'DeviceRGB', 'DeviceCMYK'].map(N));
function numbers(dict, key, length) {
  const array = dict.lookup(N(key));
  if (!(array instanceof PDFArray) || array.size() !== length) return null;
  const values = array.asArray().map(value => array.context.lookup(value));
  if (!values.every(value => value instanceof PDFNumber && Number.isFinite(value.asNumber()) && Math.abs(value.asNumber()) <= 1e6)) return null;
  return values.map(value => value.asNumber());
}
/** Only explicit, self-contained blending spaces; no named resource resolution. */
export function editableGroupColorSpace(space) {
  if (devices.has(space)) return true;
  if (!(space instanceof PDFArray) || space.size() !== 2) return false;
  const kind = space.lookup(0), settings = space.lookup(1);
  if (![N('CalGray'), N('CalRGB')].includes(kind) || !(settings instanceof PDFDict)) return false;
  const allowed = kind === N('CalGray') ? ['WhitePoint', 'BlackPoint', 'Gamma'] : ['WhitePoint', 'BlackPoint', 'Gamma', 'Matrix'];
  if (settings.keys().some(key => !allowed.includes(key.decodeText()))) return false;
  const white = numbers(settings, 'WhitePoint', 3);
  if (!white || white[0] <= 0 || white[2] <= 0 || Math.abs(white[1] - 1) > 1e-8) return false;
  if (settings.has(N('BlackPoint'))) {
    const black = numbers(settings, 'BlackPoint', 3);
    if (!black || black.some((number, index) => number < 0 || number > white[index])) return false;
  }
  if (settings.has(N('Gamma'))) {
    const gamma = kind === N('CalGray') ? settings.lookup(N('Gamma')) : numbers(settings, 'Gamma', 3);
    const values = gamma instanceof PDFNumber ? [gamma.asNumber()] : gamma;
    if (!Array.isArray(values) || !values.every(value => Number.isFinite(value) && value > 0 && value <= 16)) return false;
  }
  return !settings.has(N('Matrix')) || !!numbers(settings, 'Matrix', 9);
}
