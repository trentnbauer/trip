// Real-service check for Cloudflare Turnstile: starts the app the way users run it and signs in
// against Cloudflare's own siteverify, using Cloudflare's published always-pass / always-fail test keys.
// Needs internet access, so it runs in CI's security-integrations job, not in `npm test`.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Cloudflare's test keys, built at run time so nothing key-shaped sits in the repository.
const testKey = (kind: '1' | '2', zeros: number) => `${kind}x${'0'.repeat(zeros)}AA`;
const alwaysPassSecret = testKey('1', 31), alwaysFailSecret = testKey('2', 31), siteKey = testKey('1', 20);
const dummyToken = ['XXXX', 'DUMMY', 'TOKEN', 'XXXX'].join('.');

async function withApp(env: Record<string, string>, run: (signIn: (token?: string) => Promise<{ status: number; body: any }>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-turnstile-'));
  // Below 32768: from there up, the system hands ports to outgoing connections, so one may be taken.
  const port = String(29000 + Math.floor(Math.random() * 1000));
  const app = spawn(process.execPath, ['server/index.ts'], {
    env: { ...process.env, PORT: port, DATA_DIR: dir, TURNSTILE_SITE_KEY: siteKey, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  app.stdout.on('data', chunk => { output += chunk; });
  app.stderr.on('data', chunk => { output += chunk; });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; ; i++) {
      if (await fetch(`${base}/healthz`).then(r => r.ok, () => false)) break;
      if (i > 50) throw new Error(`The app did not start.\n${output}`);
      await new Promise(r => setTimeout(r, 200));
    }
    // A wrong password: 401 means Turnstile let the request through, 403 means Turnstile stopped it.
    await run(async token => {
      const res = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Ada', password: 'long enough for the check', ...(token === undefined ? {} : { turnstileToken: token }) }),
      });
      return { status: res.status, body: await res.json() };
    });
  } finally {
    app.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

// No CrowdSec or Fail2Ban is set up, so the app asks for Turnstile on every sign-in.
await withApp({ TURNSTILE_SECRET_KEY: alwaysPassSecret }, async signIn => {
  assert.equal((await signIn(dummyToken)).status, 401, 'a token Cloudflare accepts gets past Turnstile');
  const missing = await signIn();
  assert.equal(missing.status, 403, 'with no token, Cloudflare (reached for real) says no');
  assert.equal(missing.body.challenge, siteKey, 'the sign-in page is told to show the challenge');
});
await withApp({ TURNSTILE_SECRET_KEY: alwaysFailSecret }, async signIn => {
  assert.equal((await signIn(dummyToken)).status, 403, 'a token Cloudflare rejects is stopped');
});
await withApp({ TURNSTILE_SECRET_KEY: alwaysFailSecret, TURNSTILE_DISABLE: 'true' }, async signIn => {
  assert.equal((await signIn(dummyToken)).status, 401, 'TURNSTILE_DISABLE=true turns the check off');
});
console.log('ok: Turnstile checked against Cloudflare: accepted, rejected, missing token and TURNSTILE_DISABLE');
