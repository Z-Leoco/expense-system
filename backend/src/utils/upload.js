/**
 * 上传文件名处理
 *
 * multer 1.x（busboy）按 latin1 解码 multipart 头里的 filename，
 * 浏览器实际发送的是 UTF-8 字节，于是中文文件名会变成乱码（如 "æµ‹è¯•.xlsx"）。
 * 这里把 latin1 字符串按字节还原成 UTF-8；若本身已是正确的 Unicode（含 >U+00FF 字符）则原样返回。
 */
function decodeOriginalName(name) {
  if (!name || typeof name !== 'string') return '';
  // 已经包含真正的多字节字符（如中文），说明解码正确
  if (/[^\u0000-\u00ff]/.test(name)) return name;
  // 纯 ASCII，无需处理
  if (!/[\u0080-\u00ff]/.test(name)) return name;
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  // 还原失败会带替换字符，此时保留原值
  return decoded.includes('\ufffd') ? name : decoded;
}

/**
 * 生成 Content-Disposition 头：同时给出 ASCII 兜底名与 UTF-8 名，
 * 保证中文文件在 Chrome/Edge/Safari/微信内置浏览器中都能正确命名。
 * mode: 'inline' | 'attachment'
 */
function contentDisposition(filename, mode = 'inline') {
  const name = (filename || 'file').replace(/[\r\n"]/g, '');
  const ext = (name.match(/\.[A-Za-z0-9]{1,8}$/) || [''])[0];
  const ascii = name.replace(/[^\x20-\x7e]/g, '_') || `file${ext}`;
  return `${mode}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

module.exports = { decodeOriginalName, contentDisposition };
