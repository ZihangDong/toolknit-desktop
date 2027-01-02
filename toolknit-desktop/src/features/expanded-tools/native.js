import { field, action, num, select, textInput } from './tool.js';
import { loadTauriDialog } from '../../platform/tauri-runtime.js';

const VIDEO_EXT = ['mp4', 'mov', 'mkv', 'avi', 'webm', 'wmv', 'm4v', 'ts'];
const NAME = (path) => String(path).split(/[\\/]/).at(-1);
function pathPicker(ctx, extensions, { multiple = false } = {}) {
  let paths = [];
  const render = () => {
    const node = ctx.q('[data-inputs]');
    node.replaceChildren();
    for (const path of paths) {
      const li = document.createElement('li'),
        name = document.createElement('span'),
        remove = document.createElement('button');
      name.textContent = NAME(path);
      name.title = path;
      remove.textContent = '移除';
      remove.onclick = () => {
        paths = paths.filter((item) => item !== path);
        render();
      };
      li.append(name, remove);
      node.append(li);
    }
    if (!paths.length) node.textContent = '请选择本地文件';
  };
  return {
    paths: () => paths.slice(),
    render,
    async choose() {
      const selected = await ctx.choose(extensions, multiple);
      if (selected.length) paths = multiple ? [...new Set([...paths, ...selected])] : selected;
      render();
    },
    async folder() {
      if (!ctx.isTauri) throw new Error('需要 Windows 桌面版');
      const { open } = await loadTauriDialog(),
        selected = await open({ directory: true, multiple: false });
      if (typeof selected === 'string') {
        paths = [...new Set([...paths, selected])];
        render();
      }
    },
  };
}
function resultView(ctx, result) {
  const output = ctx.q('[data-native-output]');
  if (!output) return;
  const paths = result.outputs || [result.outputPath].filter(Boolean);
  output.replaceChildren();
  for (const path of paths) {
    const li = document.createElement('li'),
      name = document.createElement('span'),
      open = document.createElement('button');
    name.textContent = path;
    open.textContent = '打开位置';
    open.onclick = () => ctx.invoke('open_path', { path }).catch((error) => ctx.status(error.message, true));
    li.append(name, open);
    output.append(li);
  }
  if (result.note) {
    const p = document.createElement('p');
    p.textContent = result.note;
    output.append(p);
  }
  if (paths.length) ctx.notify?.(paths[0]);
}
function nativeWorkspace(ctx) {
  ctx.workspace.innerHTML =
    '<h2>输入文件</h2><ul class="expanded-list" data-inputs></ul><h2>处理结果</h2><ul class="expanded-list" data-native-output></ul>';
}
function archiveTool(ctx) {
  const { controls, value, bind, q } = ctx;
  nativeWorkspace(ctx);
  controls.innerHTML =
    action('files', '添加文件 / 压缩包') +
    action('folders', '添加文件夹') +
    field(
      '操作',
      select('mode', [
        ['create', '压缩打包'],
        ['extract', '解压缩'],
      ]),
    ) +
    field(
      '输出格式',
      select('format', [
        ['zip', 'ZIP'],
        ['7z', '7z（需 7-Zip）'],
      ]),
    ) +
    field('压缩文件名', textInput('name', 'ToolKnit-archive')) +
    action('run', '开始处理', true);
  const picker = pathPicker(ctx, ['*'], { multiple: true });
  picker.render();
  bind('files', picker.choose);
  bind('folders', picker.folder);
  bind('run', () =>
    ctx.run(async (signal) => {
      const inputs = picker.paths();
      if (!inputs.length) throw new Error('请选择文件或文件夹');
      const result = await ctx.nativeCommand(
        value('mode') === 'create' ? 'archive-create' : 'archive-extract',
        { inputs, format: value('format'), name: value('name') },
        signal,
        'Archives',
      );
      resultView(ctx, result);
    }),
  );
}
function videoTool(ctx) {
  const { controls, value, bind } = ctx,
    compress = ctx.tool.id === 'video-compress';
  nativeWorkspace(ctx);
  controls.innerHTML =
    action('files', '添加视频') +
    (compress
      ? field(
          '压缩方式',
          select('mode', [
            ['quality', '按画质'],
            ['size', '目标体积（近似）'],
          ]),
        ) +
        field('画质 CRF（越低越清晰）', num('quality', 26, 15, 40)) +
        field('目标大小 MB', num('size', 20, 1, 2048)) +
        field(
          '最大分辨率',
          select('resolution', [
            ['0', '保持原分辨率'],
            ['1080', '1080p'],
            ['720', '720p'],
            ['480', '480p'],
          ]),
        )
      : field(
          '水印类型',
          select('mode', [
            ['text', '文字水印'],
            ['logo', 'Logo 图片'],
          ]),
        ) +
        field('文字', textInput('text', 'ToolKnit')) +
        action('logo', '选择 Logo 文件') +
        field(
          '位置',
          select('position', [
            ['bottom-right', '右下角'],
            ['top-left', '左上角'],
            ['top-right', '右上角'],
            ['bottom-left', '左下角'],
            ['center', '画面居中'],
          ]),
        ) +
        field('透明度 %', num('opacity', 65, 5, 100)) +
        field('字号 / Logo 宽度像素', num('marksize', 48, 12, 1000))) +
    action('run', '开始处理', true);
  let logo = '';
  const picker = pathPicker(ctx, VIDEO_EXT, { multiple: true });
  picker.render();
  bind('files', picker.choose);
  if (!compress)
    bind('logo', async () => {
      [logo] = await ctx.choose(['png', 'jpg', 'jpeg', 'webp']);
      if (logo) ctx.q('[data-action="logo"]').textContent = NAME(logo);
    });
  bind('run', () =>
    ctx.run(async (signal) => {
      if (!picker.paths().length) throw new Error('请选择视频');
      const result = await ctx.nativeCommand(
        compress ? 'video-compress' : 'video-watermark',
        {
          inputs: picker.paths(),
          mode: value('mode'),
          quality: Number(value('quality')),
          targetSize: Number(value('size')),
          resolution: Number(value('resolution')),
          text: value('text'),
          logo,
          position: value('position'),
          opacity: Number(value('opacity')),
          markSize: Number(value('marksize')),
        },
        signal,
        'Videos',
      );
      resultView(ctx, result);
    }),
  );
}

function conversionTool(ctx) {
  const { controls, bind } = ctx,
    djvu = ctx.tool.id === 'djvu-to-pdf';
  nativeWorkspace(ctx);
  controls.innerHTML =
    action('files', djvu ? '添加 DjVu 文件' : '添加 PDF 文件') +
    `<p class="expanded-hint">${djvu ? '使用 DjVuLibre 的 ddjvu 解码器，可选择已安装的 ddjvu.exe。' : '使用 Ghostscript 的 pdfwrite 将字体转换为轮廓，可选择已安装的 gswin64c.exe。'} 文件在本机处理。</p>` +
    action('program', '选择已安装的转换程序') +
    action('official', '打开官方安装页面') +
    action('run', '开始转换', true);
  const picker = pathPicker(ctx, djvu ? ['djvu', 'djv'] : ['pdf'], { multiple: true });
  picker.render();
  let executable = '';
  bind('files', picker.choose);
  bind('program', async () => {
    [executable] = await ctx.choose(['exe']);
    if (executable) ctx.q('[data-action="program"]').textContent = NAME(executable);
  });
  bind('official', () =>
    ctx.openExternalUrl?.(
      djvu ? 'https://djvu.sourceforge.net/' : 'https://ghostscript.com/releases/gsdnld.html',
    ),
  );
  bind('run', () =>
    ctx.run(async (signal) => {
      if (!picker.paths().length) throw new Error('请选择待转换的文件');
      resultView(
        ctx,
        await ctx.nativeCommand(
          djvu ? 'djvu-to-pdf' : 'pdf-text-outlines',
          { inputs: picker.paths(), executable },
          signal,
          'PDF',
        ),
      );
    }),
  );
}

async function speechTool(ctx) {
  const { controls, workspace, q, value, bind, cleanup } = ctx;
  controls.innerHTML =
    field('朗读文字', '<textarea data-field="text" rows="8" placeholder="请输入朗读文字"></textarea>') +
    field('本地语音', '<select data-field="voice"><option value="">系统默认</option></select>') +
    field('语速', num('rate', 1, 0.5, 2, 0.1)) +
    action('play', '朗读试听') +
    action('stop', '停止') +
    action('save', '导出 WAV', true);
  workspace.innerHTML =
    '<p>使用 Windows 已安装的本地合成语音。可通过系统语言设置安装更多语音。</p><audio data-audio controls></audio><ul class="expanded-list" data-native-output></ul>';
  let voices = [];
  if (ctx.isTauri) {
    try {
      voices = await ctx.invoke('expanded_voices');
      for (const voice of voices)
        q('[data-field="voice"]').append(new Option(`${voice.name} (${voice.language})`, voice.id));
    } catch (error) {
      ctx.status(error.message, true);
    }
  }
  bind('play', () => {
    const text = value('text').trim();
    if (!text || text.length > 10000) throw new Error('请输入 1–10000 个字符');
    if (!globalThis.speechSynthesis) throw new Error('语音试听不可用，可导出 WAV');
    globalThis.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = Number(value('rate'));
    const choices = speechSynthesis.getVoices().filter((voice) => voice.localService);
    const chosen = voices.find((voice) => voice.id === value('voice'));
    const selected =
      choices.find((voice) => voice.name === chosen?.name) ||
      choices.find((voice) => voice.lang?.startsWith(/[\u3400-\u9fff]/.test(text) ? 'zh' : 'en')) ||
      choices[0];
    if (!selected) throw new Error('没有可用的本地语音，可尝试导出 WAV');
    utterance.voice = selected;
    speechSynthesis.speak(utterance);
  });
  bind('stop', () => globalThis.speechSynthesis?.cancel());
  bind('save', () =>
    ctx.run(async (signal) => {
      const text = value('text').trim();
      if (!text || text.length > 10000) throw new Error('请输入 1–10000 个字符');
      const result = await ctx.nativeCommand(
        'speech',
        { text, voice: value('voice'), rate: Number(value('rate')) },
        signal,
        'Speech',
      );
      resultView(ctx, result);
      const data = await ctx.read(result.outputPath, 100 * 1024 * 1024),
        url = URL.createObjectURL(new Blob([data], { type: 'audio/wav' }));
      q('[data-audio]').src = url;
      cleanup(() => URL.revokeObjectURL(url));
    }),
  );
  cleanup(() => {
    globalThis.speechSynthesis?.cancel();
    q('[data-audio]')?.pause();
  });
}

export async function mountExpandedTool(ctx) {
  switch (ctx.tool.id) {
    case 'archive-files':
      return archiveTool(ctx);
    case 'video-compress':
    case 'video-watermark':
      return videoTool(ctx);
    case 'djvu-to-pdf':
    case 'pdf-text-outlines':
      return conversionTool(ctx);
    case 'text-to-speech':
      return speechTool(ctx);
  }
}
