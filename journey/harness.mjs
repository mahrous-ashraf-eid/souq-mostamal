// A browser that reports what a real person would hit: console errors, failed requests, a blank or
// still-loading page, and a picture of every screen.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startServer({ port, dataDir, env = {} }) {
  const child = spawn('node', ['server/index.js'], {
    cwd: '/tmp/souq',
    env: { ...process.env, SOUQ_DATA_DIR: dataDir, SOUQ_DEMO_CODES: '1', PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => { const s = String(d); if (!/security\]|demo\/default/.test(s)) process.stdout.write('SRV ' + s); });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/meta`); if (r.ok) return child; } catch { }
    await sleep(250);
  }
  throw new Error('server did not start');
}

export async function startChrome(debugPort, profile) {
  const child = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--hide-scrollbars', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${debugPort}/json/version`); if (r.ok) return child; } catch { }
    await sleep(250);
  }
  throw new Error('chrome did not start');
}

export async function session({ debugPort, width, height, scale = 2, mobile = true }) {
  const tab = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  const events = { console: [], failed: [], errors: [] };
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(m.error.message)) : resolve(m.result); return; }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') events.console.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
    if (m.method === 'Runtime.exceptionThrown') events.errors.push(String(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text).slice(0, 400));
    if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) events.failed.push(`${m.params.response.status} ${m.params.response.url.replace(/^http:\/\/[^/]+/, '')}`);
  });
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const mid = ++id; pending.set(mid, { resolve, reject }); ws.send(JSON.stringify({ id: mid, method, params })); });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile, screenWidth: width, screenHeight: height });
  await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 5 });

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) return { error: r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || '') };
    return r.result.value;
  };
  const nav = async (hash, settle = 1800) => { await evaluate(`location.hash=${JSON.stringify(hash)}`); await sleep(settle); };
  const shot = async (path) => { const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path, Buffer.from(s.data, 'base64')); return path; };
  const state = async () => evaluate(`(()=>{
    const main=document.querySelector('main');
    const spinners=document.querySelectorAll('.skel,.spinner,.loading').length;
    const txt=(main?main.innerText:document.body.innerText)||'';
    const overflowX=document.documentElement.scrollWidth>window.innerWidth+1;
    const clipped=[...document.querySelectorAll('main *')].filter(e=>e.scrollWidth>e.clientWidth+2&&getComputedStyle(e).overflow!=='auto'&&getComputedStyle(e).overflowX!=='auto'&&e.clientWidth>0).slice(0,4).map(e=>e.className||e.tagName);
    const tinyButtons=[...document.querySelectorAll('main button, main a.btn')].filter(b=>{const r=b.getBoundingClientRect(); return r.width>0&&(r.height<36||r.width<36);}).slice(0,4).map(b=>(b.textContent||'').trim().slice(0,20));
    return JSON.stringify({url:location.hash, len:txt.length, head:txt.slice(0,90).replace(/\\n/g,' | '), spinners, overflowX, clipped, tinyButtons});
  })()`);
  const clickText = async (re, { exact = false } = {}) => evaluate(`(()=>{
    const src=${JSON.stringify(re.source)}; const re=new RegExp(src);
    const els=[...document.querySelectorAll('button,a,label,[role=button]')];
    const el=els.find(e=>re.test((e.textContent||'').trim()));
    if(!el) return 'NOT FOUND: '+src;
    el.scrollIntoView({block:'center'}); el.click(); return 'clicked: '+(el.textContent||'').trim().slice(0,40);
  })()`);
  const typeInto = async (selector, value) => evaluate(`(()=>{
    const el=document.querySelector(${JSON.stringify(selector)});
    if(!el) return 'NOT FOUND '+${JSON.stringify(selector)};
    const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
    const setTA=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    (el.tagName==='TEXTAREA'?setTA:set).call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));
    return 'typed';
  })()`);
  const close = async () => { await send('Page.close').catch(() => {}); ws.close(); };
  return { send, evaluate, nav, shot, state, clickText, typeInto, close, events };
}
