// v1.0.9: التشغيل الحقيقي على قاعدة فيها بيانات عرض لازم يرفض يقوم؛ وعلى قاعدة نضيفة يقوم عادي وبيقول demo_data.present=false.
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sq-demo-'));
let pass = 0, fail = 0;
const ok = (n, c, extra) => { c ? pass++ : (fail++, console.log('FAIL', n, extra || '')); };
const run = (env, ms, port) => new Promise((res) => {
  let out = '';
  const p = spawn('node', ['--no-warnings', 'server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT: String(port), SOUQ_DB: path.join(dir, 's.db'), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => out += d); p.stderr.on('data', (d) => out += d);
  p.on('exit', (c) => res({ code: c, out }));
  setTimeout(() => p.kill(), ms);
});
(async () => {
  // 1) demo run seeds demo accounts into this DB
  await run({ SOUQ_DEMO: '1' }, 6000, 4987);
  const { DatabaseSync } = require('node:sqlite');
  const d = new DatabaseSync(path.join(dir, 's.db'), { readOnly: true });
  ok('demo accounts seeded for the test', d.prepare("SELECT COUNT(*) c FROM users WHERE phone LIKE '011100000%'").get().c > 0);
  d.close();
  // 2) real run on that DB must refuse
  let r = await run({ NODE_ENV: 'production' }, 5000, 4988);
  ok('real run refuses a demo database', r.code === 1 && /بيانات عرض/.test(r.out), JSON.stringify(r.out.slice(0, 200)));
  // 3) real run on a clean DB starts and reports no demo data
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sq-real-'));
  const run2 = (env, ms, port) => new Promise((res) => {
    let out = '';
    const p = spawn('node', ['--no-warnings', 'server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT: String(port), SOUQ_DB: path.join(dir2, 'r.db'), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', (d) => out += d); p.stderr.on('data', (d) => out += d);
    p.on('exit', (c) => res({ code: c, out }));
    setTimeout(() => p.kill(), ms);
  });
  const p2 = spawn('node', ['--no-warnings', 'server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, NODE_ENV: 'production', SOUQ_ADMIN_PHONE: '01012345678', SOUQ_ADMIN_PIN: '482913', PORT: '4989', SOUQ_DB: path.join(dir2, 'r.db') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out2 = ''; p2.stdout.on('data', d => out2 += d); p2.stderr.on('data', d => out2 += d);
  await new Promise(r => setTimeout(r, 4000));
  let meta = null;
  try { const res = await fetch('http://127.0.0.1:4989/api/meta'); meta = await res.json(); } catch (e) { /* server not up */ }
  ok('clean real DB starts', /running on/.test(out2), out2.slice(0, 200));
  ok('meta says no demo data in real mode', meta && meta.real_mode === true && meta.demo_data && meta.demo_data.present === false, JSON.stringify(meta && { real_mode: meta.real_mode, demo_data: meta.demo_data }));
  p2.kill();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dir2, { recursive: true, force: true });
  console.log(pass + ' pass ' + fail + ' fail');
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
  process.exit(fail ? 1 : 0);
})();
