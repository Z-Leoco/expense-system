// 费用报销单图片底图的几何与数据规则（底图 1694×1243，8 行用途）
export const SHEET_W = 1694;
export const SHEET_H = 1243;
export const SHEET_URL = '/forms/expense-sheet.jpg';
const FS = 26;
const LINE = 34;
const DIG = '零壹贰叁肆伍陆柒捌玖';

function cell(x, w, cy, extra = {}) {
  const h = extra.hit ? 56 : LINE;
  return { x, y: Math.round(cy - h / 2), w, h, size: FS, align: 'left', ...extra };
}
export const ROW_CY = [400, 474, 548, 622, 696, 769, 843, 917];
const UPPER_X = [275, 359, 440, 523, 605, 689, 772, 849];
export const F = {
  dept: cell(278, 400, 265, { pl: 4 }), year: cell(698, 86, 265, { align: 'center' }),
  month: cell(826, 76, 265, { align: 'center' }), day: cell(932, 104, 265, { align: 'center' }),
  pages: cell(1446, 148, 265, { align: 'center' }),
  total: cell(690, 240, 991, { align: 'right', pr: 8, bold: true }),
  loan: cell(1065, 157, 1066, { align: 'right', pr: 6 }), refund: cell(1442, 126, 1066, { align: 'right', pr: 6 }),
  remark: { x: 1024, y: 295, w: 596, h: 206, size: 24, multiline: true },
  deptReview: { x: 1024, y: 515, w: 250, h: 505, size: 24, multiline: true },
  leaderReview: { x: 1366, y: 515, w: 254, h: 505, size: 24, multiline: true },
  sigAccount: cell(256, 164, 1140, { pl: 16 }), sigReview: cell(486, 162, 1140, { pl: 16 }),
  sigAccountant: cell(713, 167, 1140, { pl: 16 }), sigCashier: cell(941, 161, 1140, { pl: 16 }),
  sigApplicant: cell(1201, 163, 1140, { pl: 16 }), sigReceiver: cell(1463, 163, 1140, { pl: 16 })
};
export const rowPurpose = i => cell(140, 536, ROW_CY[i], { hit: true, pl: 10 });
export const rowAmount = i => cell(690, 240, ROW_CY[i], { align: 'right', pr: 8, hit: true });
export const upperSlot = i => cell(UPPER_X[i], 48, 1066, { align: 'center' });

export function todayParts(value = new Date()) {
  const d = value instanceof Date ? value : new Date(value);
  return {
    year: String(d.getFullYear()), month: String(d.getMonth() + 1).padStart(2, '0'),
    day: String(d.getDate()).padStart(2, '0')
  };
}

export function blankSheet() {
  return {
    dept: '', ...todayParts(), pages: '',
    rows: Array.from({ length: 8 }, () => ({ purpose: '', amount: '' })),
    upper: Array(8).fill(''), loan: '', refund: '', remark: '', deptReview: '', leaderReview: '',
    sig: { account: '', review: '', accountant: '', cashier: '', applicant: '', receiver: '' }
  };
}
export function mergeSheet(d = {}) {
  const b = blankSheet();
  return { ...b, ...d, ...todayParts(),
    rows: Array.from({ length: 8 }, (_, i) => ({ purpose: '', amount: '', ...(d.rows?.[i] || {}) })),
    upper: Array.from({ length: 8 }, (_, i) => d.upper?.[i] ?? ''),
    sig: { ...b.sig, ...(d.sig || {}) } };
}
export function sheetTotal(form) {
  return Math.round((form?.rows || []).reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100;
}
// 按实际金额逐位落格，首个有效数字前留空，其后所有 0 均写“零”
export function slotsFromAmount(v) {
  const n = Math.max(0, Math.min(999999.99, Math.round((Number(v) || 0) * 100) / 100));
  const cents = Math.round(n * 100), yuan = Math.floor(cents / 100);
  const digits = String(yuan).padStart(6, '0').split('');
  const cells = Array(8).fill('⊗');
  let started = false;
  for (let i = 0; i < 6; i++) {
    const d = Number(digits[i]);
    if (!started && d === 0) continue;
    started = true;
    cells[i] = DIG[d];
  }
  if (yuan === 0) cells[5] = '零';
  cells[6] = DIG[Math.floor(cents / 10) % 10];
  cells[7] = DIG[cents % 10];
  return cells;
}
export function pos(f) {
  const s = { left: `${f.x}px`, top: `${f.y}px`, width: `${f.w}px`, height: `${f.h}px`,
    fontSize: `${f.size}px`, textAlign: f.align || 'left', lineHeight: `${f.multiline ? f.size * 1.45 : LINE}px` };
  if (!f.multiline) { s.paddingLeft = `${f.pl || 0}px`; s.paddingRight = `${f.pr || 0}px`; }
  return s;
}
