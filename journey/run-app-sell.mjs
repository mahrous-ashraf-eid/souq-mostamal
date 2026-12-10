// The sell screen at phone width: fill it, get a refusal from the server, then publish for real and
// confirm the listing exists on the server afterwards.
//
//   node journey/run-app-sell.mjs
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { startServer, startChrome, session, sleep } from './harness.mjs';

const ROOT = '/tmp/souq';
const APP = path.join(ROOT, 'mobile', 'rn');
const WEB_DIST = path.join(ROOT, 'web', 'dist');
const BACKUP = '/tmp/web-dist-backup-app-sell';
const PORT = 3773;
const DEBUG = 9457;
const B = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-sell-shots-'));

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

const chrome = await startChrome(DEBUG, fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-sell-chrome-')));
const s = await session({ debugPort: DEBUG, width: 390, height: 844 });
const results = [];
const typeInto = async (testId, value) => s.evaluate(`(()=>{
  const el=document.querySelector('[data-testid="${testId}"]');
  if(!el) return 'NOT FOUND ${testId}';
  const proto = el.tagName==='TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto,'value').set.call(el, ${JSON.stringify(String(value))});
  el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));
  return 'typed';
})()`);

try {
  const stamp = String(Date.now()).slice(-7);
  const started = await call('/api/auth/otp/start', 'POST', { phone: '0109' + stamp });
  const done = await call('/api/auth/otp/confirm', 'POST', { phone: '0109' + stamp, code: started.j.demo_code });
  await call('/api/me', 'PUT', { name: 'محمود' }, done.j.token);

  await s.send('Page.navigate', { url: `${B}/sell` });
  await sleep(800);
  await s.evaluate(`localStorage.setItem('souq_session_token', ${JSON.stringify(done.j.token)});`);
  await s.send('Page.navigate', { url: `${B}/sell` });

  for (let i = 0; i < 60; i++) {
    const there = await s.evaluate(`!!document.querySelector('[data-testid="sell-title"]')`);
    if (there) break;
    await sleep(250);
  }
  results.push({ step: 'form loaded', shot: await s.shot('/downloads/app-sell-390.png'), errors: s.events.errors.slice(0, 3) });

  // 1) a title the server will refuse, to show the named-field error the screen renders
  await typeInto('sell-title', 'اب');
  await typeInto('sell-price', '8500');
  await sleep(200);
  await s.evaluate(`(()=>{const b=document.querySelector('[data-testid="sell-submit"]'); if(b) b.click(); return !!b;})()`);
  let refused = null;
  for (let i = 0; i < 40; i++) {
    refused = await s.evaluate(`(()=>{const e=document.querySelector('[data-testid="sell-field-errors"]'); return e?e.textContent:null;})()`);
    if (refused) break;
    await sleep(250);
  }
  results.push({ step: 'server refusal shown', refused, shot: await s.shot('/downloads/app-sell-refused-390.png') });

  // 2) a real listing
  const title = 'تليفزيون سامسونج 43 بوصة';
  await typeInto('sell-title', title);
  await typeInto('sell-description', 'شغال تمام، مع الريموت.');
  await typeInto('sell-price', '6200');
  await sleep(300);
  await s.evaluate(`(()=>{const b=document.querySelector('[data-testid="sell-submit"]'); if(b) b.click(); return !!b;})()`);
  await sleep(2500);

  const listed = await call('/api/listings?q=' + encodeURIComponent('تليفزيون سامسونج'));
  const found = (listed.j?.listings || []).find((l) => l.title === title);
  results.push({ step: 'published', serverHasIt: !!found, listingId: found?.id, shot: await s.shot('/downloads/app-sell-done-390.png') });

  const overflow = await s.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1');
  results.push({ step: 'layout', horizontalOverflow: overflow, consoleErrors: s.events.errors.length, failedRequests: s.events.failed.slice(0, 5) });
} finally {
  await s.close().catch(() => {});
  try { chrome.kill('SIGKILL'); } catch { /* gone */ }
  try { server.kill('SIGKILL'); } catch { /* gone */ }
  restore();
}

console.log(JSON.stringify(results, null, 2));
// the one 400 below is the refusal this journey asks for on purpose; anything else is a failure
const unexpected = results.flatMap((r) => r.failedRequests || []).filter((f) => !/^400 \/api\/listings$/.test(f));
const bad = results.some((r) => r.horizontalOverflow || r.serverHasIt === false) || unexpected.length > 0;
process.exit(bad ? 1 : 0);
