import { getLang } from './i18n.jsx';
import { price, ago } from './format.js';
import { noResponseError } from './net-error.js';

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

export function formatPrice(p) { return price(p, getLang()); }

export function timeAgo(iso) { return ago(iso, getLang()); }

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

// P0-2: same downscale, but returns the compressed bytes as a Blob instead of a data URL.
// The listing keeps only the /uploads path; before this the whole form (up to 8 base64 images,
// ~1.5-3 MB) went up in one JSON body and the same bytes again into localStorage.
export async function processImageBlob(file) {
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
      c.toBlob((b) => resolve(b || file), 'image/jpeg', 0.82);
    };
    img.onerror = () => resolve(file);
    img.src = dataUrl;
  });
}

// Upload one image to POST /api/uploads and report real byte progress.
// fetch() cannot report upload progress, so this is XHR with upload.onprogress.
// Resolves the server's file record {url, width, height, bytes}.
export function uploadImage(blob, { kind = 'listing', onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', blob, 'photo.jpg');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/uploads?kind=' + encodeURIComponent(kind));
    const token = getToken();
    if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
    };
    // The server answers 503 and then destroys the socket, so the client may see a network error instead
    // of the response. Which of the two that is depends on whether the network is actually gone, so the
    // decision lives in net-error.js and reads navigator.onLine — a destroyed socket proves nothing.
    // ONE handler, assigned once: a second xhr.onerror later in this function silently replaces this one,
    // which is exactly how this mapping was dead for a while.
    xhr.onerror = () => reject(noResponseError(typeof navigator !== 'undefined' ? navigator.onLine : true));
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch {}
      const f = data && data.files && data.files[0];
      if (xhr.status >= 200 && xhr.status < 300 && f && f.url) return resolve(f);
      // A proxy in front of the app answers an oversized body with its own HTML page, so a 413 with no
      // JSON still has to arrive as the size error the form knows how to render.
      if (xhr.status === 413 && !data) data = { error: 'file too large', max_bytes: 10 * 1024 * 1024 };
      const err = new Error((data && data.error) || ('HTTP ' + xhr.status));
      err.status = xhr.status;
      err.data = data;
      reject(err);
    };
    xhr.send(form);
  });
}
