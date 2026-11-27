/** 金额转人民币大写（费用报销单"金额大写"栏） */
const DIGITS = '零壹贰叁肆伍陆柒捌玖';
const UNITS = ['', '拾', '佰', '仟'];

function intToChinese(num) {
  const str = String(num);
  const groups = [];
  for (let i = str.length; i > 0; i -= 4) groups.unshift(str.slice(Math.max(0, i - 4), i));
  const groupUnits = ['', '万', '亿', '万亿'];
  let result = '';
  let needZero = false;
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    const unit = groupUnits[groups.length - 1 - gi];
    let gs = '';
    let zero = false;
    for (let i = 0; i < g.length; i++) {
      const d = Number(g[i]);
      const pos = g.length - i - 1;
      if (d === 0) {
        zero = true;
      } else {
        if (zero && gs) gs += '零';
        zero = false;
        gs += DIGITS[d] + UNITS[pos];
      }
    }
    if (gs) {
      if (needZero && result) result += '零';
      result += gs + unit;
      needZero = false;
    } else if (result) {
      needZero = true;
    }
  }
  return result || '零';
}

function toChineseAmount(value) {
  const n = Math.round(Math.abs(Number(value) || 0) * 100) / 100;
  if (n === 0) return '零元整';
  const intPart = Math.floor(n);
  const dec = Math.round((n - intPart) * 100);
  const jiao = Math.floor(dec / 10);
  const fen = dec % 10;
  let s = intPart > 0 ? `${intToChinese(intPart)}元` : '零元';
  if (jiao === 0 && fen === 0) {
    s += '整';
  } else {
    if (jiao > 0) s += `${DIGITS[jiao]}角`;
    else if (intPart > 0) s += '零';
    if (fen > 0) s += `${DIGITS[fen]}分`;
  }
  return s;
}

module.exports = { toChineseAmount };
