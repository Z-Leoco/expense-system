const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');
const pdfParse = require('pdf-parse');
const config = require('../config');

/**
 * 发票 OCR / 信息抽取
 * - PDF：本地文本抽取（电子发票多为文本型 PDF），正则解析关键字段
 * - OFD：OFD 本质是 ZIP + XML，解压后从 XML 文本中正则解析
 * - 图片：本地无法识别时，若配置了 OCR_PROVIDER=http，则调用外部 OCR 接口
 *   （可对接腾讯云/阿里云/自建 PaddleOCR HTTP 服务，约定返回 JSON 文本或字段）
 */

// DECIMAL(14,2) 上限；解析结果超出即视为误识别（例如把发票号码/税号当成金额），置空交给人工补录
const MAX_MONEY = 999999999999.99;
// 金额必须带 1~2 位小数且整数部分不超过 13 位：发票号码、税号是长整数，不会匹配
const MONEY = '([\\d,]{1,13}\\.\\d{1,2})';

const RE = {
  // 发票号码：20 位（数电票）或 8 位（纸质/旧版）——长号分支必须在前，避免截断
  invoiceNo: /发票号码[:：\s]*(\d{20}|\d{8})|发票代码[:：\s]*(\d{10,12})/,
  invoiceNoFallback: /\b(\d{20})\b/,
  date: /开票日期[:：\s]*(\d{4})\s*[年\-\/\.]\s*(\d{1,2})\s*[月\-\/\.]\s*(\d{1,2})/,
  seller: /销\s*售\s*方[\s\S]{0,40}?名\s*称[:：\s]*([^\s　<>]{2,60})|销售方名称[:：\s]*([^\s　<>]{2,60})/,
  buyer: /购\s*买\s*方[\s\S]{0,40}?名\s*称[:：\s]*([^\s　<>]{2,60})|购买方名称[:：\s]*([^\s　<>]{2,60})/,
  total: new RegExp('价税合计[（(]?大写[)）]?[\\s\\S]{0,30}?[小写（(]?[)）]?\\s*[¥￥]\\s*' + MONEY +
    '|价税合计[\\s\\S]{0,20}?[¥￥]\\s*' + MONEY +
    '|[（(]小写[)）][\\s\\S]{0,60}?[¥￥]\\s*' + MONEY),
  // 部分税务 PDF 将“（小写）”、大写金额、¥ 和数值拆到不同文本对象，需允许跨行回填。
  totalDetached: new RegExp('[（(]\\s*小\\s*写\\s*[)）][\\s\\S]{0,220}?[¥￥]\\s*' + MONEY),
  totalNearLabel: new RegExp('价\\s*税\\s*合\\s*计[\\s\\S]{0,220}?[¥￥]\\s*' + MONEY),
  // 通用版式：大写金额（如“肆仟圆整”）之后紧跟的小写值就是价税合计
  totalAfterUpper: new RegExp('[壹贰叁肆伍陆柒捌玖拾佰仟万亿零圆元角分整]{2,40}[\\s\\S]{0,30}?[¥￥]\\s*' + MONEY),
  // 合计行：两个带小数的货币值并列（¥3773.58¥226.42 或 ¥14709.44 ¥938.88），第二个是税额
  tax: new RegExp('合\\s*计[\\s\\S]{0,30}?[¥￥]\\s*[\\d,]{1,13}\\.\\d{1,2}\\s+[¥￥]?\\s*' + MONEY),
  moneyPair: new RegExp('[¥￥]\\s*' + MONEY + '\\s*[¥￥]?\\s*' + MONEY, 'g')
};

function toMoney(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(String(value).replace(/,/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > MAX_MONEY) return null;
  return Math.round(n * 100) / 100;
}

function pick(re, text, groups) {
  const m = text.match(re);
  if (!m) return '';
  for (const g of groups || [1]) {
    if (m[g]) return m[g].trim();
  }
  return '';
}

function cleanPartyName(value) {
  const name = String(value || '').trim();
  if (!name || /^\d+$/.test(name)) return '';
  if (/^[0-9A-Z]{15,20}$/i.test(name) && !/[\u4e00-\u9fff]/.test(name)) return '';
  if (/^(名称|发票号码|开票日期|购买方|销售方|统一社会信用代码.*)[:：]?$/.test(name)) return '';
  return name;
}

function formatDate(y, m, d) {
  const year = Number(y), month = Number(m), day = Number(d);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// 标签和值完全分离时，标准数电票头部的值仍按“购买方名称/税号、销售方名称/税号”排列。
// 只在明确的分离版式中使用，避免对普通文本猜测购销方。
function detachedPartyPairs(header, invoiceNo) {
  const lines = header.split('\n').map(line => line.trim()).filter(Boolean);
  const pairs = [];
  for (let i = 1; i < lines.length; i++) {
    const taxMatch = lines[i].match(/^([0-9A-Z]{15,20})$/i);
    if (!taxMatch || taxMatch[1] === invoiceNo) continue;
    const name = cleanPartyName(lines[i - 1]);
    if (!name || /^\d{4}\s*年/.test(name)) continue;
    pairs.push({ name, taxId: taxMatch[1] });
  }
  return pairs;
}

// 收集“价税合计”标签之后窗口内的所有货币值，同时兼容 ¥前置（¥26.46）与 ¥后置（54.20¥）两种写法。
// 标签与值分离的版式中，值区通常包含“合计行金额+税额”与“价税合计小写”，都带 ¥，故只取带 ¥ 的数值，
// 避免把明细行的单价/金额或发票号码等纯数字误当作货币。
function collectAmountsNearTotal(t) {
  const idx = t.search(/价\s*税\s*合\s*计/);
  if (idx < 0) return [];
  // 标准版式中“合计 金额 税额”常位于“价税合计”标签之前，分离版式则在之后，故向前后各取一段窗口
  const win = t.slice(Math.max(0, idx - 200), idx + 500);
  const values = [];
  for (const m of win.matchAll(/[¥￥]\s*([\d,]{1,13}\.\d{1,2})/g)) {
    const v = toMoney(m[1]); if (v !== null && v > 0) values.push(v);
  }
  for (const m of win.matchAll(/([\d,]{1,13}\.\d{1,2})\s*[¥￥]/g)) {
    const v = toMoney(m[1]); if (v !== null && v > 0) values.push(v);
  }
  return values;
}

// 自洽性校验与纠正：发票恒等式「价税合计 = 不含税金额 + 税额」，
// 且价税合计是合计区内的最大值（金额、税额均为正）。
// 标签/值分离、¥后置等版式下，正则容易误取合计行的“金额”（不含税）或“税额”，
// 这里在价税合计窗口内寻找满足 a+b=max 的组合，据此纠正金额与税额。
// 仅当找到明确自洽组合时才改写，否则保留原识别结果，避免误伤正常版式。
function reconcileTotal(t, result) {
  const values = collectAmountsNearTotal(t);
  if (values.length < 2) return false;
  const max = Math.max(...values);
  // 价税合计是合计区最大值。若当前识别值已大于窗口最大值，
  // 说明当前值来自更可靠的区域（如大写金额后的小写），保留不纠正，避免把正确值改小。
  if (result.amount !== null && result.amount > max + 0.011) return false;
  for (let i = 0; i < values.length; i++) {
    for (let j = 0; j < values.length; j++) {
      if (i === j) continue;
      const a = values[i], b = values[j];
      if (Math.abs(a + b - max) > 0.011) continue;
      // 金额通常大于税额（税率 6%/13% 等），取较大者为不含税金额、较小者为税额
      const net = Math.max(a, b), tax = Math.min(a, b);
      if (result.amount === null || Math.abs(result.amount - max) > 0.011) result.amount = max;
      if (result.tax_amount === null || Math.abs(result.tax_amount - tax) > 0.011) result.tax_amount = tax;
      return true;
    }
  }
  return false;
}

function parseText(text) {
  const t = (text || '').replace(/\r/g, '').replace(/　/g, ' ');
  const result = { invoice_no: '', invoice_date: null, seller: '', buyer: '', amount: null, tax_amount: null };
  result.invoice_no = pick(RE.invoiceNo, t, [1, 2]) || pick(RE.invoiceNoFallback, t, [1]);
  const header = t.split(/项\s*目\s*名\s*称/)[0];
  const dm = t.match(RE.date);
  if (dm) result.invoice_date = formatDate(dm[1], dm[2], dm[3]);
  if (!result.invoice_date) {
    // 标签与值分离的版式中，全文第一个日期就是开票日期（其余日期只会出现在备注/明细中）
    const dates = [...t.matchAll(/(\d{4})\s*[年\-\/\.](\d{1,2})\s*[月\-\/\.](\d{1,2})\s*日?/g)];
    for (const match of dates) {
      const value = formatDate(match[1], match[2], match[3]);
      if (value) { result.invoice_date = value; break; }
    }
  }

  result.seller = cleanPartyName(pick(RE.seller, t, [1, 2]));
  result.buyer = cleanPartyName(pick(RE.buyer, t, [1, 2]));
  const detachedLabels = /发\s*票\s*号\s*码\s*[:：]?\s*开\s*票\s*日\s*期\s*[:：]?/.test(header);
  if (detachedLabels && (!result.seller || !result.buyer)) {
    // 值区可能在“项目名称”标签之后（标签全集中在上半部、数值全集中在下半部），在全文找“名称行+税号行”对
    const pairs = detachedPartyPairs(t, result.invoice_no);
    if (pairs.length >= 2) {
      if (!result.buyer) result.buyer = pairs[0].name;
      if (!result.seller) result.seller = pairs[1].name;
    }
  }

  // 大写金额后的小写值是价税合计最明确的特征，优先于 detached 的远距离回填，
  // 否则会先撞到合计行的“金额”（如 ¥3773.58）而不是大写后的 ¥4000.00。
  const total = pick(RE.total, t, [1, 2, 3])
    || pick(RE.totalAfterUpper, t, [1])
    || pick(RE.totalDetached, t, [1]) || pick(RE.totalNearLabel, t, [1]);
  const totalValue = toMoney(total);
  if (totalValue !== null) result.amount = totalValue;

  // 税额：先按“合计”标签取；失败时在合计区域窗口内找两个货币值，
  // 校验 金额+税额≈价税合计 才采纳（兼容 ¥ 与数字被打散到不同文本对象的版式）
  let tax = toMoney(pick(RE.tax, t, [1]));
  if (tax === null && totalValue !== null) {
    const pairHit = [...t.matchAll(RE.moneyPair)]
      .map(m => [toMoney(m[1]), toMoney(m[2])])
      .find(([a, b]) => a !== null && b !== null && Math.abs(a + b - totalValue) <= 0.011);
    if (pairHit) tax = pairHit[1];
  }
  if (tax === null && totalValue !== null) {
    const idx = t.search(/价\s*税\s*合\s*计|合\s*计/);
    const win = idx >= 0 ? t.slice(Math.max(0, idx - 150), idx + 400) : t;
    const values = [...win.matchAll(/([\d,]{1,13}\.\d{1,2})/g)]
      .map(m => toMoney(m[1]))
      .filter(v => v !== null && v > 0 && v < totalValue);
    for (let i = 0; i < values.length && tax === null; i++) {
      for (let j = i + 1; j < values.length; j++) {
        if (Math.abs(values[i] + values[j] - totalValue) <= 0.011) { tax = values[j]; break; }
      }
    }
  }
  result.tax_amount = tax;
  // 自洽性校验与纠正：利用「价税合计 = 金额 + 税额」恒等式找回正确组合，
  // 修正标签/值分离、¥后置等版式下误取不含税金额或税额的问题；返回是否通过恒等式验证。
  result.amount_verified = reconcileTotal(t, result);
  return result;
}

async function extractText(filePath, ext) {
  const buf = fs.readFileSync(filePath);
  if (ext === '.pdf') {
    const data = await pdfParse(buf);
    return data.text || '';
  }
  if (ext === '.ofd') {
    const zip = await JSZip.loadAsync(buf);
    let text = '';
    for (const name of Object.keys(zip.files)) {
      if (/\.xml$/i.test(name)) {
        const xml = await zip.files[name].async('string');
        text += ' ' + xml.replace(/<[^>]+>/g, ' ');
      }
    }
    return text;
  }
  return '';
}

async function callExternalOcr(filePath, originalName) {
  // 通用 HTTP OCR 适配：multipart 上传 file 字段，期望返回 JSON，
  // 字段可为 {invoice_no, invoice_date, seller, buyer, amount, tax_amount} 或 {text}
  const buf = fs.readFileSync(filePath);
  const form = new FormData();
  form.append('file', new Blob([buf]), originalName || path.basename(filePath));
  const headers = {};
  if (config.ocr.apiKey) headers['Authorization'] = `Bearer ${config.ocr.apiKey}`;
  const resp = await fetch(config.ocr.apiUrl, { method: 'POST', headers, body: form });
  if (!resp.ok) throw new Error(`OCR API ${resp.status}`);
  const json = await resp.json();
  if (json.text && !json.invoice_no) return { ...parseText(json.text), raw: json.text.slice(0, 5000) };
  return {
    invoice_no: json.invoice_no || '',
    invoice_date: json.invoice_date || null,
    seller: json.seller || '',
    buyer: json.buyer || '',
    amount: json.amount != null ? parseFloat(json.amount) : null,
    tax_amount: json.tax_amount != null ? parseFloat(json.tax_amount) : null,
    raw: JSON.stringify(json).slice(0, 5000)
  };
}

/**
 * 返回 { fields, status, raw }
 */
async function recognizeInvoice(filePath, originalName) {
  const ext = path.extname(originalName || filePath).toLowerCase();
  const isImage = ['.jpg', '.jpeg', '.png', '.bmp', '.webp'].includes(ext);
  try {
    if (isImage) {
      if (config.ocr.provider === 'http' && config.ocr.apiUrl) {
        const r = await callExternalOcr(filePath, originalName);
        return { fields: r, status: r.invoice_no ? 'success' : 'partial', raw: r.raw || '' };
      }
      return { fields: parseText(''), status: 'manual', raw: '图片发票需配置 OCR_PROVIDER=http 以启用自动识别' };
    }
    if (ext === '.pdf' || ext === '.ofd') {
      const text = await extractText(filePath, ext);
      let fields = parseText(text);
      const missingKeyField = ['invoice_no', 'invoice_date', 'seller', 'amount'].some(key => !fields[key]);
      if (missingKeyField && config.ocr.provider === 'http' && config.ocr.apiUrl) {
        const r = await callExternalOcr(filePath, originalName);
        fields = { ...fields, ...Object.fromEntries(Object.entries(r).filter(([k, v]) => v)) };
      }
      const hit = ['invoice_no', 'invoice_date', 'seller', 'amount'].filter(k => fields[k]).length;
      // 最终出口统一清洗：任何来源（本地解析/外部 OCR）的金额异常都置空，绝不让 MySQL 超范围报错
      fields.amount = toMoney(fields.amount);
      fields.tax_amount = toMoney(fields.tax_amount);
      // 识别置信度：high = 关键字段齐全且金额通过「价税合计=金额+税额」恒等式验证；
      // medium = 关键字段基本齐全但未通过恒等式验证；low = 仅识别到少数字段；manual = 几乎未识别。
      const amountVerified = fields.amount_verified === true;
      delete fields.amount_verified;
      const confidence = hit >= 4 && amountVerified ? 'high' : hit >= 3 ? 'medium' : hit > 0 ? 'low' : 'manual';
      return {
        fields,
        status: hit >= 3 ? 'success' : hit > 0 ? 'partial' : 'manual',
        confidence,
        raw: text.slice(0, 5000)
      };
    }
    return { fields: parseText(''), status: 'failed', raw: `不支持的文件类型 ${ext}` };
  } catch (e) {
    console.error('ocr error:', e.message);
    return { fields: parseText(''), status: 'failed', raw: String(e.message).slice(0, 500) };
  }
}

module.exports = { recognizeInvoice, parseText, toMoney, MAX_MONEY };
