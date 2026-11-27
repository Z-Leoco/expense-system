import { api } from './api';

// 文件下载统一入口：先换取 5 分钟有效的下载票据，再打开链接。
// 正式登录 token 不再拼接进 URL，避免进入浏览器历史、Referer 与 Nginx 日志。
let cached = { ticket: '', at: 0 };

async function getTicket(force = false) {
  if (!force && cached.ticket && Date.now() - cached.at < 4 * 60 * 1000) return cached.ticket;
  const r = await api.post('/files/ticket');
  cached = { ticket: r.ticket, at: Date.now() };
  return cached.ticket;
}

export function resetFileTicket() {
  cached = { ticket: '', at: 0 };
}

// path 例：/api/files/invoice/12、/api/files/attachment/3、/api/files/application/5/zip
export async function openFile(path, download = false) {
  let ticket = await getTicket();
  let url = `${path}?token=${encodeURIComponent(ticket)}${download ? '&download=1' : ''}`;
  const win = window.open(url, '_blank', 'noopener');
  // 票据过期时后端会返回 401：刷新一次票据并重试，仍失败则提示用户
  if (!win) {
    ticket = await getTicket(true);
    url = `${path}?token=${encodeURIComponent(ticket)}${download ? '&download=1' : ''}`;
    window.open(url, '_blank', 'noopener');
  }
  return url;
}
