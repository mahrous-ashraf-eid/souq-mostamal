// UI flow: sign up with a 6-digit PIN -> recovery code screen -> forgot PIN by phone code -> forgot PIN by recovery code -> change PIN in My page.
import puppeteer from 'puppeteer-core';
const B = process.env.BASE || 'http://localhost:3700', OUT = process.env.OUT || '/tmp/qa/souq';
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const p = await browser.newPage(); const errs = []; p.on('pageerror', e => errs.push(String(e)));
await p.setViewport({ width: 390, height: 844 });
const typeIn = async (sel, v) => { await p.click(sel, { clickCount: 3 }); await p.type(sel, v); };
const clickText = async (txt) => { const h = await p.evaluateHandle(t => [...document.querySelectorAll('button')].find(b => b.textContent.includes(t) && !b.disabled), txt); const el = h.asElement(); if (!el) throw new Error('no button: ' + txt); await el.evaluate(b => { b.scrollIntoView({ block: 'center' }); b.click(); }); };
const phone = '0155' + String(Date.now()).slice(-7);
await p.goto(B + '/#/login', { waitUntil: 'networkidle0' });
await clickText('حساب جديد');
const inputs = await p.$$('.form-card input'); await inputs[0].type('تجربة استرجاع'); await inputs[1].type(phone); await inputs[2].type('482916');
await clickText('اعمل الحساب'); await p.waitForSelector('.recovery-code'); const rc = await p.$eval('.recovery-code', e => e.textContent);
if (!/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(rc)) errs.push('bad recovery code shown: ' + rc);
await p.screenshot({ path: OUT + '/flow-recovery-code-390.png' });
await clickText('حفظته'); await new Promise(r => setTimeout(r, 600));
// log out via API-less: clear token, go to login, forgot by phone
await p.evaluate(() => localStorage.clear()); await p.goto('about:blank'); await p.goto(B + '/#/login', { waitUntil: 'networkidle0' });
await clickText('دخول'); await clickText('نسيت'); 
let fi = await p.$$('.form-card input'); await fi[0].type(phone); await clickText('ابعتلي كود'); await p.waitForSelector('.hint b');
const code = await p.$eval('.hint b', e => e.textContent); fi = await p.$$('.form-card input');
await fi[1].type(code); await fi[2].type('735192'); await p.screenshot({ path: OUT + '/flow-forgot-390.png' }); await clickText('غيّر الرقم السري'); await new Promise(r => setTimeout(r, 700));
// login with new pin
fi = await p.$$('.form-card input'); await fi[0].click({ clickCount: 3 }); await fi[0].type(phone); await fi[1].type('735192'); await p.evaluate(() => document.querySelector('.form-card .btn-primary').click()); await new Promise(r => setTimeout(r, 900));
const loggedIn = await p.evaluate(() => !!localStorage.getItem('souq_token')); if (!loggedIn) errs.push('login with the new pin failed');
// recovery-code route
await p.evaluate(() => localStorage.clear()); await p.goto('about:blank'); await p.goto(B + '/#/login', { waitUntil: 'networkidle0' });
await clickText('دخول'); await clickText('نسيت'); await clickText('كود الاسترجاع');
fi = await p.$$('.form-card input'); await fi[0].type(phone); await fi[1].type(rc); await fi[2].type('846213'); await clickText('غيّر الرقم السري'); await p.waitForSelector('.recovery-code', { timeout: 4000 }).catch(() => errs.push('no new recovery code after using the old one'));
console.log(errs.length ? errs.join('\n') : 'ui recovery flow ok'); await browser.close();
