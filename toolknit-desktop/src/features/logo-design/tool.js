import './style.css';

const validXmlText = value => Array.from(String(value), character => {
  const codePoint = character.codePointAt(0);
  const valid = codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
    || (codePoint >= 0x20 && codePoint <= 0xd7ff)
    || (codePoint >= 0xe000 && codePoint <= 0xfffd)
    || (codePoint >= 0x10000 && codePoint <= 0x10ffff);
  return valid ? character : '';
}).join('');

const escapeXml = value => validXmlText(value)
  .replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);

function fitTextAttributes(text, fontSize, fontWeight, letterSpacing, maxWidth, measureContext) {
  if (!text || !measureContext) return '';
  measureContext.font = `${fontWeight} ${fontSize}px Arial, sans-serif`;
  const characterCount = Array.from(text).length;
  const textWidth = measureContext.measureText(text).width + Math.max(0, characterCount - 1) * letterSpacing;
  return textWidth > maxWidth
    ? ` textLength="${maxWidth}" lengthAdjust="spacingAndGlyphs"`
    : '';
}

function createLogoSvg({ name, tagline, color, mark, layout, measureContext }) {
  const cleanName = validXmlText(name.trim()) || 'YOUR BRAND';
  const cleanTagline = validXmlText(tagline.trim());
  const safeName = escapeXml(cleanName);
  const safeTagline = escapeXml(cleanTagline);
  const vertical = layout === 'stacked';
  const wordmark = layout === 'wordmark';
  const iconX = vertical ? 400 : 56;
  const iconY = vertical ? 52 : 72;
  const textX = vertical ? 400 : (wordmark ? 400 : 142);
  const nameY = vertical ? 244 : 104;
  const taglineY = nameY + 37;
  const centered = vertical || wordmark;
  const maxTextWidth = centered ? 760 : 646;
  const nameFontSize = Array.from(cleanName).length > 18 ? 34 : 42;
  const nameFit = fitTextAttributes(cleanName, nameFontSize, 700, 1.2, maxTextWidth, measureContext);
  const taglineFit = fitTextAttributes(cleanTagline, 13, 400, 2.2, maxTextWidth, measureContext);
  const markSvg = wordmark ? '' : mark === 'diamond'
    ? `<path d="M${iconX} ${iconY - 28} L${iconX + 28} ${iconY} L${iconX} ${iconY + 28} L${iconX - 28} ${iconY} Z" fill="none" stroke="${color}" stroke-width="5"/><circle cx="${iconX}" cy="${iconY}" r="7" fill="${color}"/>`
    : mark === 'leaf'
      ? `<path d="M${iconX - 23} ${iconY + 20} C${iconX - 30} ${iconY - 16}, ${iconX + 8} ${iconY - 32}, ${iconX + 27} ${iconY - 22} C${iconX + 24} ${iconY + 9}, ${iconX + 4} ${iconY + 29}, ${iconX - 23} ${iconY + 20} Z" fill="none" stroke="${color}" stroke-width="5"/><path d="M${iconX - 16} ${iconY + 16} L${iconX + 17} ${iconY - 16}" stroke="${color}" stroke-width="4"/>`
      : mark === 'initial'
        ? `<circle cx="${iconX}" cy="${iconY}" r="29" fill="${color}"/><text x="${iconX}" y="${iconY + 10}" text-anchor="middle" fill="#fff" font-family="Arial,sans-serif" font-size="28" font-weight="700">${escapeXml(Array.from(validXmlText(name.trim()) || 'B')[0].toUpperCase())}</text>`
        : `<circle cx="${iconX}" cy="${iconY}" r="27" fill="none" stroke="${color}" stroke-width="5"/><ellipse cx="${iconX}" cy="${iconY}" rx="12" ry="29" fill="none" stroke="${color}" stroke-width="4" transform="rotate(45 ${iconX} ${iconY})"/><circle cx="${iconX}" cy="${iconY}" r="4" fill="${color}"/>`;
  const separator = safeTagline ? `<line x1="${textX}" y1="${taglineY - 19}" x2="${textX + 34}" y2="${taglineY - 19}" stroke="${color}" stroke-width="2" opacity=".55"/>` : '';
  const taglineText = safeTagline ? `<text x="${textX}" y="${taglineY}" text-anchor="${centered ? 'middle' : 'start'}" fill="#747a78" font-family="Arial,sans-serif" font-size="13" letter-spacing="2.2"${taglineFit}>${safeTagline}</text>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="300" viewBox="0 0 800 300"><rect width="800" height="300" fill="#fff"/>${markSvg}<text x="${textX}" y="${nameY}" text-anchor="${centered ? 'middle' : 'start'}" fill="${color}" font-family="Arial,sans-serif" font-size="${nameFontSize}" font-weight="700" letter-spacing="1.2"${nameFit}>${safeName}</text>${separator}${taglineText}</svg>`;
}

export function initLogoDesignTool({ overlay } = {}) {
  if (!overlay) throw new Error('logo-design:missing-overlay');
  const q = selector => overlay.querySelector(selector);
  const name = q('#logoDesignName');
  const tagline = q('#logoDesignTagline');
  const colorInput = q('#logoDesignCustomColor');
  const preview = q('#logoDesignPreview');
  const measureContext = document.createElement('canvas').getContext('2d');
  const state = { color: colorInput.value };
  const svg = () => createLogoSvg({ name: name.value, tagline: tagline.value, color: state.color, mark: q('#logoDesignMark').value, layout: q('#logoDesignLayout').value, measureContext });
  const render = () => { preview.innerHTML = svg(); };
  const download = (blob, extension) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${(name.value.trim() || 'brand-logo').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-').slice(0, 48)}.${extension}`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const close = () => { overlay.classList.remove('visible'); overlay.setAttribute('aria-hidden', 'true'); overlay.inert = true; };
  for (const input of [name, tagline, q('#logoDesignMark'), q('#logoDesignLayout')]) input.addEventListener('input', render);
  q('#logoDesignBack').addEventListener('click', close);
  overlay.querySelectorAll('[data-logo-color]').forEach(button => button.addEventListener('click', () => {
    state.color = button.dataset.logoColor;
    colorInput.value = state.color;
    overlay.querySelectorAll('[data-logo-color]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    render();
  }));
  colorInput.addEventListener('input', () => { state.color = colorInput.value; render(); });
  q('#logoDesignExportSvg').addEventListener('click', () => download(new Blob([svg()], { type: 'image/svg+xml;charset=utf-8' }), 'svg'));
  q('#logoDesignExportPng').addEventListener('click', () => {
    const image = new Image();
    const imageUrl = URL.createObjectURL(new Blob([svg()], { type: 'image/svg+xml;charset=utf-8' }));
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1600;
      canvas.height = 600;
      const context = canvas.getContext('2d');
      URL.revokeObjectURL(imageUrl);
      if (!context) return;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(blob => { if (blob) download(blob, 'png'); }, 'image/png');
    };
    image.onerror = () => URL.revokeObjectURL(imageUrl);
    image.src = imageUrl;
  });
  render();
  return {
    open() { overlay.classList.add('visible'); overlay.setAttribute('aria-hidden', 'false'); overlay.inert = false; name.focus(); },
    close,
    dispose() { close(); overlay.replaceChildren(); }
  };
}
