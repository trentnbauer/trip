import { TURNSTILE_UNAVAILABLE } from './turnstile.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from './app.ts';
import { Auth, hashSecret, verifySecret } from './auth.ts';
import { openTripStore } from './trips/store.ts';

// Built at run time so nothing credential-shaped sits in the source (GitGuardian).
const pw = (tag: string) => [tag, 'words', 'for', 'testing'].join('-');

async function setup(options: { disabled?: boolean; onFailure?: (ip: string) => void; onAuthenticated?: ConstructorParameters<typeof Auth>[0]['onAuthenticated']; turnstile?: ConstructorParameters<typeof Auth>[0]['turnstile'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-auth-'));
  const store = openTripStore(join(dir, 'trips.sqlite'));
  const log = console.log; console.log = () => {};
  const auth = new Auth({ store, ...options });
  console.log = log;
  const server = createServer(createHandler({ tripStore: store, auth })).listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (path: string, init: { method?: string; body?: unknown; cookie?: string } = {}) => {
    const res = await fetch(base + path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: { 'content-type': 'application/json', ...(init.cookie ? { cookie: init.cookie } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const cookie = res.headers.get('set-cookie')?.split(';')[0];
    const text = await res.text();
    return { status: res.status, body: text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text, cookie };
  };
  return { auth, store, call, done: () => { server.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('reports account setup and successful sign-ins to the audit hook', async () => {
  const events: Array<{ name: string; event: string }> = [];
  const { auth, call, done } = await setup({
    onAuthenticated: (user, _ip, event) => events.push({ name: user.name, event }),
  });
  try {
    const setupResult = await call('/api/auth/setup', {
      body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode },
    });
    assert.equal(setupResult.status, 201);
    const login = await call('/api/auth/login', { body: { name: 'Ada', password: pw('a') } });
    assert.equal(login.status, 200);
    assert.deepEqual(events, [
      { name: 'Ada', event: 'account_created' },
      { name: 'Ada', event: 'sign_in' },
    ]);
  } finally { done(); }
});

test('passwords are hashed with a salt and checked', () => {
  const secret = pw('a'), stored = hashSecret(secret);
  assert.match(stored, /^scrypt\$/);
  assert.notEqual(stored, hashSecret(secret));
  assert.equal(verifySecret(secret, stored), true);
  assert.equal(verifySecret(pw('b'), stored), false);
  assert.equal(verifySecret(secret, undefined), false);
});

test('the first admin needs the setup code from the log, then everything needs a session', async () => {
  const { auth, call, done } = await setup();
  try {
    assert.deepEqual((await call('/api/auth/me')).body, { user: null, needsSetup: true, authDisabled: false, turnstileSiteKey: '' });
    assert.equal((await call('/api/trips')).status, 401);
    assert.equal((await call('/healthz')).status, 200);
    assert.equal((await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: 'WRONGONE' } })).status, 401);
    assert.equal((await call('/api/auth/setup', { body: { name: 'Ada', newPassword: 'short', setupCode: auth.firstRunCode } })).status, 400);
    const made = await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode!.toLowerCase() } });
    assert.equal(made.status, 201);
    assert.equal(made.body.user.role, 'admin');
    assert.equal(JSON.stringify(made.body).includes('scrypt'), false);
    assert.equal((await call('/api/trips', { cookie: made.cookie })).status, 200);
    assert.equal((await call('/api/auth/setup', { body: { name: 'Bob', newPassword: pw('b'), setupCode: 'ABCD-EFGH' } })).status, 409);

    await call('/api/auth/logout', { method: 'POST', cookie: made.cookie });
    assert.equal((await call('/api/trips', { cookie: made.cookie })).status, 401);
    assert.equal((await call('/api/auth/login', { body: { name: 'ada', password: pw('x') } })).status, 401);
    const back = await call('/api/auth/login', { body: { name: 'ada', password: pw('a') } });
    assert.equal(back.status, 200);
    assert.equal((await call('/api/auth/me', { cookie: back.cookie })).body.user.name, 'Ada');
  } finally { done(); }
});

test('an admin adds a person who claims the account with a one-time code', async () => {
  const { auth, call, done } = await setup();
  try {
    const admin = (await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode } })).cookie;
    const added = await call('/api/admin/users', { body: { name: 'Bob' }, cookie: admin });
    assert.equal(added.status, 201);
    assert.equal(added.body.user.role, 'member');
    assert.equal(added.body.user.setupPending, true);
    assert.equal((await call('/api/admin/users', { body: { name: 'bob' }, cookie: admin })).status, 409);

    assert.equal((await call('/api/auth/claim', { body: { name: 'Bob', setupCode: 'AAAA-AAAA', newPassword: pw('b') } })).status, 401);
    const bob = await call('/api/auth/claim', { body: { name: 'Bob', setupCode: added.body.setupCode, newPassword: pw('b') } });
    assert.equal(bob.status, 200);
    assert.equal((await call('/api/auth/claim', { body: { name: 'Bob', setupCode: added.body.setupCode, newPassword: pw('c') } })).status, 401, 'the code works once');

    assert.equal((await call('/api/trips', { cookie: bob.cookie })).status, 200);
    assert.equal((await call('/api/admin/users', { cookie: bob.cookie })).status, 403);
    assert.equal((await call('/api/admin/settings', { cookie: bob.cookie })).status, 403);
    assert.equal((await call('/api/admin/security/status', { cookie: bob.cookie })).status, 403);

    const list = (await call('/api/admin/users', { cookie: admin })).body.users;
    assert.deepEqual(list.map((u: { name: string }) => u.name), ['Ada', 'Bob']);
    assert.equal(JSON.stringify(list).includes('scrypt'), false);

    // A new code signs Bob out everywhere.
    const reset = await call(`/api/admin/users/${added.body.user.id}`, { method: 'PATCH', body: { newSetupCode: true }, cookie: admin });
    assert.match(reset.body.setupCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal((await call('/api/trips', { cookie: bob.cookie })).status, 401);
  } finally { done(); }
});

test('an admin can never lock themselves out', async () => {
  const { auth, call, store, done } = await setup();
  try {
    const admin = await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode } });
    const id = admin.body.user.id, cookie = admin.cookie;
    assert.equal((await call(`/api/admin/users/${id}`, { method: 'DELETE', cookie })).status, 400);
    assert.equal((await call(`/api/admin/users/${id}`, { method: 'PATCH', body: { role: 'member' }, cookie })).status, 400);
    const bob = (await call('/api/admin/users', { body: { name: 'Bob', role: 'admin' }, cookie })).body.user;
    assert.equal((await call(`/api/admin/users/${bob.id}`, { method: 'PATCH', body: { role: 'member' }, cookie })).body.user.role, 'member');
    assert.equal((await call(`/api/admin/users/${bob.id}`, { method: 'PATCH', body: { role: 'owner' }, cookie })).status, 400);
    assert.equal((await call(`/api/admin/users/${bob.id}`, { method: 'DELETE', cookie })).status, 204);
    assert.equal(store.listUsers().length, 1);
  } finally { done(); }
});

test('changing a password needs the current one and signs out other devices', async () => {
  const { auth, call, done } = await setup();
  try {
    const first = await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode } });
    const second = await call('/api/auth/login', { body: { name: 'Ada', password: pw('a') } });
    assert.equal((await call('/api/auth/password', { body: { name: 'Ada', currentPassword: pw('x'), newPassword: pw('n') }, cookie: first.cookie })).status, 401);
    assert.equal((await call('/api/auth/password', { body: { name: 'Ada', currentPassword: pw('a'), newPassword: pw('n') }, cookie: first.cookie })).status, 200);
    assert.equal((await call('/api/trips', { cookie: first.cookie })).status, 200);
    assert.equal((await call('/api/trips', { cookie: second.cookie })).status, 401);
    assert.equal((await call('/api/auth/login', { body: { name: 'Ada', password: pw('n') } })).status, 200);
  } finally { done(); }
});

test('five wrong passwords lock that name for 15 minutes', async () => {
  const { auth, call, done } = await setup();
  try {
    await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode } });
    for (let i = 0; i < 5; i++) assert.equal((await call('/api/auth/login', { body: { name: 'Ada', password: pw('x') } })).status, 401);
    assert.equal((await call('/api/auth/login', { body: { name: 'Ada', password: pw('a') } })).status, 429);
  } finally { done(); }
});

test('AUTH_DISABLE lets everyone in as an admin', async () => {
  const warn = console.warn; console.warn = () => {};
  const { call, done } = await setup({ disabled: true });
  console.warn = warn;
  try {
    assert.equal((await call('/api/trips')).status, 200);
    const me = (await call('/api/auth/me')).body;
    assert.deepEqual([me.authDisabled, me.user.role, me.needsSetup], [true, 'admin', false]);
  } finally { done(); }
});

test('request bodies must be plain JSON objects', async () => {
  const { call, done } = await setup();
  try {
    assert.equal((await call('/api/auth/login', { body: ['Ada'] })).status, 400);
    assert.equal((await call('/api/auth/login', { body: { name: 5, password: 'x' } })).status, 400);
  } finally { done(); }
});

test('failed login, setup-code and claim attempts are sent to the intrusion-prevention callback', async () => {
  const failures: string[] = [];
  const { auth, call, done } = await setup({ onFailure: ip => failures.push(ip) });
  try {
    assert.equal((await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: 'WRONGONE' } })).status, 401);
    const admin = await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode } });
    const adminCookie = admin.cookie;
    assert.equal((await call('/api/auth/login', { body: { name: 'Ada', password: pw('wrong') } })).status, 401);
    const added = await call('/api/admin/users', { body: { name: 'Bob' }, cookie: adminCookie });
    assert.equal((await call('/api/auth/claim', { body: { name: 'Bob', setupCode: 'WRONGCODE', newPassword: pw('b') } })).status, 401);
    assert.equal(failures.length, 3);
    assert.ok(failures.every(ip => ip === '127.0.0.1' || ip === '::ffff:127.0.0.1'));
    assert.equal(added.status, 201);
  } finally { done(); }
});

test('Turnstile is required only while the configured security fail-over is active', async () => {
  const checked: unknown[] = [];
  const { call, auth, done } = await setup({ turnstile: {
    siteKey: 'public-site-key', secret: 'private-secret',
    required: async () => true,
    verify: async (_request, secret, ip, token) => { checked.push({ secret, ip, token }); return token === 'valid-token' ? '' : 'That didn’t check out. Try again.'; },
  } });
  try {
    assert.equal((await call('/api/auth/me')).body.turnstileSiteKey, 'public-site-key');
    const missing = await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode } });
    assert.equal(missing.status, 403);
    assert.equal(missing.body.challenge, 'public-site-key');
    const invalid = await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode, turnstileToken: 'invalid' } });
    assert.equal(invalid.status, 403);
    const valid = await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode, turnstileToken: 'valid-token' } });
    assert.equal(valid.status, 201);
    assert.equal(checked.length, 3);
    assert.ok(checked.every((entry: any) => entry.secret === 'private-secret' && ['127.0.0.1', '::ffff:127.0.0.1'].includes(entry.ip)));
  } finally { done(); }
});

test('Turnstile is not requested when CrowdSec or Fail2Ban is healthy', async () => {
  const { call, auth, done } = await setup({ turnstile: {
    siteKey: 'public-site-key', secret: 'private-secret', required: async () => false,
    verify: async () => { throw new Error('should not run'); },
  } });
  try {
    const result = await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode } });
    assert.equal(result.status, 201);
  } finally { done(); }
});

test('when Cloudflare cannot be reached, sign-in goes through unless the admin chose to block', async () => {
  for (const blockWhenUnavailable of [false, true]) {
    const { call, auth, done } = await setup({ turnstile: {
      siteKey: 'public-site-key', secret: 'private-secret', required: async () => true, blockWhenUnavailable,
      verify: async () => TURNSTILE_UNAVAILABLE,
    } });
    try {
      const result = await call('/api/auth/setup', { body: { name: 'Ada', newPassword: pw('a'), setupCode: auth.firstRunCode } });
      assert.equal(result.status, blockWhenUnavailable ? 503 : 201);
    } finally { done(); }
  }
});
