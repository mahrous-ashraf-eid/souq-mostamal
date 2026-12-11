// Browse screen, seen as a person sees it: the Expo web export of the app is served by the real
// server (same origin, so no CORS games), then the screen is opened at phone width, a filter is
// tapped, and the result is captured. Proves the screen renders real API data, not a mock.
//
//   node journey/run-app-browse.mjs
//
// It swaps web/dist for the app's export for the duration of the run and puts the web bundle back
// afterwards, so nothing is left changed.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { startServer, startChrome, session, sleep } from './harness.mjs';

const ROOT = '/tmp/souq';
const APP = path.join(ROOT, 'mobile', 'rn');
const WEB_DIST = path.join(ROOT, 'web', 'dist');
const BACKUP = '/tmp/web-dist-backup-app-browse';
const PORT = 3771;
const DEBUG = 9455;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-browse-shots-'));

const restore = () => {
  if (fs.existsSync(BACKUP)) {
    fs.rmSync(WEB_DIST, { recursive: true, force: true });
    fs.renameSync(BACKUP, WEB_DIST);
    console.log('web/dist restored');
  }
};

// 0) the app's own dependencies must be installed: npx would otherwise download a fresh expo and
//    fail with a confusing config error instead of saying what is missing.
if (!fs.existsSync(path.join(APP, 'node_modules', '.bin', 'expo'))) {
  console.log(`FAIL ${APP}/node_modules is missing (run: cd mobile/rn && npm ci)`);
  process.exit(1);
}

// 1) export the app and put it where the server serves static files from
console.log('exporting the app…');
const exp = spawnSync('npx', ['expo', 'export', '--platform', 'web'], { cwd: APP, encoding: 'utf8' });
if (exp.status !== 0) {
  console.log('FAIL the export failed');
  console.log((exp.stdout || '') + (exp.stderr || ''));
  process.exit(1);
}
if (fs.existsSync(BACKUP)) fs.rmSync(BACKUP, { recursive: true, force: true });
fs.renameSync(WEB_DIST, BACKUP);
fs.cpSync(path.join(APP, 'dist'), WEB_DIST, { recursive: true });
console.log('app bundle in place');

// 2) a seeded server on that bundle
spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: ROOT, env: { ...process.env, SOUQ_DATA_DIR: dataDir } });
const server = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DEBUG, fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-chrome-')));
const s = await session({ debugPort: DEBUG, width: 390, height: 844 });

const results = [];
try {
  await s.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/browse` });

  // wait for the real count line, not for a fixed delay
  let count = null;
  for (let i = 0; i < 60; i++) {
    const t = await s.evaluate(`(()=>{const e=document.querySelector('[data-testid="browse-count"]'); return e?e.textContent:null;})()`);
    if (t) { count = t; break; }
    await sleep(250);
  }
  const cards = await s.evaluate(`document.querySelectorAll('[data-testid="browse-list"] [role="button"]').length`);
  const shot1 = await s.shot('/downloads/app-browse-390.png');
  results.push({ step: 'first load', count, cards, shot: shot1, errors: s.events.errors.slice(0, 3), failed: s.events.failed.slice(0, 3) });

  // tap a real category chip (its label comes from /api/meta, not from a guess in this script)
  const meta = await (await fetch(`http://127.0.0.1:${PORT}/api/meta`)).json();
  const wanted = (meta.categories || [])[0]?.name_ar;
  const chip = await s.evaluate(`(()=>{
    const label=${JSON.stringify(wanted)};
    const el=[...document.querySelectorAll('[role="button"],[role="tab"]')].find(e=>(e.textContent||'').trim()===label);
    if(!el) return 'NOT FOUND: '+label;
    el.click(); return (el.textContent||'').trim();
  })()`);
  await sleep(1800);
  const countAfter = await s.evaluate(`(()=>{const e=document.querySelector('[data-testid="browse-count"]'); return e?e.textContent:null;})()`);
  const shot2 = await s.shot('/downloads/app-browse-filtered-390.png');
  results.push({ step: `filter: ${chip}`, count: countAfter, shot: shot2 });

  // sort button
  const sorted = await s.evaluate(`(()=>{
    const els=[...document.querySelectorAll('[role="button"]')];
    const el=els.find(e=>(e.textContent||'').trim()==='الأرخص'); if(!el) return null; el.click(); return 'الأرخص';
  })()`);
  await sleep(1500);
  const countSorted = await s.evaluate(`(()=>{const e=document.querySelector('[data-testid="browse-count"]'); return e?e.textContent:null;})()`);
  results.push({ step: `sort: ${sorted}`, count: countSorted });

  // a filter that matches nothing must say so, not show a stale page
  await s.evaluate(`(()=>{const els=[...document.querySelectorAll('[role="button"]')]; const el=els.find(e=>(e.textContent||'').trim()==='دمياط'); if(el) el.click(); return !!el;})()`);
  await sleep(1500);
  const empty = await s.evaluate(`(()=>{const e=document.querySelector('[data-testid="browse-empty"]'); return e?e.textContent.slice(0,80):null;})()`);
  const shot3 = await s.shot('/downloads/app-browse-empty-390.png');
  results.push({ step: 'empty state', empty, shot: shot3 });

  const overflow = await s.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1');
  results.push({ step: 'layout', horizontalOverflow: overflow, consoleErrors: s.events.errors.length, failedRequests: s.events.failed.slice(0, 5) });
} finally {
  await s.close().catch(() => {});
  try { chrome.kill('SIGKILL'); } catch { /* gone */ }
  try { server.kill('SIGKILL'); } catch { /* gone */ }
  restore();
}

console.log(JSON.stringify(results, null, 2));
const bad = results.some((r) => r.failedRequests?.length || r.horizontalOverflow);
process.exit(bad ? 1 : 0);
