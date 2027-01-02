import {
  field,
  action,
  num,
  select,
  file,
  textInput,
  makeCanvas,
  canvasBlob,
  loadImage,
  check,
} from './tool.js';

function installCanvas(ctx, width, height) {
  const canvas = makeCanvas(width, height);
  canvas.className = 'expanded-board expanded-draw';
  const stage = document.createElement('div');
  stage.className = 'expanded-board-stage tk-vertical-stripe-surface';
  stage.append(canvas);
  ctx.workspace.append(stage);
  return canvas;
}
function point(canvas, event) {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - r.left) * canvas.width) / r.width,
    y: ((event.clientY - r.top) * canvas.height) / r.height,
  };
}
async function clipboardImage() {
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find((mime) => mime.startsWith('image/'));
    if (type) return item.getType(type);
  }
  throw new Error('剪贴板中没有图片');
}

async function qrTool(ctx) {
  const { controls, workspace, q, value, values, bind, on } = ctx;
  const [{ default: QRCode }, { default: jsQR }] = await Promise.all([import('qrcode'), import('jsqr')]);
  check(ctx.signal);
  controls.innerHTML =
    field('二维码内容', '<textarea data-field="text" rows="5" placeholder="文本或链接"></textarea>') +
    field('尺寸 px', num('size', 512, 128, 2048)) +
    field(
      '容错等级',
      select('level', [
        ['M', 'M · 15%'],
        ['L', 'L · 7%'],
        ['Q', 'Q · 25%'],
        ['H', 'H · 30%'],
      ]),
    ) +
    action('generate', '生成二维码', true) +
    action('save', '保存 PNG') +
    '<hr>' +
    field('读取二维码', file('image', 'image/*')) +
    action('decode', '识别图片') +
    action('paste', '识别剪贴板截图');
  workspace.innerHTML =
    '<div class="expanded-preview"><canvas data-qr></canvas></div><label>识别结果<textarea data-output readonly></textarea></label>' +
    action('copy', '复制结果');
  let generated = false;
  on(controls, 'input', (event) => {
    if (['text', 'size', 'level'].includes(event.target.dataset.field)) generated = false;
  });
  bind('generate', async () => {
    const text = value('text');
    if (!text.trim() || text.length > 2000) throw new Error('二维码内容须为 1–2000 个字符');
    const size = Number(value('size'));
    if (!Number.isInteger(size) || size < 128 || size > 2048) throw new Error('二维码尺寸须为 128–2048 像素');
    generated = false;
    await QRCode.toCanvas(q('[data-qr]'), text, {
      width: size,
      errorCorrectionLevel: value('level'),
      margin: 4,
    });
    generated = true;
  });
  bind('save', async () => {
    if (!generated) throw new Error('请先生成二维码');
    await ctx.save(await canvasBlob(q('[data-qr]')), 'ToolKnit-QR.png', 'QR Codes');
  });
  async function decode(blob) {
    const image = await loadImage(blob, ctx.signal);
    try {
      const scale = Math.min(1, 2048 / Math.max(image.width, image.height)),
        canvas = makeCanvas(
          Math.max(1, Math.round(image.width * scale)),
          Math.max(1, Math.round(image.height * scale)),
        );
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height),
        result = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'attemptBoth' });
      if (!result) throw new Error('没有识别到二维码，请尝试更清晰的原图');
      q('[data-output]').value = result.data;
      ctx.status('识别成功');
    } finally {
      image.close();
    }
  }
  bind('decode', () => decode(values('image')[0]));
  bind('paste', async () => decode(await clipboardImage()));
  bind('copy', () => navigator.clipboard.writeText(q('[data-output]').value));
}

async function chartTool(ctx) {
  const { controls, workspace, q, value, values, bind, on, cleanup } = ctx;
  const [{ default: Papa }, { default: Chart }] = await Promise.all([
    import('papaparse'),
    import('chart.js/auto'),
  ]);
  check(ctx.signal);
  controls.innerHTML =
    field('CSV 文件', file('csv', '.csv,text/csv')) +
    field(
      '或粘贴 CSV',
      '<textarea data-field="data" rows="6">月份,销售额\n一月,12\n二月,19\n三月,15</textarea>',
    ) +
    action('parse', '读取数据', true) +
    field('分类列', '<select data-field="x"></select>') +
    field('数据列', '<select data-field="y"></select>') +
    field(
      '图表类型',
      select('type', [
        ['bar', '柱形图'],
        ['line', '折线图'],
        ['pie', '饼图'],
      ]),
    ) +
    field('颜色', '<input data-field="color" type="color" value="#3978b8">') +
    action('render', '生成图表', true) +
    action('save', '导出 PNG');
  workspace.innerHTML =
    '<div style="position:relative;height:440px"><canvas data-chart></canvas></div><pre data-preview></pre>';
  let rows = [], chart, dataRevision = 0;
  function clearChart() {
    chart?.destroy();
    chart = null;
  }
  function clearData() {
    dataRevision++;
    rows = [];
    clearChart();
    q('[data-preview]').textContent = '';
    q('[data-field="x"]').replaceChildren();
    q('[data-field="y"]').replaceChildren();
  }
  function parse(source) {
    clearData();
    if (source.length > 2_000_000) throw new Error('CSV 最大 2 MB');
    const result = Papa.parse(source, {
      header: true,
      skipEmptyLines: 'greedy',
      transformHeader: (s) => s.trim(),
    });
    if (result.errors.length) throw new Error('CSV 解析失败：' + result.errors[0].message);
    if (result.data.length > 1000) throw new Error('每张图表最多支持 1000 行数据，请先筛选 CSV');
    const headers = result.meta.fields || [];
    if (!result.data.length || headers.length < 2) throw new Error('至少需要两列有效数据');
    rows = result.data;
    for (const [i, key] of ['x', 'y'].entries()) {
      const element = q(`[data-field="${key}"]`);
      element.replaceChildren(...headers.map((name) => new Option(name, name)));
      element.selectedIndex = i;
    }
    q('[data-preview]').textContent = [
      headers.join(' | '),
      ...rows.slice(0, 8).map((row) => headers.map((name) => row[name]).join(' | ')),
    ].join('\n');
    render();
  }
  function render() {
    clearChart();
    if (!rows.length) throw new Error('请先读取 CSV 数据');
    const x = value('x'),
      y = value('y'),
      type = value('type'),
      series = rows.map((row) => ({ label: String(row[x]), value: String(row[y] ?? '').trim() ? Number(row[y]) : NaN }));
    if (series.some((row) => !Number.isFinite(row.value))) throw new Error('数据列需为数值');
    if (type === 'pie' && series.some((row) => row.value < 0)) throw new Error('饼图数据不能为负数');
    chart = new Chart(q('[data-chart]'), {
      type,
      data: {
        labels: series.map((row) => row.label),
        datasets: [
          {
            label: y,
            data: series.map((row) => row.value),
            backgroundColor:
              type === 'pie' ? series.map((_, i) => `hsl(${(i * 137.5) % 360},65%,55%)`) : value('color'),
            borderColor: value('color'),
            fill: false,
            tension: 0.16,
          },
        ],
      },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: type === 'pie' } },
      },
    });
    ctx.status();
  }
  on('[data-field="data"]', 'input', clearData);
  for (const key of ['x', 'y', 'type', 'color']) on(`[data-field="${key}"]`, 'input', clearChart);
  bind('parse', () => parse(value('data')));
  on('[data-field="csv"]', 'change', async () => {
    clearData();
    const revision = dataRevision;
    const file = values('csv')[0];
    if (!file) return;
    let content;
    try {
      if (file.size > 2_000_000) throw new Error('CSV 最大 2 MB');
      content = await file.text();
      check(ctx.signal);
    } catch (error) {
      if (revision === dataRevision) throw error;
      return;
    }
    if (revision !== dataRevision) return;
    q('[data-field="data"]').value = content;
    parse(content);
  });
  bind('render', render);
  bind('save', async () => {
    if (!chart) throw new Error('请先生成图表');
    await ctx.save(await canvasBlob(q('[data-chart]')), 'ToolKnit-chart.png', 'Charts');
  });
  cleanup(clearChart);
  parse(value('data'));
}

function drawBoard(ctx, signature = false) {
  const { controls, workspace, q, value, bind, on } = ctx;
  controls.innerHTML =
    field(
      '工具',
      select(
        'mode',
        signature
          ? [
              ['pen', '签名'],
              ['eraser', '橡皮擦'],
            ]
          : [
              ['pen', '画笔'],
              ['eraser', '橡皮擦'],
              ['rect', '矩形'],
              ['circle', '椭圆'],
              ['line', '线条'],
              ['arrow', '箭头'],
              ['text', '文字'],
            ],
      ),
    ) +
    field('颜色', '<input type="color" data-field="color" value="#171717">') +
    field('线宽', num('width', 4, 1, 40)) +
    (!signature ? field('插入文字', textInput('label', '', '输入后点击画布')) : '') +
    '<div class="expanded-row">' +
    action('undo', '撤销') +
    action('redo', '重做') +
    action('clear', '清空') +
    '</div>' +
    action('save', '保存 PNG', true);
  if (signature)
    controls.insertAdjacentHTML(
      'beforeend',
      '<hr>' +
        field('导入 PDF（可选）', file('pdf', '.pdf')) +
        field('页码', num('page', 1, 1, 1000)) +
        field('左边距 %', num('x', 10, 0, 100)) +
        field('上边距 %', num('y', 75, 0, 100)) +
        field('签名宽度 %', num('sigwidth', 25, 1, 100)) +
        action('sign', '放置签名并导出 PDF'),
    );
  const canvas = installCanvas(ctx, signature ? 760 : 1200, signature ? 300 : 720),
    context = canvas.getContext('2d', { willReadFrequently: true });
  let previous = [],
    future = [],
    drag;
  const snapshot = () => context.getImageData(0, 0, canvas.width, canvas.height);
  function remember() {
    previous.push(snapshot());
    if (previous.length > 12) previous.shift();
    future = [];
  }
  function drawShape(mode, a, b) {
    context.lineWidth = Number(value('width'));
    context.strokeStyle = context.fillStyle = value('color');
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    if (mode === 'rect') context.rect(a.x, a.y, b.x - a.x, b.y - a.y);
    else if (mode === 'circle')
      context.ellipse(
        (a.x + b.x) / 2,
        (a.y + b.y) / 2,
        Math.abs(a.x - b.x) / 2,
        Math.abs(a.y - b.y) / 2,
        0,
        0,
        Math.PI * 2,
      );
    else {
      context.moveTo(a.x, a.y);
      context.lineTo(b.x, b.y);
      if (mode === 'arrow') {
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        context.lineTo(b.x - 18 * Math.cos(angle - 0.5), b.y - 18 * Math.sin(angle - 0.5));
        context.moveTo(b.x, b.y);
        context.lineTo(b.x - 18 * Math.cos(angle + 0.5), b.y - 18 * Math.sin(angle + 0.5));
      }
    }
    context.stroke();
  }
  on(canvas, 'pointerdown', (event) => {
    if (event.button !== 0) return;
    const at = point(canvas, event);
    remember();
    const mode = value('mode');
    if (mode === 'text') {
      context.fillStyle = value('color');
      context.font = `${Math.max(14, Number(value('width')) * 5)}px sans-serif`;
      context.fillText(value('label'), at.x, at.y);
      return;
    }
    drag = { start: at, last: at, mode, original: previous.at(-1) };
    canvas.setPointerCapture(event.pointerId);
    if (mode === 'pen' || mode === 'eraser') {
      context.globalCompositeOperation = mode === 'eraser' ? 'destination-out' : 'source-over';
      drawShape(mode, at, { x: at.x + 0.1, y: at.y + 0.1 });
      context.globalCompositeOperation = 'source-over';
    }
  });
  on(canvas, 'pointermove', (event) => {
    if (!drag) return;
    const at = point(canvas, event);
    if (['pen', 'eraser'].includes(drag.mode)) {
      context.globalCompositeOperation = drag.mode === 'eraser' ? 'destination-out' : 'source-over';
      drawShape(drag.mode, drag.last, at);
      context.globalCompositeOperation = 'source-over';
      drag.last = at;
    } else {
      context.putImageData(drag.original, 0, 0);
      drawShape(drag.mode, drag.start, at);
    }
  });
  on(canvas, 'pointerup', () => (drag = null));
  on(canvas, 'pointercancel', () => (drag = null));
  bind('undo', () => {
    if (previous.length) {
      future.push(snapshot());
      context.putImageData(previous.pop(), 0, 0);
    }
  });
  bind('redo', () => {
    if (future.length) {
      previous.push(snapshot());
      context.putImageData(future.pop(), 0, 0);
    }
  });
  bind('clear', () => {
    remember();
    context.clearRect(0, 0, canvas.width, canvas.height);
  });
  bind('save', async () =>
    ctx.save(
      await canvasBlob(canvas),
      signature ? 'ToolKnit-signature.png' : 'ToolKnit-whiteboard.png',
      signature ? 'Signatures' : 'Whiteboards',
    ),
  );
  if (signature)
    bind('sign', () =>
      ctx.run(async (signal) => {
        const file = ctx.values('pdf')[0];
        if (!file || file.size > 100 * 1024 * 1024) throw new Error('请选择小于 100 MB 的 PDF');
        const { PDFDocument } = await import('pdf-lib');
        const document = await PDFDocument.load(await file.arrayBuffer());
        check(signal);
        const page = document.getPage(Number(value('page')) - 1),
          image = await document.embedPng(await (await canvasBlob(canvas)).arrayBuffer());
        const { width, height } = page.getSize(),
          w = (width * Number(value('sigwidth'))) / 100,
          h = (w * image.height) / image.width,
          x = (width * Number(value('x'))) / 100,
          y = height - (height * Number(value('y'))) / 100 - h;
        if (x + w > width || y < 0) throw new Error('签名超出页面，请调整尺寸或位置');
        page.drawImage(image, { x, y, width: w, height: h });
        await ctx.save(await document.save(), ctx.fileStem(file.name) + '-signed.pdf', 'Signatures', signal);
      }),
    );
}

function gradientTool(ctx) {
  const { controls, workspace, q, value, bind, on } = ctx;
  controls.innerHTML =
    field('颜色一', '<input type="color" data-field="a" value="#2349a6">') +
    field('颜色二', '<input type="color" data-field="b" value="#d28460">') +
    field(
      '渐变类型',
      select('mode', [
        ['linear', '线性'],
        ['radial', '径向'],
      ]),
    ) +
    field('角度', num('angle', 135, 0, 360)) +
    field('输出宽度 px', num('width', 1280, 1, 8192)) +
    field('输出高度 px', num('height', 720, 1, 8192)) +
    action('copy', '复制 CSS') +
    action('save', '保存 PNG', true);
  workspace.innerHTML =
    '<div class="expanded-preview"><div data-gradient style="width:100%;height:380px;border-radius:10px"></div></div><pre data-css></pre>';
  function css() {
    const a = value('a'),
      b = value('b'),
      angle = Number(value('angle'));
    return value('mode') === 'radial'
      ? `radial-gradient(circle, ${a}, ${b})`
      : `linear-gradient(${angle}deg, ${a}, ${b})`;
  }
  function update() {
    q('[data-gradient]').style.backgroundImage = css();
    q('[data-css]').textContent = 'background: ' + css() + ';';
  }
  on(controls, 'input', update);
  on(controls, 'change', update);
  bind('copy', () => navigator.clipboard.writeText(q('[data-css]').textContent));
  bind('save', async () => {
    const canvas = makeCanvas(Number(value('width')), Number(value('height'))),
      c = canvas.getContext('2d'),
      w = canvas.width,
      h = canvas.height,
      angle = (Number(value('angle')) * Math.PI) / 180,
      dx = Math.sin(angle),
      dy = -Math.cos(angle),
      span = (Math.abs(dx) * w + Math.abs(dy) * h) / 2;
    const gradient =
      value('mode') === 'radial'
        ? c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.hypot(w, h) / 2)
        : c.createLinearGradient(w / 2 - dx * span, h / 2 - dy * span, w / 2 + dx * span, h / 2 + dy * span);
    gradient.addColorStop(0, value('a'));
    gradient.addColorStop(1, value('b'));
    c.fillStyle = gradient;
    c.fillRect(0, 0, w, h);
    await ctx.save(await canvasBlob(canvas), 'ToolKnit-gradient.png', 'Gradients');
  });
  update();
}

function measureTool(ctx) {
  const { controls, workspace, q, values, value, bind, on, cleanup } = ctx;
  controls.innerHTML =
    field('截图或图片', file('image', 'image/*')) +
    action('paste', '粘贴截图') +
    action('clear', '清除测量') +
    action('copy', '复制测量结果');
  workspace.innerHTML =
    '<div class="expanded-preview" data-stage></div><pre data-result>导入截图后，点击两个像素位置进行测量。</pre>';
  let image = null,
    canvas = null,
    points = [];
  function draw() {
    if (!image || !canvas) return;
    const c = canvas.getContext('2d');
    c.clearRect(0, 0, canvas.width, canvas.height);
    c.drawImage(image, 0, 0);
    c.strokeStyle = '#e34f32';
    c.fillStyle = '#e34f32';
    c.lineWidth = Math.max(2, canvas.width / 600);
    for (const p of points) {
      c.beginPath();
      c.arc(p.x, p.y, c.lineWidth * 2, 0, Math.PI * 2);
      c.fill();
    }
    if (points.length === 2) {
      c.beginPath();
      c.moveTo(points[0].x, points[0].y);
      c.lineTo(points[1].x, points[1].y);
      c.stroke();
      const dx = points[1].x - points[0].x,
        dy = points[1].y - points[0].y;
      q('[data-result]').textContent =
        `水平 ${Math.abs(dx).toFixed(1)} px · 垂直 ${Math.abs(dy).toFixed(1)} px\n距离 ${Math.hypot(dx, dy).toFixed(2)} px · 角度 ${((Math.atan2(-dy, dx) * 180) / Math.PI) | 0}°`;
    }
  }
  async function load(blob) {
    const next = await loadImage(blob, ctx.signal);
    image?.close();
    image = next;
    canvas = makeCanvas(image.width, image.height);
    canvas.className = 'expanded-draw';
    q('[data-stage]').replaceChildren(canvas);
    points = [];
    q('[data-result]').textContent = `${image.width} × ${image.height} px · 请选择两个测量点`;
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        if (points.length === 2) points = [];
        points.push(point(canvas, event));
        draw();
      },
      { signal: ctx.signal },
    );
    draw();
  }
  on('[data-field="image"]', 'change', () =>
    load(values('image')[0]).catch((e) => ctx.status(e.message, true)),
  );
  bind('paste', async () => load(await clipboardImage()));
  bind('clear', () => {
    points = [];
    draw();
    q('[data-result]').textContent = '请选择两个测量点';
  });
  bind('copy', () => navigator.clipboard.writeText(q('[data-result]').textContent));
  cleanup(() => image?.close());
}

export async function mountExpandedTool(ctx) {
  switch (ctx.tool.id) {
    case 'qr-tool':
      return qrTool(ctx);
    case 'csv-chart':
      return chartTool(ctx);
    case 'signature-maker':
      return drawBoard(ctx, true);
    case 'whiteboard':
      return drawBoard(ctx);
    case 'gradient-maker':
      return gradientTool(ctx);
    case 'screen-measure':
      return measureTool(ctx);
  }
}
