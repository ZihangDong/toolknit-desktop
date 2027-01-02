import { EXPANDED_TOOLS } from './catalog.js';

const notes = {
  'invoice-print': [
    '导入 PDF 或图片，选择每张 A4 的票据数量和间距，生成预览后导出。',
    'Import PDFs or images, choose the number of items per A4 page and export the layout.',
  ],
  'id-card-copy': [
    '正反面按 85.6×54 mm 排版，可选防盗水印和日期。检查证件是否已拍正后按实际尺寸打印。',
    'Arrange the two sides at 85.6 × 54 mm with an optional dated watermark. Check alignment and print at actual size.',
  ],
  'pdf-translate': [
    '需要已安装的本地翻译模型。扫描页按需启用 OCR；译文按原位置近似排版，完整译文可导出 TXT。',
    'Requires the installed local translation model. Optional OCR for scanned pages; layout is approximate and the full translation is available as TXT.',
  ],
  'archive-files': [
    'ZIP 直接处理。7z 压缩和 7z/RAR 等解压需要本地 7-Zip。解压另存目录并校验路径、链接及解压体积。',
    'ZIP uses the native archive implementation. 7z and RAR extraction require installed 7-Zip. Extraction uses a separate directory and validates entry paths and sizes.',
  ],
  'image-editor': [
    '支持图层添加、显隐、顺序、透明度、画笔、文字与调色；导出 PNG 或 JPG。',
    'Add, reorder and hide layers, change opacity, draw text or brush strokes and export PNG or JPG.',
  ],
  'image-watermark': [
    '添加多张图片，设置文字或 Logo、位置、大小和透明度，预览后批量导出。',
    'Add images, set text or logo, position, size and opacity, preview and batch export.',
  ],
  'image-upscale': [
    '本地 ONNX 3× 超分模型支持平铺推理，可选 2×/3×/4× 输出；另有插值与锐化。AI 输入上限 400 万像素。',
    'The local ONNX 3× super-resolution model processes tiles and supports 2×, 3× and 4× output. AI input is limited to four million pixels.',
  ],
  'id-photo': [
    '可对纯色背景换色，复杂背景使用已安装的本地抠图模型。支持常见证件照尺寸及 A4 排版。',
    'Replace solid backgrounds or use the installed local matting model for complex backgrounds. Export standard ID photo sizes and A4 sheets.',
  ],
  'video-compress': [
    '需要 FFmpeg。支持 CRF、分辨率及两遍目标体积编码，目标体积为近似值。',
    'Requires FFmpeg. Supports CRF, resolution and two-pass approximate target-size encoding.',
  ],
  'video-watermark': [
    '需要 FFmpeg。支持文字或 Logo、五个位置以及透明度设置。',
    'Requires FFmpeg. Supports text or logo, five positions and opacity.',
  ],
  'qr-tool': [
    '生成 PNG 二维码，或从本地图片、剪贴板截图识别二维码内容。',
    'Generate PNG QR codes or decode local images and clipboard screenshots.',
  ],
  'text-to-speech': [
    '使用已安装的 Windows 本地语音，指定语速及导出 WAV。',
    'Use installed Windows voices, adjust speech rate and export WAV.',
  ],
  'pdf-text-outlines': [
    '需安装 Ghostscript；通过 pdfwrite 文字转路径模式输出新的 PDF。',
    'Requires installed Ghostscript. Exports a new PDF using pdfwrite text outlines.',
  ],
  'djvu-to-pdf': [
    '需安装 DjVuLibre 的 ddjvu；导入 DjVu 后输出 PDF。',
    'Requires the installed DjVuLibre ddjvu executable and exports a PDF.',
  ],
  'image-remove-watermark': [
    '框选区域，使用背景插值或干净像素取样修复；复杂内容由用户核对。',
    'Select a region and repair it from surrounding colors or a clean texture sample. Review complex backgrounds.',
  ],
  'image-grid-split': [
    '按自定义行列切割原图并 ZIP 打包，无重叠和丢列。',
    'Split original images into custom grid cells and export a ZIP archive.',
  ],
  'image-metadata': [
    '查看 EXIF、GPS、XMP、IPTC 及 PNG 文本元数据，导出 JSON 或重新编码清除。',
    'Inspect EXIF, GPS, XMP, IPTC and PNG text metadata, export JSON, or re-encode to remove metadata.',
  ],
  'csv-chart': [
    '导入 CSV 或粘贴数据，选择分类与数值列，生成柱形、折线或饼图并导出 PNG。',
    'Import or paste CSV, choose category and numeric columns, and export a bar, line or pie chart.',
  ],
  'signature-maker': [
    '绘制手写签名，导出透明 PNG，或指定 PDF 页和位置放置签名图片。',
    'Draw a signature, export transparent PNG, or place the signature image on a chosen PDF page.',
  ],
  whiteboard: [
    '绘制画笔、线条、箭头、矩形、椭圆和文字，支持撤销与 PNG 导出。',
    'Draw strokes, lines, arrows, rectangles, ellipses and text with undo and PNG export.',
  ],
  'gradient-maker': [
    '设置两色、线性角度或径向渐变，导出 CSS 和指定大小 PNG。',
    'Set two colors, a linear angle or radial gradient, then export CSS and PNG.',
  ],
  'screen-measure': [
    '导入截图或粘贴剪贴板，选择两点测量像素距离及角度。',
    'Load a screenshot or paste an image and measure pixel distance and angle between points.',
  ],
  'unit-converter': [
    '选择单位类别，输入原单位与目标单位，实时得到换算结果。',
    'Choose a unit category and units for a live conversion.',
  ],
  'number-to-words': [
    '输入最多 18 位整数、两位小数，复制人民币大写或英文数字。',
    'Enter up to 18 whole digits and two decimal digits and copy RMB or English number words.',
  ],
  'percentage-calculator': [
    '支持百分占比、增长率、百分值、折扣及反算。',
    'Calculate shares, growth, percentages, discounts and inverse percentages.',
  ],
  'focus-timer': [
    '番茄钟、秒表和倒计时；应用运行期间可保持计时和结束提醒。',
    'Pomodoro, stopwatch and countdown continue while the app is running.',
  ],
  'daily-planner': [
    '本地保存日程，按日期查询、标记完成、导出 JSON；应用运行期间提醒。',
    'Keep local appointments, mark them complete, export JSON, and receive reminders while the app is running.',
  ],
  'device-test': [
    '切换检测类型；麦克风摄像头需系统授权，屏幕检测为全屏纯色切换。',
    'Choose a test type; microphone and camera need system access and screen testing uses full-screen colors.',
  ],
};

export function expandedHelp(lang) {
  const title = lang === 'en' ? 'Expanded desktop tools' : '新增桌面工具';
  return {
    title,
    html: `<div class="help-doc"><h2>${title}</h2>${EXPANDED_TOOLS.map((tool) => `<h3>${lang === 'en' ? tool.en : tool.zh}</h3><p>${notes[tool.id][lang === 'en' ? 1 : 0]}</p>`).join('')}</div>`,
  };
}
