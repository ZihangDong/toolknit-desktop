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
import { repairedRegion } from '../ocr-editor/repair.js';

const XY = (canvas, event) => {
  const r = canvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(canvas.width, ((event.clientX - r.left) * canvas.width) / r.width)),
    y: Math.max(0, Math.min(canvas.height, ((event.clientY - r.top) * canvas.height) / r.height)),
  };
};
const drawImageCanvas = (image) => {
  const canvas = makeCanvas(image.width, image.height);
  canvas.getContext('2d').drawImage(image, 0, 0);
  return canvas;
};
function localPreview(ctx, canvas) {
  ctx.q('[data-preview]').replaceChildren(canvas);
}
function showName(ctx, files) {
  ctx.q('[data-files]').textContent = files.map((file) => file.name).join(' · ');
}

function editor(ctx) {
  const { controls, workspace, q, value, values, bind, on, cleanup } = ctx;
  controls.innerHTML =
    field('打开图片', file('source', 'image/*')) +
    field('添加图片图层', file('layer', 'image/*')) +
    action('blank', '添加空白图层') +
    field(
      '工具',
      select('mode', [
        ['brush', '画笔'],
        ['eraser', '橡皮擦'],
        ['text', '文字'],
      ]),
    ) +
    field('文字', textInput('text', '', '点击画布放置文字')) +
    field('颜色', '<input type="color" data-field="color" value="#222222">') +
    field('大小', num('brush', 16, 1, 180)) +
    field('亮度 %', num('brightness', 100, 0, 200)) +
    field('对比度 %', num('contrast', 100, 0, 200)) +
    field('饱和度 %', num('saturation', 100, 0, 200)) +
    field('当前图层不透明度 %', num('opacity', 100, 0, 100)) +
    action('undo', '撤销笔画') +
    action('save', '保存 PNG', true) +
    action('save-jpg', '保存 JPG');
  workspace.innerHTML =
    '<div class="expanded-preview" data-preview>打开图片开始编辑</div><div class="expanded-row"><select data-layer-list aria-label="图层"></select>' +
    action('up', '上移') +
    action('down', '下移') +
    action('visibility', '显示 / 隐藏') +
    action('remove', '删除') +
    '</div>';
  let display = null,
    layers = [],
    active = 0,
    stroke = null,
    undo = null,
    sourceRevision = 0,
    canvasEvents;
  function refreshList() {
    const list = q('[data-layer-list]');
    list.replaceChildren(
      ...layers.map((item, i) => new Option(`${i + 1}. ${item.name}${item.visible ? '' : '（隐藏）'}`, i)),
    );
    list.value = String(active);
    if (layers[active]) q('[data-field="opacity"]').value = Math.round(layers[active].opacity * 100);
  }
  function render() {
    if (!display) return;
    const c = display.getContext('2d');
    c.clearRect(0, 0, display.width, display.height);
    for (const item of layers) {
      if (!item.visible) continue;
      c.globalAlpha = item.opacity;
      c.filter = item.base
        ? `brightness(${Number(value('brightness'))}%) contrast(${Number(value('contrast'))}%) saturate(${Number(value('saturation'))}%)`
        : 'none';
      c.drawImage(item.canvas, 0, 0);
    }
    c.filter = 'none';
    c.globalAlpha = 1;
  }
  function add(canvas, name, base = false) {
    if (layers.length >= 12 || (layers.length + 1) * display.width * display.height > 60_000_000)
      throw new Error('图层超过内存限制');
    layers.push({ canvas, name, visible: true, opacity: 1, base });
    active = layers.length - 1;
    refreshList();
    render();
  }
  async function open(file) {
    const revision = ++sourceRevision;
    canvasEvents?.abort();
    display = stroke = undo = null;
    layers = [];
    active = 0;
    refreshList();
    q('[data-field="layer"]').value = '';
    q('[data-preview]').textContent = file ? '正在读取图片…' : '打开图片开始编辑';
    ctx.status();
    if (!file) return;
    let image;
    try {
      image = await loadImage(file, ctx.signal);
      if (revision !== sourceRevision) return;
      display = makeCanvas(image.width, image.height);
      display.className = 'expanded-draw';
      localPreview(ctx, display);
      add(drawImageCanvas(image), file.name, true);
      canvasEvents = new AbortController();
      const { signal } = canvasEvents;
      display.addEventListener('pointerdown', begin, { signal });
      display.addEventListener('pointermove', move, { signal });
      display.addEventListener('pointerup', () => (stroke = null), { signal });
      display.addEventListener('pointercancel', () => (stroke = null), { signal });
    } catch (error) {
      if (revision !== sourceRevision || ctx.signal.aborted) return;
      q('[data-preview]').textContent = '打开图片开始编辑';
      display = null;
      throw error;
    } finally {
      image?.close();
    }
  }
  function begin(e) {
    if (!display || !layers[active] || e.button !== 0) return;
    if (layers[active].base && value('mode') !== 'eraser')
      add(makeCanvas(display.width, display.height), '绘制图层');
    const layer = layers[active];
    if (!layer.visible) return;
    const c = layer.canvas.getContext('2d'),
      at = XY(display, e);
    undo = { layer, pixels: c.getImageData(0, 0, display.width, display.height) };
    const mode = value('mode');
    if (mode === 'text') {
      c.fillStyle = value('color');
      c.font = `${Math.max(12, Number(value('brush')) * 2)}px sans-serif`;
      c.fillText(value('text'), at.x, at.y);
      render();
      return;
    }
    stroke = { layer, at, mode };
    display.setPointerCapture(e.pointerId);
    draw(c, at, { x: at.x + 0.2, y: at.y + 0.2 }, mode);
    render();
  }
  function draw(c, a, b, mode) {
    c.globalCompositeOperation = mode === 'eraser' ? 'destination-out' : 'source-over';
    c.strokeStyle = value('color');
    c.lineWidth = Number(value('brush'));
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(a.x, a.y);
    c.lineTo(b.x, b.y);
    c.stroke();
    c.globalCompositeOperation = 'source-over';
  }
  function move(e) {
    if (!stroke) return;
    const at = XY(display, e);
    draw(stroke.layer.canvas.getContext('2d'), stroke.at, at, stroke.mode);
    stroke.at = at;
    render();
  }
  on('[data-field="source"]', 'change', () => open(values('source')[0]));
  on('[data-field="layer"]', 'change', async () => {
    const target = display, file = values('layer')[0];
    if (!file) return;
    if (!target) throw new Error('请先打开背景图片');
    let image;
    try {
      image = await loadImage(file, ctx.signal);
      if (display !== target || values('layer')[0] !== file) return;
      const canvas = makeCanvas(target.width, target.height),
        scale = Math.min(1, canvas.width / image.width, canvas.height / image.height);
      canvas.getContext('2d').drawImage(
        image,
        (canvas.width - image.width * scale) / 2,
        (canvas.height - image.height * scale) / 2,
        image.width * scale,
        image.height * scale,
      );
      add(canvas, file.name);
    } catch (error) {
      if (display === target && values('layer')[0] === file) throw error;
    } finally {
      image?.close();
    }
  });
  bind('blank', () => {
    if (display) add(makeCanvas(display.width, display.height), '空白图层');
  });
  on('[data-layer-list]', 'change', () => {
    active = Number(q('[data-layer-list]').value);
    refreshList();
  });
  on('[data-field="opacity"]', 'input', () => {
    if (layers[active]) {
      layers[active].opacity = Number(value('opacity')) / 100;
      render();
    }
  });
  for (const key of ['brightness', 'contrast', 'saturation']) on(`[data-field="${key}"]`, 'input', render);
  function nudge(delta) {
    const target = active + delta;
    if (target < 0 || target >= layers.length) return;
    [layers[active], layers[target]] = [layers[target], layers[active]];
    active = target;
    refreshList();
    render();
  }
  bind('up', () => nudge(1));
  bind('down', () => nudge(-1));
  bind('visibility', () => {
    if (layers[active]) layers[active].visible = !layers[active].visible;
    refreshList();
    render();
  });
  bind('remove', () => {
    if (layers.length > 1) {
      layers.splice(active, 1);
      active = Math.min(active, layers.length - 1);
      refreshList();
      render();
    }
  });
  bind('undo', () => {
    if (undo && layers.includes(undo.layer)) {
      undo.layer.canvas.getContext('2d').putImageData(undo.pixels, 0, 0);
      undo = null;
      render();
    }
  });
  bind('save', async () => {
    if (!display) throw new Error('请先打开图片');
    await ctx.save(await canvasBlob(display), 'ToolKnit-edited.png', 'Image Edits');
  });
  bind('save-jpg', async () => {
    if (!display) throw new Error('请先打开图片');
    const canvas = makeCanvas(display.width, display.height),
      c = canvas.getContext('2d');
    c.fillStyle = '#fff';
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.drawImage(display, 0, 0);
    await ctx.save(await canvasBlob(canvas, 'image/jpeg'), 'ToolKnit-edited.jpg', 'Image Edits');
  });
  cleanup(() => {
    canvasEvents?.abort();
    layers = [];
    display = null;
    undo = null;
  });
}

function position(x, y, width, height, place) {
  const gap = Math.min(width, height) * 0.025;
  return {
    x: place.includes('left') ? gap : place.includes('right') ? width - x - gap : (width - x) / 2,
    y: place.includes('top') ? gap : place.includes('bottom') ? height - y - gap : (height - y) / 2,
  };
}
function watermarkTool(ctx) {
  const { controls, workspace, q, value, values, bind, on } = ctx;
  controls.innerHTML =
    field('图片（可批量）', file('files', 'image/*', true)) +
    field('文字水印', textInput('watermark', '仅供本人使用')) +
    field('Logo 图片（可选）', file('logo', 'image/*')) +
    field(
      '位置',
      select('place', [
        ['bottom-right', '右下角'],
        ['top-left', '左上角'],
        ['top-right', '右上角'],
        ['bottom-left', '左下角'],
        ['center', '居中'],
        ['tile', '平铺'],
      ]),
    ) +
    field('大小（占短边 %）', num('size', 12, 1, 80)) +
    field('透明度 %', num('opacity', 40, 1, 100)) +
    field('文字颜色', '<input type="color" data-field="color" value="#ffffff">') +
    action('preview', '预览首张') +
    action('save', '批量保存 PNG', true);
  workspace.innerHTML =
    '<div data-files></div><div class="expanded-preview" data-preview>选中图片后可预览水印</div>';
  on('[data-field="files"]', 'change', () => showName(ctx, values('files')));
  async function generate(file, signal) {
    const image = await loadImage(file, signal),
      logoFile = values('logo')[0];
    let logo;
    try {
      if (logoFile) logo = await loadImage(logoFile, signal);
      const canvas = drawImageCanvas(image),
        c = canvas.getContext('2d'),
        factor = Number(value('size')) / 100,
        opacity = Number(value('opacity')) / 100,
        place = value('place'),
        short = Math.min(canvas.width, canvas.height),
        text = value('watermark').trim();
      if (!text && !logo) throw new Error('请设置文字或 Logo');
      c.globalAlpha = opacity;
      const markW = logo
          ? short * factor
          : Math.min(canvas.width * 0.92, short * factor * Math.max(2, text.length * 0.65)),
        markH = logo ? (markW * logo.height) / logo.width : short * factor;
      function draw(x, y) {
        if (logo) c.drawImage(logo, x, y, markW, markH);
        if (text) {
          c.fillStyle = value('color');
          c.font = `bold ${Math.max(10, markH * 0.65)}px sans-serif`;
          c.textBaseline = 'top';
          c.fillText(text, x, logo ? y + markH + 4 : y, markW);
        }
      }
      if (place === 'tile') {
        c.save();
        c.translate(canvas.width / 2, canvas.height / 2);
        c.rotate(-0.35);
        for (let y = -canvas.height; y < canvas.height; y += Math.max(30, markH * 2.5))
          for (let x = -canvas.width; x < canvas.width; x += Math.max(40, markW * 1.5)) draw(x, y);
        c.restore();
      } else {
        const p = position(
          markW,
          markH + (logo && text ? markH * 0.65 : 0),
          canvas.width,
          canvas.height,
          place,
        );
        draw(p.x, p.y);
      }
      c.globalAlpha = 1;
      return canvas;
    } finally {
      image.close();
      logo?.close();
    }
  }
  bind('preview', () =>
    ctx.run(async (signal) => {
      const file = values('files')[0];
      if (!file) throw new Error('请选择图片');
      localPreview(ctx, await generate(file, signal));
    }),
  );
  bind('save', () =>
    ctx.run(async (signal) => {
      const files = values('files');
      if (!files.length || files.length > 100) throw new Error('请选择 1–100 张图片');
      for (const file of files) {
        check(signal);
        const canvas = await generate(file, signal);
        await ctx.save(
          await canvasBlob(canvas),
          ctx.fileStem(file.name) + '-watermarked.png',
          'Watermarks',
          signal,
        );
      }
    }),
  );
}

function upscale(ctx) {
  const { controls, workspace, q, value, values, bind, on } = ctx;
  controls.innerHTML =
    field('图片', file('image', 'image/*')) +
    field(
      '倍率',
      select('scale', [
        ['2', '2×'],
        ['3', '3×'],
        ['4', '4×'],
      ]),
    ) +
    field('清晰度 %', num('sharp', 35, 0, 100)) +
    action('preview', '放大与增强预览') +
    action('save', '保存 PNG', true) +
    '<hr>' +
    action('ai', '本地 AI 超分（选择原图）', true);
  workspace.innerHTML =
    '<div class="expanded-preview" data-preview>使用 Lanczos / 双三次插值增强；本地 AI 使用 3× 超分模型。</div>';
  let canvas = null;
  on(controls, 'change', () => {
    canvas = null;
    q('[data-preview]').textContent = '设置已更改，请重新生成预览。';
  });
  bind('preview', () =>
    ctx.run(async (signal) => {
      const image = await loadImage(values('image')[0], signal);
      try {
        const scale = Number(value('scale'));
        canvas = makeCanvas(image.width * scale, image.height * scale);
        const c = canvas.getContext('2d', { willReadFrequently: true });
        c.imageSmoothingQuality = 'high';
        c.drawImage(image, 0, 0, canvas.width, canvas.height);
        const amount = Number(value('sharp')) / 100;
        if (amount && canvas.width * canvas.height <= 12_000_000) {
          const data = c.getImageData(0, 0, canvas.width, canvas.height),
            old = new Uint8ClampedArray(data.data),
            w = canvas.width,
            h = canvas.height;
          for (let y = 1; y < h - 1; y++)
            for (let x = 1; x < w - 1; x++) {
              const p = (y * w + x) * 4;
              for (let n = 0; n < 3; n++)
                data.data[p + n] =
                  old[p + n] +
                  amount *
                    (old[p + n] -
                      (old[p + n - 4] + old[p + n + 4] + old[p + n - w * 4] + old[p + n + w * 4]) / 4);
            }
          c.putImageData(data, 0, 0);
        }
        localPreview(ctx, canvas);
      } finally {
        image.close();
      }
    }),
  );
  bind('save', () =>
    ctx.run(async (signal) => {
      if (!canvas) throw new Error('请先生成预览');
      await ctx.save(await canvasBlob(canvas), 'ToolKnit-upscale.png', 'Upscale', signal);
    }),
  );
  bind('ai', () =>
    ctx.run(async (signal) => {
      const [input] = await ctx.choose(['png', 'jpg', 'jpeg', 'webp', 'bmp']);
      if (!input) return;
      const result = await ctx.nativeCommand(
        'upscale',
        { inputs: [input], scale: Number(value('scale')) },
        signal,
        'Upscale',
      );
      q('[data-preview]').textContent = result.outputPath;
      ctx.notify?.(result.outputPath);
    }),
  );
}

function idPhoto(ctx) {
  const { controls, workspace, q, value, values, bind, on } = ctx;
  controls.innerHTML =
    field('原始照片', file('image', 'image/*')) +
    field(
      '标准尺寸',
      select('size', [
        ['25,35', '一寸 25×35 mm'],
        ['35,49', '二寸 35×49 mm'],
        ['33,48', '小二寸 33×48 mm'],
        ['35,45', '护照 35×45 mm'],
      ]),
    ) +
    field('背景颜色', '<input type="color" data-field="color" value="#ffffff">') +
    field('纯色背景容差', num('tolerance', 45, 0, 180)) +
    action('simple', '纯色背景换色并预览', true) +
    action('ai', '本地 AI 抠图并预览') +
    action('photo', '保存证件照') +
    action('sheet', 'A4 排版 PDF');
  workspace.innerHTML =
    '<div class="expanded-preview" data-preview>选择人像照片，纯色背景可直接换色，也可使用本地抠图模型。</div>';
  let photo = null;
  on(controls, 'change', () => {
    photo = null;
    q('[data-preview]').textContent = '设置已更改，请重新制作证件照。';
  });
  function fitPhoto(image, cutout = false) {
    const [mmW, mmH] = value('size').split(',').map(Number),
      width = Math.round((mmW * 300) / 25.4),
      height = Math.round((mmH * 300) / 25.4);
    const source = drawImageCanvas(image);
    if (!cutout) {
      const c = source.getContext('2d'),
        pixels = c.getImageData(0, 0, source.width, source.height),
        { data } = pixels,
        w = source.width,
        h = source.height,
        visited = new Uint8Array(w * h),
        queue = new Int32Array(w * h);
      let head = 0,
        tail = 0;
      const colors = [0, w - 1, (h - 1) * w, h * w - 1].map((p) =>
          Array.from(data.subarray(p * 4, p * 4 + 3)),
        ),
        limit = Number(value('tolerance'));
      const add = (p) => {
        if (p < 0 || p >= w * h || visited[p]) return;
        visited[p] = 1;
        const i = p * 4;
        if (
          data[i + 3] === 0 ||
          colors.some(
            (color) =>
              Math.hypot(data[i] - color[0], data[i + 1] - color[1], data[i + 2] - color[2]) <= limit,
          )
        ) {
          data[i + 3] = 0;
          queue[tail++] = p;
        }
      };
      for (let x = 0; x < w; x++) {
        add(x);
        add((h - 1) * w + x);
      }
      for (let y = 0; y < h; y++) {
        add(y * w);
        add(y * w + w - 1);
      }
      while (head < tail) {
        const p = queue[head++];
        if (p % w) add(p - 1);
        if (p % w < w - 1) add(p + 1);
        add(p - w);
        add(p + w);
      }
      c.putImageData(pixels, 0, 0);
    }
    photo = makeCanvas(width, height);
    const c = photo.getContext('2d'),
      scale = Math.max(width / source.width, height / source.height);
    c.fillStyle = value('color');
    c.fillRect(0, 0, width, height);
    c.drawImage(
      source,
      (width - source.width * scale) / 2,
      (height - source.height * scale) / 2,
      source.width * scale,
      source.height * scale,
    );
    localPreview(ctx, photo);
  }
  bind('simple', () =>
    ctx.run(async (signal) => {
      const image = await loadImage(values('image')[0], signal);
      try {
        if (image.width * image.height > 12_000_000) throw new Error('纯色背景分析上限 1200 万像素');
        fitPhoto(image);
      } finally {
        image.close();
      }
    }),
  );
  bind('ai', () =>
    ctx.run(async (signal) => {
      const [path] = await ctx.choose(['jpg', 'jpeg', 'png', 'webp']);
      if (!path) return;
      const requestId = Date.now(),
        abort = () => void ctx.invoke('cancel_matting_segmentation', { requestId }).catch(() => {});
      signal.addEventListener('abort', abort, { once: true });
      let preview;
      try {
        const result = await ctx.invoke('segment_image', {
          inputPath: path,
          modelId: null,
          previewMaxSize: 2048,
          forceCpu: false,
          requestId,
        });
        preview = result.path;
        check(signal);
        const data = await ctx.read(preview);
        const image = await loadImage(new Blob([data], { type: 'image/png' }), signal);
        try {
          fitPhoto(image, true);
        } finally {
          image.close();
        }
      } catch (error) {
        if (/model-not-installed/.test(String(error)))
          throw new Error('请先在背景移除工具中安装本地抠图模型');
        throw error;
      } finally {
        signal.removeEventListener('abort', abort);
        if (preview) void ctx.invoke('discard_matting_preview', { path: preview }).catch(() => {});
      }
    }),
  );
  bind('photo', async () => {
    if (!photo) throw new Error('请先制作证件照');
    await ctx.save(await canvasBlob(photo, 'image/jpeg'), 'ToolKnit-ID-photo.jpg', 'ID Photos');
  });
  bind('sheet', () =>
    ctx.run(async (signal) => {
      if (!photo) throw new Error('请先制作证件照');
      const { PDFDocument } = await import('pdf-lib'),
        doc = await PDFDocument.create(),
        page = doc.addPage([595.2756, 841.8898]),
        image = await doc.embedPng(await (await canvasBlob(photo)).arrayBuffer()),
        w = (photo.width * 72) / 300,
        h = (photo.height * 72) / 300,
        margin = 30,
        gap = 12;
      for (let y = page.getHeight() - margin - h; y >= margin; y -= h + gap)
        for (let x = margin; x + w <= page.getWidth() - margin; x += w + gap)
          page.drawImage(image, { x, y, width: w, height: h });
      await ctx.save(await doc.save(), 'ToolKnit-ID-sheet.pdf', 'ID Photos', signal);
    }),
  );
}

// Choose a nearby non-overlapping texture patch whose boundary most closely
// matches the selected region's surroundings. For large or fully constrained
// selections the established edge repair algorithm remains available.
function nearestRepairPatch(source, region) {
  const { x, y, width: w, height: h } = region;
  if (w * h > 2_000_000) return null;
  const range = Math.max(64, Math.min(320, Math.max(w, h) * 2)),
    left = Math.max(0, x - range),
    top = Math.max(0, y - range),
    right = Math.min(source.width, x + w + range),
    bottom = Math.min(source.height, y + h + range),
    sw = right - left,
    sh = bottom - top;
  if (sw * sh > 12_000_000) return null;
  const data = source.getContext('2d').getImageData(left, top, sw, sh).data;
  function pixel(px, py) {
    return (
      ((Math.max(top, Math.min(bottom - 1, py)) - top) * sw +
        Math.max(left, Math.min(right - 1, px)) -
        left) *
      4
    );
  }
  function distance(a, b) {
    return (
      Math.abs(data[a] - data[b]) +
      Math.abs(data[a + 1] - data[b + 1]) +
      Math.abs(data[a + 2] - data[b + 2]) +
      Math.abs(data[a + 3] - data[b + 3])
    );
  }
  const offsets = [];
  for (let i = 0; i < 8; i++) {
    const dx = Math.floor((i * (w - 1)) / 7),
      dy = Math.floor((i * (h - 1)) / 7);
    offsets.push([dx, -1, dx, 0], [dx, h, dx, h - 1], [-1, dy, 0, dy], [w, dy, w - 1, dy]);
  }
  const step = Math.max(4, Math.floor(Math.min(w, h) / 8));
  let best = null,
    score = Infinity;
  for (let sy = top; sy + h <= bottom; sy += step)
    for (let sx = left; sx + w <= right; sx += step) {
      if (sx < x + w + 2 && sx + w > x - 2 && sy < y + h + 2 && sy + h > y - 2) continue;
      let error = 0;
      for (const [tx, ty, cx, cy] of offsets) {
        error += distance(pixel(x + tx, y + ty), pixel(sx + cx, sy + cy));
        if (error >= score) break;
      }
      if (error < score) {
        score = error;
        best = { sampleX: sx, sampleY: sy };
      }
    }
  return best;
}
function removeWatermark(ctx) {
  const { controls, workspace, q, values, value, bind, on } = ctx;
  controls.innerHTML =
    field('选择图片', file('image', 'image/*')) +
    field(
      '修复方式',
      select('mode', [
        ['auto', '智能纹理取样'],
        ['edge', '周边背景插值'],
        ['patch', '干净取样区域'],
      ]),
    ) +
    field('手动取样左上角 X', num('sampleX', 0, 0, 16384)) +
    field('手动取样左上角 Y', num('sampleY', 0, 0, 16384)) +
    action('repair', '修复选区', true) +
    action('reset', '恢复原图') +
    action('save', '保存 PNG');
  workspace.innerHTML = '<div class="expanded-preview" data-preview>拖动鼠标选择需要修复的矩形区域</div>';
  let canvas = null,
    original = null,
    region = null,
    start = null;
  function renderRegion() {
    if (!region || !canvas) return;
    const c = canvas.getContext('2d');
    c.drawImage(original, 0, 0);
    c.strokeStyle = '#f64848';
    c.lineWidth = Math.max(1, canvas.width / 800);
    c.strokeRect(region.x, region.y, region.width, region.height);
  }
  on('[data-field="image"]', 'change', async () => {
    try {
      const image = await loadImage(values('image')[0], ctx.signal);
      try {
        original = drawImageCanvas(image);
        canvas = drawImageCanvas(image);
        canvas.className = 'expanded-draw';
        localPreview(ctx, canvas);
        region = null;
      } finally {
        image.close();
      }
      canvas.addEventListener(
        'pointerdown',
        (e) => {
          start = XY(canvas, e);
          canvas.setPointerCapture(e.pointerId);
        },
        { signal: ctx.signal },
      );
      canvas.addEventListener(
        'pointermove',
        (e) => {
          if (!start) return;
          const end = XY(canvas, e);
          region = {
            x: Math.floor(Math.min(start.x, end.x)),
            y: Math.floor(Math.min(start.y, end.y)),
            width: Math.ceil(Math.abs(end.x - start.x)),
            height: Math.ceil(Math.abs(end.y - start.y)),
          };
          renderRegion();
        },
        { signal: ctx.signal },
      );
      canvas.addEventListener(
        'pointerup',
        () => {
          start = null;
        },
        { signal: ctx.signal },
      );
    } catch (error) {
      ctx.status(error.message, true);
    }
  });
  bind('repair', () =>
    ctx.run(async (signal) => {
      if (!original || !region || region.width < 2 || region.height < 2) throw new Error('请先框选修复区域');
      const mode = value('mode'),
        patch = mode === 'auto' ? nearestRepairPatch(original, region) : null;
      const result = repairedRegion(
        original,
        {
          ...region,
          repair: mode === 'auto' ? (patch ? 'patch' : 'edge') : mode,
          protect: false,
          background: '#ffffff',
          sampleX: patch?.sampleX ?? Number(value('sampleX')),
          sampleY: patch?.sampleY ?? Number(value('sampleY')),
        },
        () => document.createElement('canvas'),
      );
      check(signal);
      const c = canvas.getContext('2d');
      c.drawImage(original, 0, 0);
      c.drawImage(result.canvas, result.x, result.y);
      original = drawImageCanvas(canvas);
      region = null;
    }),
  );
  bind('reset', async () => {
    const f = values('image')[0];
    if (f) {
      const image = await loadImage(f, ctx.signal);
      try {
        original = drawImageCanvas(image);
        canvas.getContext('2d').drawImage(image, 0, 0);
        region = null;
      } finally {
        image.close();
      }
    }
  });
  bind('save', async () => {
    if (canvas && original)
      await ctx.save(await canvasBlob(original), 'ToolKnit-repaired.png', 'Image Repairs');
  });
}

function gridSplit(ctx) {
  const { controls, workspace, q, value, values, bind, on } = ctx;
  controls.innerHTML =
    field('图片', file('image', 'image/*')) +
    field('行', num('rows', 3, 1, 20)) +
    field('列', num('cols', 3, 1, 20)) +
    action('preview', '生成网格预览') +
    action('save', '导出 ZIP', true);
  const hint = '九宫格或自定义行列';
  workspace.innerHTML = `<div class="expanded-preview" data-preview>${hint}</div>`;
  let previewRevision = 0;
  async function prepare(signal) {
    const file = values('image')[0], rows = Number(value('rows')), cols = Number(value('cols'));
    const image = await loadImage(file, signal);
    try {
      if (
        !Number.isInteger(rows) ||
        !Number.isInteger(cols) ||
        rows < 1 ||
        cols < 1 ||
        rows > 20 ||
        cols > 20 ||
        rows > image.height ||
        cols > image.width
      )
        throw new Error('有效行列范围 1–20');
      return { source: drawImageCanvas(image), rows, cols };
    } finally {
      image.close();
    }
  }
  function showGrid({ source, rows, cols }) {
    const canvas = drawImageCanvas(source), c = canvas.getContext('2d');
    c.strokeStyle = '#ff433a';
    c.lineWidth = Math.max(1, canvas.width / 600);
    c.beginPath();
    for (let i = 1; i < cols; i++) {
      c.moveTo((i * canvas.width) / cols, 0);
      c.lineTo((i * canvas.width) / cols, canvas.height);
    }
    for (let i = 1; i < rows; i++) {
      c.moveTo(0, (i * canvas.height) / rows);
      c.lineTo(canvas.width, (i * canvas.height) / rows);
    }
    c.stroke();
    localPreview(ctx, canvas);
  }
  on(controls, 'input', () => {
    previewRevision++;
    q('[data-preview]').textContent = hint;
    ctx.status();
  });
  bind('preview', async () => {
    const revision = ++previewRevision;
    try {
      const grid = await prepare(ctx.signal);
      if (revision !== previewRevision) return;
      showGrid(grid);
      ctx.status();
    } catch (error) {
      if (revision === previewRevision) throw error;
    }
  });
  bind('save', () =>
    ctx.run(async (signal) => {
      previewRevision++;
      const grid = await prepare(signal),
        { source, rows, cols } = grid,
        { default: JSZip } = await import('jszip'),
        zip = new JSZip();
      check(signal);
      showGrid(grid);
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < cols; x++) {
          check(signal);
          const left = Math.floor((x * source.width) / cols),
            right = Math.floor(((x + 1) * source.width) / cols),
            top = Math.floor((y * source.height) / rows),
            bottom = Math.floor(((y + 1) * source.height) / rows),
            canvas = makeCanvas(right - left, bottom - top);
          canvas
            .getContext('2d')
            .drawImage(source, left, top, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
          zip.file(`image-${y + 1}-${x + 1}.png`, await canvasBlob(canvas));
        }
      await ctx.save(await zip.generateAsync({ type: 'blob' }), 'ToolKnit-grid.zip', 'Image Grids', signal);
    }),
  );
}

async function metadataTool(ctx) {
  const { controls, workspace, q, values, value, bind, on } = ctx;
  controls.innerHTML =
    field('图片', file('image', 'image/*')) +
    action('inspect', '查看元数据', true) +
    action('json', '导出 JSON') +
    field(
      '清除后格式',
      select('format', [
        ['png', 'PNG'],
        ['jpg', 'JPG'],
      ]),
    ) +
    action('strip', '清除元数据并另存');
  workspace.innerHTML = '<pre data-result>选择图片后查看 EXIF、GPS、XMP 和 PNG 文本参数。</pre>';
  let result = null;
  on('[data-field="image"]', 'change', () => {
    result = null;
    q('[data-result]').textContent = '请选择查看元数据。';
  });
  async function pngText(buffer) {
    const data = new Uint8Array(buffer),
      view = new DataView(buffer),
      decoder = new TextDecoder(),
      out = {};
    if (data[0] !== 137 || data[1] !== 80) return out;
    for (let at = 8; at + 12 <= data.length; ) {
      const length = view.getUint32(at),
        type = String.fromCharCode(...data.subarray(at + 4, at + 8)),
        end = at + 8 + length;
      if (end + 4 > data.length) break;
      if (['tEXt', 'iTXt', 'zTXt'].includes(type) && length <= 1_000_000) {
        const chunk = data.subarray(at + 8, end),
          zero = chunk.indexOf(0);
        if (zero > 0) {
          const key = decoder.decode(chunk.subarray(0, zero));
          let content = chunk.subarray(zero + 1),
            compressed = type === 'zTXt';
          if (type === 'iTXt') {
            compressed = content[0] === 1;
            content = content.subarray(2);
            for (let i = 0; i < 2; i++) {
              const pos = content.indexOf(0);
              if (pos < 0) break;
              content = content.subarray(pos + 1);
            }
          } else if (compressed) content = content.subarray(1);
          if (compressed && globalThis.DecompressionStream) {
            try {
              const stream = new Blob([content])
                .stream()
                .pipeThrough(new DecompressionStream('deflate'))
                .getReader();
              let size = 0;
              const parts = [];
              while (true) {
                const { done, value } = await stream.read();
                if (done) break;
                size += value.length;
                if (size > 1_000_000) {
                  await stream.cancel();
                  break;
                }
                parts.push(value);
              }
              if (size <= 1_000_000) content = new Uint8Array(await new Blob(parts).arrayBuffer());
              else content = new TextEncoder().encode('[数据超限]');
            } catch {
              continue;
            }
          }
          out[key] = decoder.decode(content);
        }
      }
      at = end + 4;
    }
    return out;
  }
  bind('inspect', () =>
    ctx.run(async (signal) => {
      const file = values('image')[0];
      if (!file || file.size > 100 * 1024 * 1024) throw new Error('请选择 100 MB 以内图片');
      const { default: exifr } = await import('exifr');
      const buffer = await file.arrayBuffer();
      check(signal);
      const exif = await exifr
        .parse(buffer, { tiff: true, xmp: true, iptc: true, gps: true, icc: true })
        .catch(() => null);
      result = { file: file.name, bytes: file.size, metadata: exif || {}, pngText: await pngText(buffer) };
      q('[data-result]').textContent = JSON.stringify(
        result,
        (key, value) => (value instanceof Uint8Array ? `[binary ${value.length} bytes]` : value),
        2,
      );
    }),
  );
  bind('json', () => {
    if (!result) throw new Error('请先查看元数据');
    return ctx.save(
      new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }),
      'ToolKnit-metadata.json',
      'Image Metadata',
    );
  });
  bind('strip', () =>
    ctx.run(async (signal) => {
      const file = values('image')[0],
        image = await loadImage(file, signal);
      try {
        const canvas = drawImageCanvas(image),
          format = value('format');
        await ctx.save(
          await canvasBlob(canvas, format === 'jpg' ? 'image/jpeg' : 'image/png'),
          ctx.fileStem(file.name) + '-clean.' + format,
          'Image Metadata',
          signal,
        );
      } finally {
        image.close();
      }
    }),
  );
}

export function mountExpandedTool(ctx) {
  switch (ctx.tool.id) {
    case 'image-editor':
      return editor(ctx);
    case 'image-watermark':
      return watermarkTool(ctx);
    case 'image-upscale':
      return upscale(ctx);
    case 'id-photo':
      return idPhoto(ctx);
    case 'image-remove-watermark':
      return removeWatermark(ctx);
    case 'image-grid-split':
      return gridSplit(ctx);
    case 'image-metadata':
      return metadataTool(ctx);
  }
}
