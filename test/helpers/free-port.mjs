// A port the operating system says is free, instead of a random number in a fixed range.
//
// The random-range habit (36000 + random(2000)) was the cause of the flaky suite: two scripts could
// land on the same number, or land on a port a previous script's server had not released yet, and the
// test then talked to somebody else's server or to nothing at all ("connect ECONNREFUSED").
import crypto from 'node:crypto';
import net from 'node:net';

export const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

// Spawn a server on a free port and wait until it answers. If the port turns out to be taken between
// the check and the bind, try again on another one instead of failing the script.
//
// Ownership is proven, not inferred. A free port is only free at the moment it is measured, and a fixed
// port is worse: the security review ran a broken copy of auth-otp-clears-lock against a foreign server
// holding 3799 and it read 9/1 green, because the test asked the port and not its own child. So every
// server is started with a SOUQ_BOOT_ID the caller never shares, /api/meta echoes it back, and a server
// that answers with anything else is refused instead of being tested against. stderr is kept for the
// failure message; nothing here ignores it.
export async function spawnServerOnce({ spawn, script = 'server/index.js', nodeArgs = [], env = {}, cwd, bootId }) {
  let last = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    const port = await freePort();
    const id = bootId || crypto.randomUUID();
    const child = spawn(process.execPath, ['--no-warnings', ...nodeArgs, script], { cwd, env: { ...env, PORT: String(port), SOUQ_TEST_HARNESS: '1', SOUQ_BOOT_ID: id }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '', stdout = '';
    child.stdout.on('data', (b) => { stdout += b; });
    child.stderr.on('data', (b) => { stderr += b; });
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) { last = `child exited ${child.exitCode} before answering: ${stderr.slice(-800)}`; break; }
      try {
        const r = await fetch(`${base}/api/meta`);
        if (r.ok) {
          const body = await r.json().catch(() => ({}));
          if (body.boot_id === id) return { child, port, base, bootId: id, stderr: () => stderr, stdout: () => stdout };
          // somebody else's server is holding this port: refuse it and try another one
          last = `port ${port} answered with boot_id ${JSON.stringify(body.boot_id)}, not ours (${id})`;
          break;
        }
      } catch { }
      await new Promise((r) => setTimeout(r, 250));
    }
    // stopServer, not a bare SIGTERM: a child that ignores SIGTERM would stay alive holding the port
    // while the retry succeeds on another one, and then two servers answer this test.
    await stopServer(child);
  }
  throw new Error(`could not start a test server that is provably ours: ${last}`);
}

export async function stopServer(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null) return;
  try { child.kill(signal); } catch { }
  for (let i = 0; i < 40 && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  try { if (child.exitCode === null) child.kill('SIGKILL'); } catch { }
}
