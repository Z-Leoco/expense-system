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

const RE = {
  // 发票号码：20 位（数电票）或 8 位（纸质/旧版）——长号分支必须在前，避免截断
  invoiceNo: /发票号码[:：\s]*(\d{20}|\d{8})|发票代码[:：\s]*(\d{10,12})/,
  invoiceNoFallback: /\b(\d{20})\b/,
  date: /开票日期[:：\s]*(\d{4})\s*[年\-\/\.]\s*(\d{1,2})\s*[月\-\/\.]\s*(\d{1,2})/,
  seller: /销\s*售\s*方[\s\S]{0,40}?名\s*称[:：\s]*([^\s　<>]{2,60})|销售方名称[:：\s]*([^\s　<>]{2,60})/,
  buyer: /购\s*买\s*方[\s\S]{0,40}?名\s*称[:：\s]*([^\s　<>]{2,60})|购买方名称[:：\s]*([^\s　<>]{2,60})/,
  total: /价税合计[（(]?大写[)）]?[\s\S]{0,30}?[小写（(]?[)）]?\s*[¥￥]?\s*([\d,]+\.?\d{0,2})|价税合计[\s\S]{0,20}?[¥￥]\s*([\d,]+\.?\d{0,2})|[（(]小写[)）]\s*[¥￥]?\s*([\d,]+\.?\d{0,2})/,
  // 部分税务 PDF 将“（小写）”、大写金额、¥ 和数值拆到不同文本对象，需允许跨行回填。
  totalDetached: /[（(]\s*小\s*写\s*[)）][\s\S]{0,220}?[¥￥]\s*([\d,]+(?:\.\d{1,2})?)/,
  totalNearLabel: /价\s*税\s*合\s*计[\s\S]{0,220}?[¥￥]\s*([\d,]+(?:\.\d{1,2})?)/,
  tax: /合\s*计[\s\S]{0,30}?[¥￥]?[\d,]+\.?\d{0,2}\s+[¥￥]?\s*([\d,]+\.?\d{0,2})/
};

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

function parseText(text) {
  const t = (text || '').replace(/\r/g, '').replace(/　/g, ' ');
  const result = { invoice_no: '', invoice_date: null, seller: '', buyer: '', amount: null, tax_amount: null };
  result.invoice_no = pick(RE.invoiceNo, t, [1, 2]) || pick(RE.invoiceNoFallback, t, [1]);
  const header = t.split(/项\s*目\s*名\s*称/)[0];
  const dm = t.match(RE.date);
  if (dm) result.invoice_date = formatDate(dm[1], dm[2], dm[3]);
  if (!result.invoice_date) {
    const dates = [...header.matchAll(/(\d{4})\s*[年\-\/\.](\d{1,2})\s*[月\-\/\.](\d{1,2})\s*日?/g)];
    for (const match of dates) {
      const value = formatDate(match[1], match[2], match[3]);
      if (value) { result.invoice_date = value; break; }
    }
  }

  result.seller = cleanPartyName(pick(RE.seller, t, [1, 2]));
  result.buyer = cleanPartyName(pick(RE.buyer, t, [1, 2]));
  const detachedLabels = /发\s*票\s*号\s*码\s*[:：]?\s*开\s*票\s*日\s*期\s*[:：]?/.test(header);
  if (detachedLabels && (!result.seller || !result.buyer)) {
    const pairs = detachedPartyPairs(header, result.invoice_no);
    if (pairs.length >= 2) {
      if (!result.buyer) result.buyer = pairs[0].name;
      if (!result.seller) result.seller = pairs[1].name;
    }
  }

  const total = pick(RE.total, t, [1, 2, 3])
    || pick(RE.totalDetached, t, [1]) || pick(RE.totalNearLabel, t, [1]);
  if (total) {
    const value = Number(total.replace(/,/g, ''));
    if (Number.isFinite(value)) result.amount = value;
  }
  const tax = pick(RE.tax, t, [1]);
  if (tax) {
    const value = Number(tax.replace(/,/g, ''));
    if (Number.isFinite(value)) result.tax_amount = value;
  }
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
      return {
        fields,
        status: hit >= 3 ? 'success' : hit > 0 ? 'partial' : 'manual',
        raw: text.slice(0, 5000)
      };
    }
    return { fields: parseText(''), status: 'failed', raw: `不支持的文件类型 ${ext}` };
  } catch (e) {
    console.error('ocr error:', e.message);
    return { fields: parseText(''), status: 'failed', raw: String(e.message).slice(0, 500) };
  }
}

module.exports = { recognizeInvoice, parseText };
