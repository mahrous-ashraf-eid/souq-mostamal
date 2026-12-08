// Round 7: basic accessibility sweep (unnamed buttons/links/inputs, images without alt, tiny tap targets at 390px, lang/dir).
import puppeteer from 'puppeteer-core';
const B = process.env.BASE || 'http://localhost:3700';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const p = await b.newPage(); await p.setViewport({ width: 390, height: 844 });
const lst = await (await fetch(B + '/api/listings')).json();
const tok = (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '01110000001', pin: '1234' }) })).json()).token;
await p.goto(B + '/', { waitUntil: 'networkidle0' }); await p.evaluate(t => localStorage.setItem('souq_token', t), tok);
const out = {};
for (const h of ['#/', '#/browse', '#/listing/' + lst.listings[0].id, '#/login', '#/my', '#/post', '#/chat', '#/safety', '#/wanted']) {
  await p.goto('about:blank'); await p.goto(B + '/' + h, { waitUntil: 'networkidle0' });
  out[h] = await p.evaluate(() => {
    const name = e => (e.getAttribute('aria-label') || e.getAttribute('title') || e.textContent || '').trim() || e.querySelector('img[alt]:not([alt=""])');
    const r = { unnamedButtons: [], unnamedLinks: [], unlabeledInputs: [], noAlt: 0, tiny: [] };
    document.querySelectorAll('button').forEach(e => { if (!name(e)) r.unnamedButtons.push(e.className); });
    document.querySelectorAll('a[href]').forEach(e => { if (!name(e)) r.unnamedLinks.push(e.getAttribute('href')); });
    document.querySelectorAll('input:not([type=hidden]),select,textarea').forEach(e => { const id = e.id; if (!(e.getAttribute('aria-label') || e.getAttribute('placeholder') || (id && document.querySelector(`label[for="${id}"]`)) || e.closest('label') || e.closest('.field')?.querySelector('label'))) r.unlabeledInputs.push(e.name || e.type); });
    document.querySelectorAll('img').forEach(e => { if (!e.hasAttribute('alt')) r.noAlt++; });
    document.querySelectorAll('button,a[href],select').forEach(e => { const q = e.getBoundingClientRect(); if (q.width && q.height && (q.height < 32 || q.width < 32) && e.textContent.trim().length < 3) r.tiny.push((e.className || e.tagName) + ' ' + Math.round(q.width) + 'x' + Math.round(q.height)); });
    return r;
  });
}
let bad = 0; for (const [h, r] of Object.entries(out)) { const n = r.unnamedButtons.length + r.unnamedLinks.length + r.unlabeledInputs.length + r.noAlt + r.tiny.length; bad += n; if (n) console.log(h, JSON.stringify(r)); }
console.log(bad ? 'a11y issues: ' + bad : 'a11y: no issues'); await b.close(); process.exit(bad ? 1 : 0);
