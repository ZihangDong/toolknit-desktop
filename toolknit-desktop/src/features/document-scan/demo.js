// Only the acquisition source is simulated. Pages still go through the real
// batch editor, replacement confirmation, image encoders and output writer.
import { getLang } from '../../i18n.js';

export function sampleScanners(tr) {
  const flatbed = { feeder: false, duplex: false, dpi: [200, 150, 300], color: [3, 2, 0], paper: [0, 1, 11] };
  const feeder = { ...flatbed, feeder: true, duplex: true };
  return [
    { id: 'demo-front', name: tr('frontDesk'), connection: 'usb', sources: [feeder, flatbed] },
    { id: 'demo-finance', name: tr('finance'), connection: 'lan', sources: [flatbed, { ...feeder, duplex: false }] }
  ];
}

export function samplePlan(job, sheets, event) {
  const { feeder, duplex, limit } = job.settings;
  const count = job.mode === 'replace' || !feeder ? 1 : sheets * (duplex ? 2 : 1);
  if (!Number.isInteger(count) || count < 1 || count > limit) throw new Error('limit');
  return { count, event, controller: new AbortController(), english: getLang() === 'en' };
}

function waitForFeed(signal) {
  return new Promise((resolve, reject) => {
    function stop() {
      clearTimeout(timer);
      reject(new Error('cancelled'));
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, 720);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

export async function scanSamples(job, receive) {
  const { event, count, controller } = job.sample;
  const { signal } = controller;
  for (let i = 0; i < count; i++) {
    await waitForFeed(signal);
    if (event === 'jam') throw new Error('jam');
    const page = await renderSheet(job, i);
    if (signal.aborted) throw new Error('cancelled');
    await receive(page);
    if (event === 'disconnect' && i + 1 === Math.min(count, 2)) throw new Error('offline');
  }
}

async function renderSheet(job, index) {
  const { paper, dpi, color, duplex } = job.settings;
  const en = job.sample.english;
  const [mmW, mmH] = ({ 0: [210,297], 1: [215.9,279.4], 11: [148,210] })[paper];
  const canvas = new OffscreenCanvas(Math.round(mmW * dpi / 25.4), Math.round(mmH * dpi / 25.4));
  const c = canvas.getContext('2d');
  const w = 800, h = w * mmH / mmW, scale = canvas.width / w;
  c.scale(scale, scale);
  const black = color === 0, ink = black ? '#000' : '#223044';
  const accent = color === 3 ? (job.deviceId === 'demo-front' ? '#195b82' : '#176855') : black ? '#000' : '#454545';
  const muted = color === 3 ? '#52667a' : black ? '#000' : '#565656';
  const rule = black ? '#000' : color === 3 ? '#bcc9d1' : '#c8c8c8';
  const print = (value, x, y, size = 18, fill = ink, weight = 400, align = 'left') => {
    c.fillStyle = fill;
    c.font = `${weight} ${size}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    c.textAlign = align;
    c.fillText(value, x, y);
  };
  const bar = (y, height = 1, fill = rule) => {
    c.fillStyle = fill;
    c.fillRect(62, y, w - 124, height);
  };
  const n = job.index + index + 1;
  const side = duplex ? (index % 2 ? (en ? 'Back' : '背面') : (en ? 'Front' : '正面')) : '';
  const serial = String(n).padStart(3, '0');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, w, h + 1);
  bar(58, 5, accent);
  print(en ? 'TOOLKNIT   /   SAMPLE' : 'TOOLKNIT   /   演示样张', 62, 101, 17, accent, 700);
  print('TK–' + serial, 738, 103, 25, ink, 600, 'right');
  print(en ? 'Office supply handover' : '办公用品交接清单', 62, 183, 39, ink, 700);
  print(job.label, 62, 230, 18, muted);
  print([side, dpi + ' DPI'].filter(Boolean).join('   /   '), 738, 230, 17, muted, 400, 'right');
  bar(271, 53, accent);
  const columns = [83, 166, 494, 708];
  const heads = en ? ['No.', 'Item', 'Unit', 'Quantity'] : ['序号', '物品名称', '单位', '数量'];
  heads.forEach((head, i) => print(head, columns[i], 305, 17, '#fff', 600, i === 3 ? 'right' : 'left'));
  const items = en ? ['Copy paper', 'Document folder', 'Binder clips', 'Notebook', 'Gel pens', 'Envelopes']
    : ['复印纸', '文件夹', '长尾夹', '工作笔记本', '签字笔', '信封'];
  const units = en ? ['ream', 'piece', 'box', 'book', 'box', 'pack'] : ['包', '个', '盒', '本', '盒', '包'];
  for (let i = 0; i < items.length; i++) {
    const y = 364 + i * 60;
    const k = (i + n - 1) % items.length;
    print(String(i + 1).padStart(2, '0'), columns[0], y, 17, muted);
    print(items[k], columns[1], y, 19);
    print(units[k], columns[2], y);
    print(String(1 + (n * 7 + k * 3) % 27), columns[3], y, 19, ink, 600, 'right');
    bar(y + 20);
  }
  print(en ? 'Notes' : '交接备注', 62, 744, 18, ink, 600);
  print(en ? 'Please check the quantities and sign below.' : '请核对物品名称及数量，确认无误后签字。', 62, 781, 18, muted);
  print(en ? 'Issued by' : '移交人', 62, 869);
  print(en ? 'Received by' : '接收人', 430, 869);
  c.fillStyle = rule;
  c.fillRect(155, 875, 194, 1);
  c.fillRect(548, 875, 190, 1);
  bar(h - 100);
  print(en ? 'Sample document for scan preview' : '文档扫描演示样张', 62, h - 62, 16, muted);
  print(serial, 738, h - 62, 18, accent, 700, 'right');
  try { return await canvas.convertToBlob({ type: 'image/png' }); }
  finally { canvas.width = canvas.height = 0; }
}
