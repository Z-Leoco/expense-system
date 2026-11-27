import { store } from './store';

async function request(path, { method = 'GET', body, isForm = false } = {}) {
  const headers = {};
  if (store.token) headers['Authorization'] = `Bearer ${store.token}`;
  if (body && !isForm) headers['Content-Type'] = 'application/json';
  const resp = await fetch('/api' + path, {
    method,
    headers,
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined
  });
  let data = null;
  try { data = await resp.json(); } catch { /* 非 JSON */ }
  if (resp.status === 401) {
    store.logout();
    if (location.hash !== '#/login') location.hash = '#/login';
    throw new Error(data?.error || '登录已过期');
  }
  if (!resp.ok) throw new Error(data?.error || `请求失败（${resp.status}）`);
  return data;
}

export const api = {
  get: (p) => request(p),
  post: (p, body) => request(p, { method: 'POST', body }),
  put: (p, body) => request(p, { method: 'PUT', body }),
  del: (p) => request(p, { method: 'DELETE' }),
  upload: (p, formData) => request(p, { method: 'POST', body: formData, isForm: true })
};
