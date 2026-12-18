const DIG = '零壹贰叁肆伍陆柒捌玖';

function text(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}

function dateParts(value = new Date()) {
  const d = value instanceof Date ? value : new Date(value);
  const valid = !Number.isNaN(d.getTime()) ? d : new Date();
  return {
    year: String(valid.getFullYear()),
    month: String(valid.getMonth() + 1).padStart(2, '0'),
    day: String(valid.getDate()).padStart(2, '0')
  };
}

// 付款金额栏：佰/拾/万/仟/佰/拾/元/角/分，共 9 格。
// 首个有效数字前留空，其后所有 0 都写“零”，角分始终保留。
function paymentSlotsFromAmount(value) {
  const n = Math.max(0, Math.min(9999999.99, Math.round((Number(value) || 0) * 100) / 100));
  const cents = Math.round(n * 100);
  const yuan = Math.floor(cents / 100);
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

function expenseSlotsFromAmount(value) {
  const n = Math.max(0, Math.min(999999.99, Math.round((Number(value) || 0) * 100) / 100));
  const cents = Math.round(n * 100), yuan = Math.floor(cents / 100);
  const digits = String(yuan).padStart(6, '0').split('');
  const cells = Array(8).fill('⊗');
  let started = false;
  for (let i = 0; i < 6; i++) {
    const digit = Number(digits[i]);
    if (!started && digit === 0) continue;
    started = true;
    cells[i] = DIG[digit];
  }
  if (yuan === 0) cells[5] = '零';
  cells[6] = DIG[Math.floor(cents / 10) % 10];
  cells[7] = DIG[cents % 10];
  return cells;
}

function normalizeExpenseSheet(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const today = dateParts();
  const rows = Array.from({ length: 8 }, (_, i) => ({
    purpose: text(d.rows?.[i]?.purpose, 200), amount: text(d.rows?.[i]?.amount, 30)
  }));
  const total = rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  return {
    dept: text(d.dept, 100), ...today, pages: text(d.pages, 20), rows,
    upper: expenseSlotsFromAmount(total),
    loan: text(d.loan, 30), refund: text(d.refund, 30),
    remark: text(d.remark, 1000), deptReview: text(d.deptReview, 1000), leaderReview: text(d.leaderReview, 1000),
    sig: {
      account: text(d.sig?.account, 50), review: text(d.sig?.review, 50), accountant: text(d.sig?.accountant, 50),
      cashier: text(d.sig?.cashier, 50), applicant: text(d.sig?.applicant, 50), receiver: text(d.sig?.receiver, 50)
    }
  };
}

function normalizePaymentSheet(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const amount = text(d.amount, 30);
  const amountNumber = Number(amount);
  const validAmount = amount !== '' && Number.isFinite(amountNumber) ? amountNumber.toFixed(2) : '';
  return {
    formType: 'payment', ...dateParts(),
    serialPrefix: text(d.serialPrefix, 30), serialNo: text(d.serialNo, 30),
    payeeName: text(d.payeeName ?? d.payee_name, 200),
    account: text(d.account ?? d.payee_account, 100),
    bank: text(d.bank ?? d.payee_bank, 200),
    amount: validAmount,
    upper: paymentSlotsFromAmount(validAmount),
    attachmentCount: text(d.attachmentCount, 20),
    reason: text(d.reason, 2000),
    review: text(d.review, 1000), finance: text(d.finance, 1000),
    sig: {
      chief: text(d.sig?.chief, 50), bookkeeper: text(d.sig?.bookkeeper, 50),
      reviewer: text(d.sig?.reviewer, 50), cashier: text(d.sig?.cashier, 50),
      maker: text(d.sig?.maker, 50), receiver: text(d.sig?.receiver, 50)
    }
  };
}

function paymentTitle(sheet) {
  const payee = text(sheet?.payeeName, 160);
  return (payee ? `${payee}付款申请` : '付款申请').slice(0, 200);
}

function applicationToPaymentSheet(app) {
  const sheet = normalizePaymentSheet({
    payeeName: app.payee_name, account: app.payee_account, bank: app.payee_bank,
    amount: app.amount, reason: app.reason
  });
  if (app.submitted_at) Object.assign(sheet, dateParts(app.submitted_at));
  return sheet;
}

// 将随单费用报销单规范化为“多张”数组。
// 兼容两种历史/新数据形态：数组（新申请，可多张）与单对象（旧申请，视为 1 张）。
// 仅用于保存与提交校验；详情展示仍用原始存储数据以保留原填报日期。
function normalizeExpenseSheets(raw) {
  if (raw == null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.filter(x => x && typeof x === 'object').map(normalizeExpenseSheet);
}

module.exports = {
  text, dateParts, paymentSlotsFromAmount, expenseSlotsFromAmount,
  normalizeExpenseSheet, normalizeExpenseSheets, normalizePaymentSheet, paymentTitle, applicationToPaymentSheet
};
