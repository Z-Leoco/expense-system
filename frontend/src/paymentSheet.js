// 付款申请书图片底图的几何与数据规则（1080×629）
export const PAYMENT_W = 1080;
export const PAYMENT_H = 629;
export const PAYMENT_URL = '/forms/payment-sheet.jpg';
export const PAYMENT_MAX = 9999999.99;
const FS = 18;
const LINE = 28;
const DIG = '零壹贰叁肆伍陆柒捌玖';

function cell(x, w, cy, extra = {}) {
  const h = extra.hit ? 38 : LINE;
  return { x, y: Math.round(cy - h / 2), w, h, size: FS, align: 'left', ...extra };
}

export const PAY_F = {
  year: cell(435, 52, 139, { align: 'center' }), month: cell(535, 36, 139, { align: 'center' }),
  day: cell(600, 36, 139, { align: 'center' }),
  serialPrefix: cell(774, 84, 139, { align: 'center' }), serialNo: cell(912, 54, 139, { align: 'center' }),
  // 收款单位/账号/开户行共用映射区：右边界保持 670，向左扩展 80px，避免长公司名称被截断。
  payeeName: cell(220, 450, 174, { pl: 6 }), account: cell(220, 450, 221, { pl: 6 }),
  bank: cell(220, 450, 267, { pl: 6 }),
  attachmentCount: cell(176, 76, 361, { align: 'center' }),
  amount: cell(446, 202, 361, { align: 'right', pr: 8, bold: true, hit: true }),
  reason: { x: 698, y: 204, w: 322, h: 326, size: 18, multiline: true },
  review: { x: 150, y: 399, w: 216, h: 130, size: 18, multiline: true },
  finance: { x: 454, y: 399, w: 216, h: 130, size: 18, multiline: true },
  sigChief: cell(188, 58, 563, { align: 'center' }), sigBookkeeper: cell(326, 54, 563, { align: 'center' }),
  sigReviewer: cell(476, 58, 563, { align: 'center' }), sigCashier: cell(630, 72, 563, { align: 'center' }),
  sigMaker: cell(770, 80, 563, { align: 'center' }), sigReceiver: cell(964, 74, 563, { align: 'center' })
};
const UPPER_CENTERS = [258, 305, 351, 398, 445, 491, 538, 585, 632];
export const paymentUpperSlot = i => cell(UPPER_CENTERS[i] - 18, 36, 315, { align: 'center' });

export function todayParts(value = new Date()) {
  const d = value instanceof Date ? value : new Date(value);
  return {
    year: String(d.getFullYear()), month: String(d.getMonth() + 1).padStart(2, '0'),
    day: String(d.getDate()).padStart(2, '0')
  };
}

export function blankPaymentSheet() {
  return {
    formType: 'payment', ...todayParts(), serialPrefix: '', serialNo: '',
    payeeName: '', account: '', bank: '', amount: '', upper: Array(9).fill(''),
    attachmentCount: '', reason: '', review: '', finance: '',
    sig: { chief: '', bookkeeper: '', reviewer: '', cashier: '', maker: '', receiver: '' }
  };
}

// 新建/编辑时始终使用当天日期；历史详情直接传原始 data，不调用本函数即可保留原日期。
export function mergePaymentSheet(d = {}, app = {}) {
  const b = blankPaymentSheet();
  return {
    ...b, ...d, ...todayParts(),
    payeeName: d.payeeName ?? app.payee_name ?? '',
    account: d.account ?? app.payee_account ?? '',
    bank: d.bank ?? app.payee_bank ?? '',
    amount: d.amount ?? app.amount ?? '',
    reason: d.reason ?? app.reason ?? '',
    upper: Array.from({ length: 9 }, (_, i) => d.upper?.[i] ?? ''),
    sig: { ...b.sig, ...(d.sig || {}) }
  };
}

export function paymentAmount(form) {
  const n = Number(form?.amount);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

export function paymentSlotsFromAmount(value) {
  const n = Math.max(0, Math.min(PAYMENT_MAX, Math.round((Number(value) || 0) * 100) / 100));
  const cents = Math.round(n * 100), yuan = Math.floor(cents / 100);
  const digits = String(yuan).padStart(7, '0').split('');
  const cells = Array(9).fill('⊗');
  let started = false;
  for (let i = 0; i < 7; i++) {
    const digit = Number(digits[i]);
    if (!started && digit === 0) continue;
    started = true;
    cells[i] = DIG[digit];
  }
  if (yuan === 0) cells[6] = '零';
  cells[7] = DIG[Math.floor(cents / 10) % 10];
  cells[8] = DIG[cents % 10];
  return cells;
}

export function paymentTitle(form) {
  const payee = String(form?.payeeName || '').trim();
  return (payee ? `${payee}付款申请` : '付款申请').slice(0, 200);
}

export function paymentPos(f) {
  const s = { left: `${f.x}px`, top: `${f.y}px`, width: `${f.w}px`, height: `${f.h}px`,
    fontSize: `${f.size}px`, textAlign: f.align || 'left', lineHeight: `${f.multiline ? f.size * 1.45 : LINE}px` };
  if (!f.multiline) { s.paddingLeft = `${f.pl || 0}px`; s.paddingRight = `${f.pr || 0}px`; }
  return s;
}
