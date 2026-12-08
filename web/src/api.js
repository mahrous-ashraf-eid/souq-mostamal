import { getLang } from './i18n.jsx';

const TOKEN_KEY = 'souq_token';

export function getToken() { return localStorage.getItem(TOKEN_KEY); }
export function setToken(t) { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); }

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try { res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }); }
  catch { const e = new Error('offline'); e.offline = true; throw e; }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function formatPrice(p) {
  const en = getLang() === 'en';
  if (!p || Number(p) === 0) return en ? 'Price on agreement' : 'السعر عند الاتفاق';
  return en ? `EGP ${Number(p).toLocaleString('en-US')}` : `${Number(p).toLocaleString('ar-EG')} ج.م`;
}

export function timeAgo(iso) {
  if (!iso) return '';
  const en = getLang() === 'en';
  const t = new Date(iso.replace(' ', 'T') + (iso.includes('Z') ? '' : 'Z'));
  const s = (Date.now() - t.getTime()) / 1000;
  if (s < 60) return en ? 'now' : 'دلوقتي';
  if (s < 3600) { const n = Math.floor(s / 60); return en ? `${n} min ago` : `من ${n} دقيقة`; }
  if (s < 86400) { const n = Math.floor(s / 3600); return en ? `${n} h ago` : `من ${n} ساعة`; }
  if (s < 86400 * 30) { const n = Math.floor(s / 86400); return en ? `${n} d ago` : `من ${n} يوم`; }
  return t.toLocaleDateString(en ? 'en-US' : 'ar-EG');
}

// online = active in the last 10 minutes
export function isOnline(iso) {
  if (!iso) return false;
  const t = new Date(iso.replace(' ', 'T') + (iso.includes('Z') ? '' : 'Z'));
  return Date.now() - t.getTime() < 10 * 60 * 1000;
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// Downscale an uploaded image so demos stay small (max 1200px, jpeg 0.8)
export async function processImage(file) {
  const dataUrl = await fileToDataUrl(file);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const max = 1200;
      let { width, height } = img;
      if (Math.max(width, height) > max) {
        const k = max / Math.max(width, height);
        width = Math.round(width * k); height = Math.round(height * k);
      }
      const c = document.createElement('canvas');
      c.width = width; c.height = height;
      c.getContext('2d').drawImage(img, 0, 0, width, height);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}
