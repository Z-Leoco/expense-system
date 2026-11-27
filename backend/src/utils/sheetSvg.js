const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { paymentSlotsFromAmount, expenseSlotsFromAmount, normalizePaymentSheet, applicationToPaymentSheet } = require('./formSheet');

const ASSET_DIR = path.join(__dirname, '../assets/forms');
const imageCache = new Map();

function imageData(name) {
  if (!imageCache.has(name)) {
    const file = path.join(ASSET_DIR, name);
    imageCache.set(name, fs.readFileSync(file).toString('base64'));
  }
  return imageCache.get(name);
}
function esc(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function xFor(g) {
  return g.align === 'center' ? g.x + g.w / 2 : g.align === 'right' ? g.x + g.w - (g.pr || 0) : g.x + (g.pl || 0);
}
function anchor(g) {
  return g.align === 'center' ? 'middle' : g.align === 'right' ? 'end' : 'start';
}
function textEl(g, value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const weight = g.bold ? ' font-weight="700"' : '';
  return `<text x="${xFor(g)}" y="${g.y + g.h / 2}" font-size="${g.size}"${weight} text-anchor="${anchor(g)}" dominant-baseline="central">${esc(text)}</text>`;
}
function charWidth(ch, size) {
  if (ch === '\t') return size * 1.6;
  if (/[^\x00-\xff]/.test(ch)) return size;
  return size * 0.56;
}
function multilineEl(g, value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const maxW = g.w - 12, lh = g.size * 1.5;
  const lines = [];
  let line = '', width = 0;
  for (const ch of text) {
    if (ch === '\n' || width + charWidth(ch) > maxW) {
      if (line) lines.push(line);
      line = ch === '\n' ? '' : ch;
      width = line ? charWidth(ch, g.size) : 0;
    } else {
      line += ch;
      width += charWidth(ch, g.size);
    }
    if ((lines.length + 1) * lh > g.h - 8) break;
  }
  if (line && (lines.length + 1) * lh <= g.h - 2) lines.push(line);
  return `<text font-size="${g.size}">${lines.map((l, i) =>
    `<tspan x="${g.x + 6}" y="${g.y + 8 + lh / 2 + i * lh}">${esc(l)}</tspan>`).join('')}</text>`;
}
function svgDoc(width, height, image, elements) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <image href="data:image/jpeg;base64,${image}" x="0" y="0" width="${width}" height="${height}"/>
  <g fill="#1a1a1a" font-family="SimSun, 'Songti SC', 'Noto Serif CJK SC', serif">${elements.join('\n    ')}</g>
</svg>`;
}
function cell(x, w, cy, extra = {}) {
  const h = extra.hit ? 56 : 34;
  return { x, y: Math.round(cy - h / 2), w, h, size: extra.size || 26, align: 'left', ...extra };
}
function fmtAmount(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n.toFixed(2) : '';
}

function renderExpenseSheet(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const F = {
    dept: cell(278, 400, 265, { pl: 4 }), year: cell(698, 86, 265, { align: 'center' }),
    month: cell(826, 76, 265, { align: 'center' }), day: cell(932, 104, 265, { align: 'center' }),
    pages: cell(1446, 148, 265, { align: 'center' }),
    total: cell(690, 240, 991, { align: 'right', pr: 8, bold: true }),
    loan: cell(1065, 157, 1066, { align: 'right', pr: 6 }), refund: cell(1442, 126, 1066, { align: 'right', pr: 6 }),
    remark: { x: 1024, y: 295, w: 596, h: 206, size: 24 },
    deptReview: { x: 1024, y: 515, w: 250, h: 505, size: 24 },
    leaderReview: { x: 1366, y: 515, w: 254, h: 505, size: 24 },
    sigAccount: cell(256, 164, 1140, { pl: 16 }), sigReview: cell(486, 162, 1140, { pl: 16 }),
    sigAccountant: cell(713, 167, 1140, { pl: 16 }), sigCashier: cell(941, 161, 1140, { pl: 16 }),
    sigApplicant: cell(1201, 163, 1140, { pl: 16 }), sigReceiver: cell(1463, 163, 1140, { pl: 16 })
  };
  const rowCy = [400, 474, 548, 622, 696, 769, 843, 917];
  const upperX = [275, 359, 440, 523, 605, 689, 772, 849];
  const rows = Array.from({ length: 8 }, (_, i) => d.rows?.[i] || {});
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const upper = Array.isArray(d.upper) && d.upper.some(Boolean)
    ? Array.from({ length: 8 }, (_, i) => d.upper?.[i] || '')
    : expenseSlotsFromAmount(total);
  const els = [
    textEl(F.dept, d.dept), textEl(F.year, d.year), textEl(F.month, d.month), textEl(F.day, d.day),
    textEl(F.pages, d.pages), textEl(F.total, fmtAmount(total)), textEl(F.loan, d.loan), textEl(F.refund, d.refund),
    multilineEl(F.remark, d.remark), multilineEl(F.deptReview, d.deptReview), multilineEl(F.leaderReview, d.leaderReview),
    textEl(F.sigAccount, d.sig?.account), textEl(F.sigReview, d.sig?.review), textEl(F.sigAccountant, d.sig?.accountant),
    textEl(F.sigCashier, d.sig?.cashier), textEl(F.sigApplicant, d.sig?.applicant), textEl(F.sigReceiver, d.sig?.receiver)
  ];
  rows.forEach((r, i) => {
    els.push(textEl(cell(140, 536, rowCy[i], { hit: true, pl: 10 }), r.purpose));
    els.push(textEl(cell(690, 240, rowCy[i], { align: 'right', pr: 8, hit: true }), fmtAmount(r.amount)));
  });
  upper.forEach((u, i) => els.push(textEl(cell(upperX[i], 48, 1066, { align: 'center' }), u)));
  return svgDoc(1694, 1243, imageData('expense-sheet.jpg'), els);
}

function renderPaymentSheet(raw, app = {}) {
  const d = raw ? normalizePaymentSheet(raw) : applicationToPaymentSheet(app);
  if (raw?.year && raw?.month && raw?.day) {
    // 已保存的单据保留保存当天日期，不能因打包下载而变成当前日期。
    d.year = String(raw.year); d.month = String(raw.month); d.day = String(raw.day);
  }
  const F = {
    year: cell(435, 52, 139, { align: 'center', size: 18 }), month: cell(535, 36, 139, { align: 'center', size: 18 }),
    day: cell(600, 36, 139, { align: 'center', size: 18 }),
    serialPrefix: cell(774, 84, 139, { align: 'center', size: 18 }), serialNo: cell(912, 54, 139, { align: 'center', size: 18 }),
    payeeName: cell(300, 370, 174, { pl: 6, size: 18 }), account: cell(300, 370, 221, { pl: 6, size: 18 }),
    bank: cell(300, 370, 267, { pl: 6, size: 18 }),
    attachmentCount: cell(176, 76, 361, { align: 'center', size: 18 }),
    amount: cell(446, 202, 361, { align: 'right', pr: 8, bold: true, size: 18, hit: true }),
    reason: { x: 698, y: 204, w: 322, h: 326, size: 18 },
    review: { x: 150, y: 399, w: 216, h: 130, size: 18 },
    finance: { x: 454, y: 399, w: 216, h: 130, size: 18 },
    sigChief: cell(188, 58, 563, { align: 'center', size: 18 }), sigBookkeeper: cell(326, 54, 563, { align: 'center', size: 18 }),
    sigReviewer: cell(476, 58, 563, { align: 'center', size: 18 }), sigCashier: cell(630, 72, 563, { align: 'center', size: 18 }),
    sigMaker: cell(770, 80, 563, { align: 'center', size: 18 }), sigReceiver: cell(964, 74, 563, { align: 'center', size: 18 })
  };
  const centers = [258, 305, 351, 398, 445, 491, 538, 585, 632];
  const els = [
    textEl(F.year, d.year), textEl(F.month, d.month), textEl(F.day, d.day),
    textEl(F.serialPrefix, d.serialPrefix), textEl(F.serialNo, d.serialNo),
    textEl(F.payeeName, d.payeeName), textEl(F.account, d.account), textEl(F.bank, d.bank),
    textEl(F.attachmentCount, d.attachmentCount), textEl(F.amount, fmtAmount(d.amount)),
    multilineEl(F.reason, d.reason), multilineEl(F.review, d.review), multilineEl(F.finance, d.finance),
    textEl(F.sigChief, d.sig.chief), textEl(F.sigBookkeeper, d.sig.bookkeeper), textEl(F.sigReviewer, d.sig.reviewer),
    textEl(F.sigCashier, d.sig.cashier), textEl(F.sigMaker, d.sig.maker), textEl(F.sigReceiver, d.sig.receiver)
  ];
  paymentSlotsFromAmount(d.amount).forEach((u, i) => {
    els.push(textEl(cell(centers[i] - 18, 36, 315, { align: 'center', size: 18 }), u));
  });
  return svgDoc(1080, 629, imageData('payment-sheet.jpg'), els);
}

function renderApplicationSheet(app, raw) {
  return app.type === 'expense' ? renderExpenseSheet(raw) : renderPaymentSheet(raw, app);
}

// ZIP 中直接提供真实 PNG；输出 2 倍分辨率，便于后续打印和查看。
async function renderApplicationSheetPng(app, raw) {
  const svg = renderApplicationSheet(app, raw);
  const width = app.type === 'expense' ? 3388 : 2160;
  return sharp(Buffer.from(svg, 'utf8')).resize({ width }).png({ compressionLevel: 9 }).toBuffer();
}

module.exports = { renderApplicationSheet, renderApplicationSheetPng, renderExpenseSheet, renderPaymentSheet };
