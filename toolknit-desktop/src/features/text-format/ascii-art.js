const PALETTE = ' .:-=+*#%@';
const MAX_COLUMNS = 160;
const MAX_ROWS = 160;

function sampleAscii(canvas) {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  const rows = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const lightness = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) * data[i + 3] / 255 + 255 - data[i + 3];
      row += PALETTE[Math.round((255 - lightness) * (PALETTE.length - 1) / 255)];
    }
    rows.push(row);
  }
  return rows.join('\n');
}

export function imageAsciiArt(image, columns = 80) {
  if (!Number.isInteger(columns) || columns < 10 || columns > MAX_COLUMNS) throw new Error('ascii:width');
  const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
  if (!(width > 0 && height > 0)) throw new Error('ascii:image');
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.min(columns, Math.round(MAX_ROWS * 2 * width / height)));
  canvas.height = Math.max(1, Math.min(MAX_ROWS, Math.round(canvas.width * height / width / 2)));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return sampleAscii(canvas);
}

export function textAsciiBanner(value) {
  const text = value.trim();
  if (!text || [...text].length > 48 || /[\r\n]/.test(text)) throw new Error('ascii:banner');
  const canvas = document.createElement('canvas');
  canvas.width = 1200; canvas.height = 64;
  const context = canvas.getContext('2d');
  const font = 'bold 48px monospace';
  context.font = font;
  canvas.width = Math.ceil(context.measureText(text).width + 12);
  context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000'; context.font = font; context.textBaseline = 'middle';
  context.fillText(text, 6, 32);
  return imageAsciiArt(canvas, Math.max(10, Math.min(MAX_COLUMNS, Math.round(canvas.width / 3))));
}
