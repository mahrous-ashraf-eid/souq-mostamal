// The messages tab and one thread, seen at phone width against a real server.
// Two accounts are created over HTTP, a real conversation is opened and answered, then the app's web
// export is loaded with that session in localStorage (the same keys src/auth.tsx uses) so the screen
// shows real private data, not a fixture.
//
//   node journey/run-app-messages.mjs
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { startServer, startChrome, session, sleep } from './harness.mjs';

const ROOT = '/tmp/souq';
const APP = path.join(ROOT, 'mobile', 'rn');
const WEB_DIST = path.join(ROOT, 'web', 'dist');
const BACKUP = '/tmp/web-dist-backup-app-messages';
const PORT = 3772;
const DEBUG = 9456;
const B = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-msg-shots-'));

const restore = () => {
  if (fs.existsSync(BACKUP)) {
    fs.rmSync(WEB_DIST, { recursive: true, force: true });
    fs.renameSync(BACKUP, WEB_DIST);
    console.log('web/dist restored');
  }
};

if (!fs.existsSync(path.join(APP, 'node_modules', '.bin', 'expo'))) {
  console.log(`FAIL ${APP}/node_modules is missing (run: cd mobile/rn && npm ci)`);
  process.exit(1);
}

const exp = spawnSync('npx', ['expo', 'export', '--platform', 'web'], { cwd: APP, encoding: 'utf8' });
if (exp.status !== 0) {
  console.log('FAIL the export failed');
  console.log((exp.stdout || '') + (exp.stderr || ''));
  process.exit(1);
}
if (fs.existsSync(BACKUP)) fs.rmSync(BACKUP, { recursive: true, force: true });
fs.renameSync(WEB_DIST, BACKUP);
fs.cpSync(path.join(APP, 'dist'), WEB_DIST, { recursive: true });

spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: ROOT, env: { ...process.env, SOUQ_DATA_DIR: dataDir } });
const server = await startServer({ port: PORT, dataDir, env: { SOUQ_DEMO_CODES: '1', SOUQ_API_LIMIT: '100000', SOUQ_SIGNUP_LIMIT: '10000' } });

const call = async (p, method = 'GET', body, tok) => {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const r = await fetch(B + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* empty */ }
  return { s: r.status, j };
};
const signIn = async (phone, name) => {
  const started = await call('/api/auth/otp/start', 'POST', { phone });
  const done = await call('/api/auth/otp/confirm', 'POST', { phone, code: started.j.demo_code });
  if (!done.j.user.name) await call('/api/me', 'PUT', { name }, done.j.token);
  return done.j;
};

const chrome = await startChrome(DEBUG, fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-msg-chrome-')));
const s = await session({ debugPort: DEBUG, width: 390, height: 844 });
const results = [];
try {
  const stamp = String(Date.now()).slice(-7);
  const seller = await signIn('0109' + stamp, 'أحمد البائع');
  const buyer = await signIn('0110' + stamp, 'سارة');
  const meta = (await call('/api/meta')).j;
  const listing = await call('/api/listings', 'POST', {
    title: 'موبايل سامسونج A54 حالة ممتازة', description: 'معاه الكارتونة والشاحن.',
    price: 8500, category_id: meta.categories[0].id, condition: 'كالجديد', governorate: meta.governorates[0], listing_type: 'sale',
  }, seller.token);
  const listingId = listing.j?.id || listing.j?.listing_id;
  const chat = await call(`/api/listings/${listingId}/chat`, 'POST', {}, buyer.token);
  const convId = chat.j?.conversation_id;
  await call(`/api/conversations/${convId}/messages`, 'POST', { body: 'الموبايل لسه موجود؟' }, buyer.token);
  await call(`/api/conversations/${convId}/messages`, 'POST', { body: 'أيوه موجود، تعالي تشوفيه' }, seller.token);
  await call(`/api/conversations/${convId}/messages`, 'POST', { body: 'تمام، ممكن النهاردة الساعة ٧؟' }, buyer.token);
  if (!listingId || !convId) {
    console.log('FAIL the setup did not create a listing and a conversation:', JSON.stringify(listing.j), JSON.stringify(chat.j));
    throw new Error('setup failed');
  }
  results.push({ setup: { listingId, convId } });

  // put the buyer's session where src/auth.tsx reads it, then load the tab
  await s.send('Page.navigate', { url: `${B}/messages` });
  await sleep(800);
  await s.evaluate(`localStorage.setItem('souq_session_token', ${JSON.stringify(buyer.token)}); localStorage.setItem('souq_session_phone', ${JSON.stringify(buyer.phone || '')});`);
  await s.send('Page.navigate', { url: `${B}/messages` });

  let rows = 0;
  for (let i = 0; i < 60; i++) {
    rows = await s.evaluate(`document.querySelectorAll('[data-testid="messages-list"] [role="button"]').length`);
    if (rows > 0) break;
    await sleep(250);
  }
  const listText = await s.evaluate(`(()=>{const e=document.querySelector('[data-testid="messages-list"]'); return e?e.innerText.slice(0,160):null;})()`);
  results.push({ step: 'messages list', rows, listText, shot: await s.shot('/downloads/app-messages-390.png'), errors: s.events.errors.slice(0, 3), failed: s.events.failed.slice(0, 3) });

  // open the thread
  await s.evaluate(`(()=>{const el=document.querySelector('[data-testid="messages-list"] [role="button"]'); if(el) el.click(); return !!el;})()`);
  let bubbles = 0;
  for (let i = 0; i < 40; i++) {
    bubbles = await s.evaluate(`document.querySelectorAll('[data-testid="chat-messages"] [dir], [data-testid="chat-messages"] > div > div').length`);
    const has = await s.evaluate(`(()=>{const e=document.querySelector('[data-testid="chat-messages"]'); return e? e.innerText.includes('تعالي تشوفيه') : false;})()`);
    if (has) { bubbles = 3; break; }
    await sleep(250);
  }
  const chatText = await s.evaluate(`(()=>{const e=document.querySelector('[data-testid="chat-messages"]'); return e?e.innerText.slice(0,160):null;})()`);
  results.push({ step: 'thread', bubbles, chatText, shot: await s.shot('/downloads/app-chat-390.png') });

  // type and send from the app, then confirm the server got it
  await s.evaluate(`(()=>{const el=document.querySelector('[data-testid="chat-input"]'); if(!el) return 'NO INPUT';
    const set=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    set.call(el,'ماشي، هجيلك ٧ بالظبط'); el.dispatchEvent(new Event('input',{bubbles:true})); return 'typed';})()`);
  await sleep(300);
  await s.evaluate(`(()=>{const btn=[...document.querySelectorAll('[role="button"]')].find(e=>(e.getAttribute('aria-label')||'')==='ابعت'); if(!btn) return 'NO SEND'; btn.click(); return 'sent';})()`);
  await sleep(1800);
  const after = await call(`/api/conversations/${convId}/messages`, 'GET', null, seller.token);
  const got = (after.j?.messages || []).some((m) => String(m.body).includes('هجيلك ٧ بالظبط'));
  results.push({ step: 'send from the app', serverHasTheMessage: got, shot: await s.shot('/downloads/app-chat-sent-390.png') });

  const overflow = await s.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1');
  results.push({ step: 'layout', horizontalOverflow: overflow, consoleErrors: s.events.errors.length, failedRequests: s.events.failed.slice(0, 5) });
} finally {
  await s.close().catch(() => {});
  try { chrome.kill('SIGKILL'); } catch { /* gone */ }
  try { server.kill('SIGKILL'); } catch { /* gone */ }
  restore();
}

console.log(JSON.stringify(results, null, 2));
const bad = results.some((r) => r.horizontalOverflow || r.failedRequests?.length || r.serverHasTheMessage === false);
process.exit(bad ? 1 : 0);
