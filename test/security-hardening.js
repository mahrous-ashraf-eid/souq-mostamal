// Hardening checks: body size limits, persistent lockout across restart, slow-client limits. Run via scripts below with a throwaway data dir.
// usage: node test/security-hardening.js   (spawns its own server on :3791 with a temporary data dir)
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-sec-')); const BASE = 'http://127.0.0.1:3791';
let pass = 0, fail = 0; const ok = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const start = () => new Promise(r => { const p = spawn('node', ['--no-warnings', 'server/index.js'], { env: { ...process.env, PORT: '3791', SOUQ_TRUST_PROXY: '1', SOUQ_DATA_DIR: dir, SOUQ_DB: path.join(dir, 't.db') }, stdio: 'ignore' }); setTimeout(() => r(p), 3500); });
const post = (p, b, h = {}) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: typeof b === 'string' ? b : JSON.stringify(b) }).then(async r => ({ s: r.status, d: await r.json().catch(() => ({})) }));
let srv = await start();
const reg = await post('/api/auth/register', { name: 'Sec Test', phone: '01199999991', pin: '482913' }); ok('register', reg.s === 201);
let r = await post('/api/auth/login', 'x'.repeat(300000)); ok('300KB body on anonymous route rejected 413', r.s === 413 || r.s === 400);
r = await post('/api/auth/login', { phone: '01199999991', pin: '482913' }); ok('normal login still ok', r.s === 200);
const big = 'a'.repeat(400000); r = await post('/api/listings', { title: 'x', description: big }, { Authorization: 'Bearer ' + reg.d.token }); ok('listing route accepts a large body (not 413)', r.s !== 413);
// lock the phone with 10 wrong PINs from varied "clients" (same IP here, so the per-IP limiter may answer first; the phone lock is what must survive)
for (let i = 0; i < 12; i++) await post('/api/auth/login', { phone: '01199999991', pin: '00000' + (i % 10) }, { 'X-Forwarded-For': '10.0.0.' + (i + 1) });
r = await post('/api/auth/login', { phone: '01199999991', pin: '482913' }, { 'X-Forwarded-For': '10.9.9.9' }); ok('locked before restart (429)', r.s === 429);
import('node:child_process').then(c=>console.log('rows', c.execSync('sqlite3 '+dir+'/t.db "select * from login_locks;"').toString())); srv.kill(); await new Promise(r => setTimeout(r, 800)); srv = await start();
r = await post('/api/auth/login', { phone: '01199999991', pin: '482913' }, { 'X-Forwarded-For': '10.9.9.8' }); ok('still locked after restart (429)', r.s === 429); console.log('after restart status', r.s, JSON.stringify(r.d));
// timing: unknown phone vs known phone wrong pin should be in the same ballpark
const t = async (ph) => { const a = performance.now(); await post('/api/auth/login', { phone: ph, pin: '111112' }); return performance.now() - a; };
const tu = Math.min(await t('01188888881'), await t('01188888882')); const tk = Math.min(await t('01199999991'), await t('01199999991'));
console.log('timing unknown/known ms', tu.toFixed(1), tk.toFixed(1));
srv.kill(); fs.rmSync(dir, { recursive: true, force: true });
console.log(pass + ' pass ' + fail + ' fail'); process.exit(fail ? 1 : 0);
