// Round 7: basic accessibility sweep (unnamed buttons/links/inputs, images without alt, tiny tap targets at 390px, lang/dir).
import puppeteer from 'puppeteer-core';
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/a11y-sweep.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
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
// The gate reads a number, not a pile of lines. One assertion per page: a page is a pass when the
// sweep found nothing on it. (This line used to sit at line 26 and crashed the file: it named
// noAlt/bad before they existed.)
const perPage = Object.values(out).map((r) => r.unnamedButtons.length + r.unnamedLinks.length + r.unlabeledInputs.length + r.noAlt + r.tiny.length);
console.log(`SUMMARY passed=${perPage.filter((n) => n === 0).length} failed=${perPage.filter((n) => n > 0).length}`);
console.log(bad ? 'a11y issues: ' + bad : 'a11y: no issues'); await b.close(); process.exit(bad ? 1 : 0);
