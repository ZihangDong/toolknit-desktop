const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const TYPES = Object.freeze({ png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif' });

function imageType(bytes) {
  const at = (offset, text) => [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0));
  if (bytes.length >= 8 && bytes[0] === 137 && at(1, 'PNG\r\n\x1a\n')) return 'png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
  if (at(0, 'GIF87a') || at(0, 'GIF89a')) return 'gif';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
  if (at(0, 'BM')) return 'bmp';
  if (at(4, 'ftyp') && (at(8, 'avif') || at(8, 'avis'))) return 'avif';
  throw new Error('image-base64:unsupported-image');
}

export function encodeImageBase64(bytes) {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error('image-base64:size');
  const type = imageType(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return `data:${TYPES[type]};base64,${btoa(binary)}`;
}

export function decodeImageBase64(value) {
  if (value.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 1024) throw new Error('image-base64:size');
  const input = value.trim();
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(input);
  const raw = (match?.[2] || input).replace(/\s/g, '');
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new Error('image-base64:invalid-data');
  const bytes = Uint8Array.from(atob(raw), char => char.charCodeAt(0));
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('image-base64:size');
  const extension = imageType(bytes), mime = TYPES[extension];
  if (match && match[1].toLowerCase() !== mime) throw new Error('image-base64:invalid-data');
  return { bytes, extension, mime };
}
