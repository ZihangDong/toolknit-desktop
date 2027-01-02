import { PDFDocument, rgb, degrees } from 'pdf-lib';
import {
  field,
  action,
  file,
  select,
  num,
  textInput,
  makeCanvas,
  canvasBlob,
  loadImage,
  check,
} from './tool.js';
import { loadAiPdf } from '../pdf-ai-markdown/page-renderer.js';
import { createLocalTranslationRuntime } from '../../platform/local-translation-runtime.js';
import { createLocalOcrRuntime } from '../../platform/local-ocr-runtime.js';

const A4 = [595.2756, 841.8898],
  PT_MM = 72 / 25.4,
  DPI_MM = 300 / 25.4;
const bytes = async (blob) => new Uint8Array(await blob.arrayBuffer());
const isPdf = (file) => /\.pdf$/i.test(file.name);
function fit(width, height, w, h) {
  const scale = Math.min(w / width, h / height);
  return { width: width * scale, height: height * scale };
}
async function asImagePdf(pdf, file, signal) {
  const image = await loadImage(file, signal);
  try {
    const canvas = makeCanvas(image.width, image.height),
      c = canvas.getContext('2d');
    c.fillStyle = '#fff';
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.drawImage(image, 0, 0);
    return await pdf.embedPng(await bytes(await canvasBlob(canvas)));
  } finally {
    image.close();
  }
}
async function pdfPreview(ctx, output, signal, pageNumber = 1) {
  const loaded = await loadAiPdf(output, signal);
  try {
    const page = await loaded.document.getPage(pageNumber),
      size = page.getViewport({ scale: 1 }),
      viewport = page.getViewport({ scale: Math.min(1.3, 1800 / Math.max(size.width, size.height)) }),
      canvas = makeCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const render = page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#fff' });
    await render.promise;
    check(signal);
    ctx.q('[data-preview]').replaceChildren(canvas);
  } finally {
    loaded.destroy();
  }
}

function invoicePrint(ctx) {
  const { controls, workspace, q, values, value, bind, on } = ctx;
  controls.innerHTML =
    field('发票 PDF / 图片', file('files', '.pdf,image/png,image/jpeg,image/webp,image/bmp', true)) +
    field(
      '每页张数',
      select('layout', [
        ['2', '两张 / A4'],
        ['4', '四张 / A4'],
        ['1', '一张 / A4'],
      ]),
    ) +
    field('页边距 mm', num('margin', 10, 3, 30)) +
    field('票据间距 mm', num('gap', 5, 0, 20)) +
    action('generate', '生成排版预览', true) +
    action('save', '导出 PDF');
  workspace.innerHTML =
    '<div data-file-list></div><div class="expanded-preview" data-preview>选择发票文件后生成 A4 排版。</div>';
  let output;
  on('[data-expand-controls]', 'change', () => {
    output = null;
    q('[data-preview]').textContent = '设置已更改，请重新生成排版。';
  });
  on('[data-field="files"]', 'change', () => {
    output = null;
    const names = values('files').map((f, i) => `${i + 1}. ${f.name}`);
    q('[data-file-list]').textContent = names.join(' · ');
  });
  bind('generate', () =>
    ctx.run(async (signal) => {
      const files = values('files');
      if (!files.length || files.length > 50 || files.reduce((sum, f) => sum + f.size, 0) > 150 * 1024 * 1024)
        throw new Error('请选择 1–50 个文件，总大小不超过 150 MB');
      const pdf = await PDFDocument.create(),
        layout = Number(value('layout')),
        cols = layout === 4 ? 2 : 1,
        rows = layout === 1 ? 1 : 2,
        margin = Number(value('margin')) * PT_MM,
        gap = Number(value('gap')) * PT_MM;
      const cellW = (A4[0] - margin * 2 - gap * (cols - 1)) / cols,
        cellH = (A4[1] - margin * 2 - gap * (rows - 1)) / rows;
      let count = 0,
        page;
      function place(embedded, vector = false, rotation = 0) {
        if (count >= 120) throw new Error('最多排版 120 张票据');
        if (count % layout === 0) page = pdf.addPage(A4);
        const index = count % layout,
          col = index % cols,
          row = Math.floor(index / cols),
          sideways = rotation === 90 || rotation === 270,
          fitW = sideways ? embedded.height : embedded.width,
          fitH = sideways ? embedded.width : embedded.height,
          size = fit(fitW, fitH, cellW, cellH),
          x = margin + col * (cellW + gap) + (cellW - size.width) / 2,
          y = A4[1] - margin - row * (cellH + gap) - cellH + (cellH - size.height) / 2;
        if (vector) {
          const scale = size.width / fitW,
            w = embedded.width * scale,
            h = embedded.height * scale;
          page.drawPage(embedded, {
            x: x + (rotation === 180 ? w : rotation === 270 ? h : 0),
            y: y + (rotation === 90 ? w : rotation === 180 ? h : 0),
            width: w,
            height: h,
            rotate: degrees(-rotation),
          });
        } else page.drawImage(embedded, { x, y, ...size });
        count++;
      }
      for (const f of files) {
        check(signal);
        if (isPdf(f)) {
          const source = await PDFDocument.load(await f.arrayBuffer());
          if (count + source.getPageCount() > 120) throw new Error('最多排版 120 张票据');
          for (const sourcePage of source.getPages()) {
            check(signal);
            const embedded = await pdf.embedPage(sourcePage);
            place(embedded, true, ((sourcePage.getRotation().angle % 360) + 360) % 360);
          }
        } else place(await asImagePdf(pdf, f, signal));
      }
      const generated = await pdf.save();
      q('[data-file-list]').textContent = `${count} 张票据 · ${pdf.getPageCount()} 页 A4`;
      await pdfPreview(ctx, generated, signal);
      output = generated;
    }),
  );
  bind('save', () =>
    ctx.run(async (signal) => {
      if (!output) throw new Error('请先生成排版');
      await ctx.save(output, 'ToolKnit-invoices.pdf', 'Invoices', signal);
    }),
  );
}

function drawCard(context, image, x, y, width, height, watermark) {
  context.save();
  context.beginPath();
  context.rect(x, y, width, height);
  context.clip();
  const scale = Math.min(width / image.width, height / image.height),
    w = image.width * scale,
    h = image.height * scale;
  context.drawImage(image, x + (width - w) / 2, y + (height - h) / 2, w, h);
  if (watermark) {
    context.translate(x + width / 2, y + height / 2);
    context.rotate(-0.26);
    context.font = `bold ${Math.max(22, Math.round(width / 23))}px sans-serif`;
    context.fillStyle = 'rgba(20,20,20,.38)';
    context.textAlign = 'center';
    for (let row = -2; row <= 2; row++) context.fillText(watermark, 0, row * 55, width * 1.2);
  }
  context.restore();
  context.strokeStyle = '#888';
  context.lineWidth = 1;
  context.strokeRect(x, y, width, height);
}
function idCard(ctx) {
  const { controls, workspace, q, values, value, bind, on } = ctx;
  controls.innerHTML =
    field('身份证正面', file('front', 'image/*')) +
    field('身份证反面', file('back', 'image/*')) +
    field('防盗水印', textInput('watermark', '仅供本次业务办理使用')) +
    '<label><input data-field="date" type="checkbox" checked>附加今日日期</label>' +
    action('generate', '合成 A4 复印件', true) +
    action('png', '导出 PNG') +
    action('pdf', '导出 PDF');
  workspace.innerHTML =
    '<div class="expanded-preview" data-preview>正反面按 85.6 × 54 mm 实际尺寸居中排版。</div>';
  let canvas = null;
  on(controls, 'change', () => {
    canvas = null;
    q('[data-preview]').textContent = '设置已更改，请重新合成复印件。';
  });
  bind('generate', () =>
    ctx.run(async (signal) => {
      if (!values('front')[0] || !values('back')[0]) throw new Error('请选择正反面图片');
      const front = await loadImage(values('front')[0], signal);
      let back;
      try {
        back = await loadImage(values('back')[0], signal);
        canvas = makeCanvas(Math.round(210 * DPI_MM), Math.round(297 * DPI_MM));
        const c = canvas.getContext('2d');
        c.fillStyle = '#fff';
        c.fillRect(0, 0, canvas.width, canvas.height);
        const width = 85.6 * DPI_MM,
          height = 54 * DPI_MM,
          x = (canvas.width - width) / 2,
          top = 30 * DPI_MM;
        const date = new Date(),
          today = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        const mark = [value('watermark').trim(), ctx.checked('date') ? today : '']
          .filter(Boolean)
          .join(' · ');
        drawCard(c, front, x, top, width, height, mark);
        drawCard(c, back, x, top + height + 18 * DPI_MM, width, height, mark);
        c.strokeStyle = '#000';
        c.beginPath();
        c.moveTo(x, top + 2 * height + 35 * DPI_MM);
        c.lineTo(x + 50 * DPI_MM, top + 2 * height + 35 * DPI_MM);
        c.stroke();
        c.fillStyle = '#555';
        c.font = '22px sans-serif';
        c.fillText('50 mm', x, top + 2 * height + 39 * DPI_MM);
        q('[data-preview]').replaceChildren(canvas);
      } finally {
        front.close();
        back?.close();
      }
    }),
  );
  bind('png', () =>
    ctx.run(async (signal) => {
      if (!canvas) throw new Error('请先合成复印件');
      await ctx.save(await canvasBlob(canvas), 'ToolKnit-ID-copy.png', 'ID Copies', signal);
    }),
  );
  bind('pdf', () =>
    ctx.run(async (signal) => {
      if (!canvas) throw new Error('请先合成复印件');
      const doc = await PDFDocument.create(),
        image = await doc.embedPng(await bytes(await canvasBlob(canvas))),
        page = doc.addPage(A4);
      page.drawImage(image, { x: 0, y: 0, width: A4[0], height: A4[1] });
      await ctx.save(await doc.save(), 'ToolKnit-ID-copy.pdf', 'ID Copies', signal);
    }),
  );
}

function combineRows(items, viewport) {
  const lines = [];
  for (const item of items) {
    if (!item.str?.trim()) continue;
    const [a, b, c, d, x, y] = item.transform;
    const [px, py] = viewport.convertToViewportPoint(x, y);
    const height = Math.max(6, Math.hypot(c, d), item.height || 0),
      width = Math.max(1, item.width || Math.hypot(a, b));
    const previous = lines.at(-1);
    if (
      previous &&
      Math.abs(previous.y - py) < height * 0.45 &&
      px >= previous.x - 2 &&
      px - (previous.x + previous.width) < height * 2
    ) {
      previous.text += ' ' + item.str;
      previous.width = Math.max(previous.width, px - previous.x + width);
      previous.height = Math.max(previous.height, height);
    } else lines.push({ text: item.str, x: px, y: py, width, height });
  }
  return lines;
}
function wrapText(font, text, size, width) {
  const lines = [];
  let line = '';
  for (const char of Array.from(text)) {
    if (char === '\n') {
      lines.push(line);
      line = '';
      continue;
    }
    if (line && font.widthOfTextAtSize(line + char, size) > width) {
      lines.push(line);
      line = '';
    }
    line += char;
  }
  if (line) lines.push(line);
  return lines;
}
function appendReadableTranslation(document, font, pageNumber, texts, signal) {
  const margin = 36, size = 11, leading = 16;
  let page, y;
  function nextPage() {
    page = document.addPage(A4);
    page.drawText(`第 ${pageNumber} 页完整译文 / Page ${pageNumber} full translation`, {
      x: margin, y: A4[1] - margin, font, size: 14,
    });
    y = A4[1] - margin - 30;
  }
  nextPage();
  for (const text of texts) {
    check(signal);
    for (const row of wrapText(font, text, size, A4[0] - 2 * margin)) {
      if (y < margin) nextPage();
      page.drawText(row, { x: margin, y, font, size });
      y -= leading;
    }
  }
}
async function translatePdf(ctx) {
  const { controls, workspace, q, value, values, bind, on } = ctx;
  controls.innerHTML =
    field('PDF 文件', file('pdf', '.pdf')) +
    field(
      '目标语言',
      select('target', [
        ['zh-Hans', '简体中文'],
        ['en', 'English'],
      ]),
    ) +
    field(
      '输出方式',
      select('layout', [
        ['bilingual', '原文与译文交替'],
        ['translated', '仅译文'],
      ]),
    ) +
    '<label><input type="checkbox" data-field="ocr">对扫描页使用本地 OCR</label>' +
    action('settings', '本地翻译模型设置') +
    action('translate', '开始本地翻译', true) +
    action('save', '保存 PDF') +
    action('save-text', '导出完整译文 TXT');
  workspace.innerHTML =
    '<div data-progress></div><div class="expanded-preview" data-preview>译文按原文文字位置重新排版，可同时保留原 PDF 页做对照。</div>';
  const runtime = createLocalTranslationRuntime({ isTauri: ctx.isTauri }),
    ocr = createLocalOcrRuntime({ isTauri: ctx.isTauri });
  let output = null,
    translatedText = [];
  on(controls, 'change', () => {
    output = null;
    translatedText = [];
    q('[data-progress]').textContent = '';
    q('[data-preview]').textContent = '设置已更改，请重新翻译。';
  });
  bind('settings', () => ctx.openSettings?.());
  bind('translate', () =>
    ctx.run(async (signal) => {
      const file = values('pdf')[0];
      output = null;
      translatedText = [];
      if (!file || file.size > 100 * 1024 * 1024) throw new Error('请选择 100 MB 以内的 PDF');
      const status = await runtime.call('status');
      if (!status.ready) throw new Error('请在设置中安装本地翻译模型');
      const input = await bytes(file),
        loaded = await loadAiPdf(input, signal);
      try {
        const source = await PDFDocument.load(input);
        if (loaded.document.numPages > 50) throw new Error('每次最多翻译 50 页');
        const result = await PDFDocument.create(),
          { default: fontkit } = await import('../../pdf-lib-fontkit.js');
        result.registerFontkit(fontkit);
        const font = await result.embedFont(
          await (await fetch('/assets/fonts/NotoSansSC-Regular.ttf')).arrayBuffer(),
          { subset: true },
        );
        let count = 0;
        output = null;
        translatedText = [];
        for (let i = 0; i < loaded.document.numPages; i++) {
          check(signal);
          q('[data-progress]').textContent = `第 ${i + 1} / ${loaded.document.numPages} 页`;
          const page = await loaded.document.getPage(i + 1),
            viewport = page.getViewport({ scale: 1 });
          let lines = combineRows(
            (await page.getTextContent()).items.filter((item) => 'str' in item),
            viewport,
          );
          const large = page.getViewport({
            scale: Math.min(
              2,
              1600 / viewport.width,
              Math.sqrt(4_000_000 / (viewport.width * viewport.height)),
            ),
          });
          const canvas = makeCanvas(Math.ceil(large.width), Math.ceil(large.height)),
            render = page.render({
              canvasContext: canvas.getContext('2d'),
              viewport: large,
              background: '#fff',
            });
          const cancel = () => render.cancel();
          signal.addEventListener('abort', cancel, { once: true });
          try {
            await render.promise;
          } finally {
            signal.removeEventListener('abort', cancel);
          }
          if (!lines.length && ctx.checked('ocr')) {
            await ocr.ensure(signal);
            const recognized = await ocr.recognize(canvas.toDataURL('image/png'), signal);
            lines = recognized.lines
              .filter((line) => line.text.trim())
              .map((line) => ({
                text: line.text,
                x: (line.x * viewport.width) / recognized.width,
                y: ((line.y + line.height) * viewport.height) / recognized.height,
                width: (line.width * viewport.width) / recognized.width,
                height: (line.height * viewport.height) / recognized.height,
              }));
          }
          if (!lines.length) throw new Error(`第 ${i + 1} 页没有可提取文字，请启用 OCR`);
          count += lines.length;
          if (count > 10000) throw new Error('文档文本块过多，请拆分后翻译');
          if (value('layout') === 'bilingual') {
            const [original] = await result.copyPages(source, [i]);
            result.addPage(original);
          }
          const translated = result.addPage([viewport.width, viewport.height]);
          const background = await result.embedJpg(await bytes(await canvasBlob(canvas, 'image/jpeg', 0.88)));
          translated.drawImage(background, { x: 0, y: 0, width: viewport.width, height: viewport.height });
          // Preserve non-text graphics as a rendered page and replace text regions.
          // Every translated string is also included in the complete TXT export.
          const pageText = [];
          let needsContinuation = false;
          for (let start = 0; start < lines.length; start += 8) {
            const group = lines.slice(start, start + 8),
              segments = group.map((line) =>
                Array.from(line.text).reduce(
                  (parts, char) => {
                    if (parts.at(-1).length >= 1000) parts.push('');
                    parts[parts.length - 1] += char;
                    return parts;
                  },
                  [''],
                ),
              );
            const inputSegments = segments.flat();
            const translatedSegments = [];
            for (let offset = 0; offset < inputSegments.length; offset += 8) {
              const batch = inputSegments.slice(offset, offset + 8);
              const response = await runtime.translate(batch, value('target'), signal);
              if (response.length !== batch.length) throw new Error('翻译结果不完整');
              check(signal);
              translatedSegments.push(...response);
            }
            let segmentOffset = 0;
            const response = segments.map((segment) => {
              const translated = translatedSegments.slice(segmentOffset, segmentOffset + segment.length).join(' ');
              segmentOffset += segment.length;
              return translated;
            });
            for (const [j, line] of group.entries()) {
              const text = response[j];
              pageText.push(text);
              const width = Math.min(Math.max(line.width, 24), viewport.width - line.x - 4);
              if (width < 4 || line.x < 0 || line.y > viewport.height) {
                needsContinuation = true;
                continue;
              }
              const baseline = viewport.height - line.y;
              const originalHeight = Math.max(6, line.height);
              const boxHeight = originalHeight * 1.12;
              translated.drawRectangle({
                x: line.x,
                y: Math.max(0, baseline - originalHeight * 0.2),
                width,
                height: Math.min(boxHeight, viewport.height - Math.max(0, baseline - originalHeight * 0.2)),
                color: rgb(1, 1, 1),
              });
              let size = Math.min(18, Math.max(5, originalHeight * 0.8));
              while (size > 3 && font.widthOfTextAtSize(text, size) > width) size -= 0.5;
              const wrapped = wrapText(font, text, size, width);
              const maxLines = Math.max(1, Math.floor(boxHeight / size));
              if (wrapped.length > maxLines || baseline + originalHeight * 0.15 - (wrapped.length - 1) * size < 0)
                needsContinuation = true;
              for (const [n, row] of wrapped.slice(0, maxLines).entries()) {
                const y = baseline + Math.max(0, originalHeight * 0.15) - n * size;
                if (y < 0) break;
                translated.drawText(row, { x: line.x, y, font, size, color: rgb(0.08, 0.08, 0.08) });
              }
            }
          }
          if (needsContinuation) appendReadableTranslation(result, font, i + 1, pageText, signal);
          translatedText.push(`第 ${i + 1} 页\n${pageText.join('\n')}`);
          canvas.width = 1;
          canvas.height = 1;
        }
        const generated = await result.save();
        await pdfPreview(ctx, generated, signal, value('layout') === 'bilingual' ? 2 : 1);
        output = generated;
      } finally {
        loaded.destroy();
      }
    }),
  );
  bind('save', () =>
    ctx.run(async (signal) => {
      if (!output) throw new Error('请先完成翻译');
      await ctx.save(output, 'ToolKnit-translated.pdf', 'PDF Translation', signal);
    }),
  );
  bind('save-text', () =>
    ctx.run(async (signal) => {
      if (!output) throw new Error('请先完成翻译');
      await ctx.save(
        new Blob([translatedText.join('\n\n')], { type: 'text/plain;charset=utf-8' }),
        'ToolKnit-translated.txt',
        'PDF Translation',
        signal,
      );
    }),
  );
}

export function mountExpandedTool(ctx) {
  switch (ctx.tool.id) {
    case 'invoice-print':
      return invoicePrint(ctx);
    case 'id-card-copy':
      return idCard(ctx);
    case 'pdf-translate':
      return translatePdf(ctx);
  }
}
