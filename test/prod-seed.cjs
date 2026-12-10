// Production start on an empty throwaway DB: refuses without admin env; with it creates 1 admin (hashed PIN), categories, no demo users/listings. Port 4982.
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sq-prod-')); let pass = 0, fail = 0; const ok = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const run = (env, ms) => new Promise((res) => { let out = ''; const p = spawn('node', ['--no-warnings', 'server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, NODE_ENV: 'production', PORT: '4982', SOUQ_DB: path.join(dir, 's.db'), ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); p.stdout.on('data', (d) => out += d); p.stderr.on('data', (d) => out += d); p.on('exit', (c) => res({ code: c, out })); setTimeout(() => { p.kill(); }, ms); });
(async () => {
  let r = await run({}, 5000); ok('refuses without admin env', r.code === 1 && /SOUQ_ADMIN_PHONE/.test(r.out));
  r = await run({ SOUQ_ADMIN_PHONE: '01012345678', SOUQ_ADMIN_PIN: '123456' }, 5000); ok('refuses weak PIN', r.code === 1);
  r = await run({ SOUQ_ADMIN_PHONE: '01012345678', SOUQ_ADMIN_PIN: '482913' }, 4000); ok('starts with admin env', /running on/.test(r.out));
  const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(path.join(dir, 's.db'), { readOnly: true });
  ok('1 user, admin', d.prepare('SELECT count(*) c FROM users WHERE is_admin=1').get().c === 1 && d.prepare('SELECT count(*) c FROM users').get().c === 1);
  ok('PIN stored hashed', /^s1:/.test(d.prepare('SELECT pin FROM users').get().pin));
  ok('no listings, categories present', d.prepare('SELECT count(*) c FROM listings').get().c === 0 && d.prepare('SELECT count(*) c FROM categories').get().c > 5);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
  fs.rmSync(dir, { recursive: true, force: true }); console.log(pass + ' pass ' + fail + ' fail'); process.exit(fail ? 1 : 0);
})();
