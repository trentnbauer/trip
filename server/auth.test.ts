import { TURNSTILE_UNAVAILABLE } from './turnstile.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
  return { auth, store, call, base, done: () => { server.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('reports account setup and successful sign-ins to the audit hook', async () => {
  const events: Array<{ name: string; event: string }> = [];
  const { auth, call, done } = await setup({
    onAuthenticated: (user, _ip, event) => events.push({ name: user.name, event }),
  });
  try {
    const setupResult = await call('/api/auth/setup', {
      body: { name: 'ada@example.com', newPassword: pw('a') },
    });
    assert.equal(setupResult.status, 201);
    const login = await call('/api/auth/login', { body: { name: 'ada@example.com', password: pw('a') } });
    assert.equal(login.status, 200);
    assert.deepEqual(events, [
      { name: 'ada@example.com', event: 'account_created' },
      { name: 'ada@example.com', event: 'sign_in' },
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

test('the first person creates the admin account without a code, then everything needs a session', async () => {
  const { auth, call, done } = await setup();
  try {
    assert.deepEqual((await call('/api/auth/me')).body, { user: null, needsSetup: true, authDisabled: false, turnstileSiteKey: '', sso: null, access: null, mail: false });
    assert.equal((await call('/api/trips')).status, 401);
    assert.equal((await call('/healthz')).status, 200);
    assert.equal((await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: 'short' } })).status, 400);
    const made = await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } });
    assert.equal(made.status, 201);
    assert.equal(made.body.user.role, 'admin');
    assert.equal(JSON.stringify(made.body).includes('scrypt'), false);
    assert.equal((await call('/api/trips', { cookie: made.cookie })).status, 200);
    assert.equal((await call('/api/auth/setup', { body: { name: 'bob@example.com', newPassword: pw('b'), setupCode: 'ABCD-EFGH' } })).status, 409);

    await call('/api/auth/logout', { method: 'POST', cookie: made.cookie });
    assert.equal((await call('/api/trips', { cookie: made.cookie })).status, 401);
    assert.equal((await call('/api/auth/login', { body: { name: 'ada@example.com', password: pw('x') } })).status, 401);
    const back = await call('/api/auth/login', { body: { name: 'ada@example.com', password: pw('a') } });
    assert.equal(back.status, 200);
    assert.equal((await call('/api/auth/me', { cookie: back.cookie })).body.user.name, 'ada@example.com');
  } finally { done(); }
});

test('an admin adds a person who claims the account with a one-time code', async () => {
  const { auth, call, done } = await setup();
  try {
    const admin = (await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } })).cookie;
    const added = await call('/api/admin/users', { body: { name: 'bob@example.com' }, cookie: admin });
    assert.equal(added.status, 201);
    assert.equal(added.body.user.role, 'member');
    assert.equal(added.body.user.setupPending, true);
    assert.equal((await call('/api/admin/users', { body: { name: 'bob@example.com' }, cookie: admin })).status, 409);

    assert.equal((await call('/api/auth/claim', { body: { name: 'bob@example.com', setupCode: 'AAAA-AAAA', newPassword: pw('b') } })).status, 401);
    const bob = await call('/api/auth/claim', { body: { name: 'bob@example.com', setupCode: added.body.setupCode, newPassword: pw('b') } });
    assert.equal(bob.status, 200);
    assert.equal((await call('/api/auth/claim', { body: { name: 'bob@example.com', setupCode: added.body.setupCode, newPassword: pw('c') } })).status, 401, 'the code works once');

    assert.equal((await call('/api/trips', { cookie: bob.cookie })).status, 200);
    assert.equal((await call('/api/admin/users', { cookie: bob.cookie })).status, 403);
    assert.equal((await call('/api/admin/settings', { cookie: bob.cookie })).status, 403);
    assert.equal((await call('/api/admin/security/status', { cookie: bob.cookie })).status, 403);

    const list = (await call('/api/admin/users', { cookie: admin })).body.users;
    assert.deepEqual(list.map((u: { name: string }) => u.name), ['ada@example.com', 'bob@example.com']);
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
    const admin = await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } });
    const id = admin.body.user.id, cookie = admin.cookie;
    assert.equal((await call(`/api/admin/users/${id}`, { method: 'DELETE', cookie })).status, 400);
    assert.equal((await call(`/api/admin/users/${id}`, { method: 'PATCH', body: { role: 'member' }, cookie })).status, 400);
    const bob = (await call('/api/admin/users', { body: { name: 'bob@example.com', role: 'admin' }, cookie })).body.user;
    assert.equal((await call(`/api/admin/users/${bob.id}`, { method: 'PATCH', body: { role: 'member' }, cookie })).body.user.role, 'member');
    assert.equal((await call(`/api/admin/users/${bob.id}`, { method: 'PATCH', body: { role: 'owner' }, cookie })).status, 400);
    assert.equal((await call(`/api/admin/users/${bob.id}`, { method: 'DELETE', cookie })).status, 204);
    assert.equal(store.listUsers().length, 1);
  } finally { done(); }
});

test('changing a password needs the current one and signs out other devices', async () => {
  const { auth, call, done } = await setup();
  try {
    const first = await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } });
    const second = await call('/api/auth/login', { body: { name: 'ada@example.com', password: pw('a') } });
    assert.equal((await call('/api/auth/password', { body: { name: 'ada@example.com', currentPassword: pw('x'), newPassword: pw('n') }, cookie: first.cookie })).status, 401);
    assert.equal((await call('/api/auth/password', { body: { name: 'ada@example.com', currentPassword: pw('a'), newPassword: pw('n') }, cookie: first.cookie })).status, 200);
    assert.equal((await call('/api/trips', { cookie: first.cookie })).status, 200);
    assert.equal((await call('/api/trips', { cookie: second.cookie })).status, 401);
    assert.equal((await call('/api/auth/login', { body: { name: 'ada@example.com', password: pw('n') } })).status, 200);
  } finally { done(); }
});

test('five wrong passwords lock that name for 15 minutes', async () => {
  const { auth, call, done } = await setup();
  try {
    await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } });
    for (let i = 0; i < 5; i++) assert.equal((await call('/api/auth/login', { body: { name: 'ada@example.com', password: pw('x') } })).status, 401);
    assert.equal((await call('/api/auth/login', { body: { name: 'ada@example.com', password: pw('a') } })).status, 429);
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

test('failed login and claim attempts are sent to the intrusion-prevention callback', async () => {
  const failures: string[] = [];
  const { auth, call, done } = await setup({ onFailure: ip => failures.push(ip) });
  try {
    const admin = await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } });
    const adminCookie = admin.cookie;
    assert.equal((await call('/api/auth/login', { body: { name: 'ada@example.com', password: pw('wrong') } })).status, 401);
    const added = await call('/api/admin/users', { body: { name: 'bob@example.com' }, cookie: adminCookie });
    assert.equal((await call('/api/auth/claim', { body: { name: 'bob@example.com', setupCode: 'WRONGCODE', newPassword: pw('b') } })).status, 401);
    assert.equal(failures.length, 2);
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
    const missing = await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } });
    assert.equal(missing.status, 403);
    assert.equal(missing.body.challenge, 'public-site-key');
    const invalid = await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a'), turnstileToken: 'invalid' } });
    assert.equal(invalid.status, 403);
    const valid = await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a'), turnstileToken: 'valid-token' } });
    assert.equal(valid.status, 201);
    assert.equal(checked.length, 3);
    assert.ok(checked.every((entry: any) => entry.secret === 'private-secret' && ['127.0.0.1', '::ffff:127.0.0.1'].includes(entry.ip)));
  } finally { done(); }
});

test('changing your password needs no Turnstile challenge once signed in', async () => {
  const { call, done } = await setup({ turnstile: {
    siteKey: 'public-site-key', secret: 'private-secret', required: async () => true,
    verify: async (_request, _secret, _ip, token) => token === 'valid-token' ? '' : 'That didn’t check out. Try again.',
  } });
  try {
    const { cookie } = await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a'), turnstileToken: 'valid-token' } });
    const change = { name: 'ada@example.com', currentPassword: pw('a'), newPassword: pw('b') };
    assert.equal((await call('/api/auth/password', { body: change })).status, 403, 'signed out, the challenge still comes first');
    assert.equal((await call('/api/auth/password', { cookie, body: { ...change, currentPassword: pw('c') } })).status, 401);
    assert.equal((await call('/api/auth/password', { cookie, body: change })).status, 200);
  } finally { done(); }
});

test('Turnstile is not requested when CrowdSec or Fail2Ban is healthy', async () => {
  const { call, auth, done } = await setup({ turnstile: {
    siteKey: 'public-site-key', secret: 'private-secret', required: async () => false,
    verify: async () => { throw new Error('should not run'); },
  } });
  try {
    const result = await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } });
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
      const result = await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } });
      assert.equal(result.status, blockWhenUnavailable ? 503 : 201);
    } finally { done(); }
  }
});

test('a trip is seen only by its owner, the people it is shared with, and admins', async () => {
  const { auth, call, store, done } = await setup();
  try {
    const ada = (await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } })).cookie;
    const person = async (name: string, tag: string) => {
      const added = await call('/api/admin/users', { body: { name }, cookie: ada });
      return { id: added.body.user.id as string, cookie: (await call('/api/auth/claim', { body: { name, setupCode: added.body.setupCode, newPassword: pw(tag) } })).cookie };
    };
    const bob = await person('bob@example.com', 'b'), cat = await person('cat@example.com', 'c'), dan = await person('dan@example.com', 'd');
    const old = store.create({ name: 'Before sharing', startLocation: { label: 'Home', latitude: -37.8, longitude: 144.9 }, preferences: { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'any', interests: [], exclusions: [], requiredStops: [], lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } } });
    const made = await call('/api/trips', { cookie: bob.cookie, body: { name: 'Bob trip', startLocation: { label: 'Home', latitude: -37.8, longitude: 144.9 }, preferences: old.preferences } });
    assert.equal(made.status, 201);
    const id = made.body.trip.id;
    const names = async (cookie?: string) => (await call('/api/trips', { cookie })).body.trips.map((t: { name: string }) => t.name).sort();

    assert.deepEqual(await names(bob.cookie), ['Before sharing', 'Bob trip'], 'old trips stay open to everyone');
    assert.deepEqual(await names(cat.cookie), ['Before sharing']);
    assert.deepEqual(await names(ada), ['Before sharing', 'Bob trip'], 'admins see every trip');
    assert.equal((await call(`/api/trips/${id}`, { cookie: cat.cookie })).status, 404, 'an unshared trip looks like no trip');
    assert.equal((await call(`/api/trips/${id}/days`, { cookie: cat.cookie, body: { dayNumber: 1, notes: '' } })).status, 404);

    // Bob shares it: Cat can look, Dan can edit.
    assert.equal((await call(`/api/trips/${id}/sharing`, { method: 'PUT', cookie: cat.cookie, body: { shares: [] } })).status, 404);
    assert.equal((await call(`/api/trips/${id}/sharing`, { method: 'PUT', cookie: bob.cookie, body: { shares: [{ userId: bob.id, access: 'view' }] } })).status, 400, 'not with the owner');
    assert.equal((await call(`/api/trips/${id}/sharing`, { method: 'PUT', cookie: bob.cookie, body: { shares: [{ userId: 'nobody', access: 'view' }] } })).status, 400);
    const shared = await call(`/api/trips/${id}/sharing`, { method: 'PUT', cookie: bob.cookie, body: { shares: [{ userId: cat.id, access: 'view' }, { userId: dan.id, access: 'edit' }] } });
    assert.equal(shared.status, 200);
    assert.deepEqual(shared.body.shares.map((s: { name: string; access: string }) => s.name + ':' + s.access), ['cat@example.com:view', 'dan@example.com:edit']);
    assert.equal((await call('/api/trips', { cookie: cat.cookie })).body.access[id], 'view');
    assert.equal((await call(`/api/trips/${id}`, { cookie: cat.cookie })).status, 200);
    assert.equal((await call(`/api/trips/${id}/days`, { cookie: cat.cookie, body: { dayNumber: 1, notes: '' } })).status, 403, 'view only');
    assert.equal((await call(`/api/trips/${id}`, { method: 'DELETE', cookie: cat.cookie })).status, 403);
    assert.equal((await call(`/api/trips/${id}/sharing`, { cookie: cat.cookie })).body.people, undefined, 'only sharers see the list of people');
    assert.equal((await call(`/api/trips/${id}/days`, { cookie: dan.cookie, body: { dayNumber: 1, notes: '' } })).status, 201);
    assert.equal((await call(`/api/trips/${id}/sharing`, { method: 'PUT', cookie: dan.cookie, body: { shares: [] } })).status, 403, 'editors cannot reshare');
    assert.equal((await call(`/api/trips/${id}`, { method: 'DELETE', cookie: dan.cookie })).status, 403, 'editors cannot delete the trip');
    assert.equal((await call(`/api/trips/${id}`, { cookie: dan.cookie })).status, 200, 'and it is still there');

    // Saving the sharing of an old trip makes it private to whoever saved it.
    assert.equal((await call(`/api/trips/${old.id}/sharing`, { method: 'PUT', cookie: cat.cookie, body: { shares: [] } })).status, 200);
    assert.deepEqual(await names(bob.cookie), ['Bob trip']);
    assert.deepEqual(await names(cat.cookie), ['Before sharing', 'Bob trip']);
  } finally { done(); }
});

test('a read-only link opens the plan without an account, until it is replaced or turned off', async () => {
  const { auth, call, store, done } = await setup();
  try {
    const ada = (await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } })).cookie;
    const added = await call('/api/admin/users', { body: { name: 'bob@example.com' }, cookie: ada });
    const bob = (await call('/api/auth/claim', { body: { name: 'bob@example.com', setupCode: added.body.setupCode, newPassword: pw('b') } })).cookie;
    const prefs = { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'any', interests: [], exclusions: [], requiredStops: [], lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } };
    const id = (await call('/api/trips', { cookie: ada, body: { name: 'Coast <trip>', startLocation: { label: 'Home', latitude: -37.8, longitude: 144.9 }, preferences: prefs } })).body.trip.id;
    const day = (await call(`/api/trips/${id}/days`, { cookie: ada, body: { dayNumber: 1, notes: 'day secret' } })).body.day;
    await call(`/api/trips/${id}/days/${day.id}/stops`, { cookie: ada, body: { name: 'Lorne', category: 'beach', durationMinutes: 30, location: { label: 'Lorne VIC', latitude: -38.54, longitude: 143.97 }, notes: 'stop secret' } });

    assert.equal((await call(`/api/trips/${id}/share-link`, { method: 'POST', cookie: bob })).status, 404, 'someone who can’t see the trip');
    const made = await call(`/api/trips/${id}/share-link`, { method: 'POST', cookie: ada });
    assert.equal(made.status, 201);
    assert.match(made.body.path, /^\/shared\/[A-Za-z0-9_-]{43}$/);
    assert.equal((await call(`/api/trips/${id}/sharing`, { cookie: ada })).body.link, true);
    assert.equal(JSON.stringify([...store.listTripSharing().values()]).includes(made.body.path.slice(8)), false, 'never kept as it is');

    const open = await call(made.body.path);
    assert.equal(open.status, 200, 'no sign-in needed');
    assert.match(open.body, /Coast &lt;trip&gt;/);
    assert.match(open.body, /Lorne/);
    assert.match(open.body, /id="itinerary"/, 'in the planner itself');
    assert.doesNotMatch(open.body, /secret/, 'notes stay private');
    assert.equal((await call('/shared/' + 'x'.repeat(43))).status, 404);
    assert.equal((await call('/shared/short')).status, 404);
    assert.equal((await call(`/api/trips/${id}`)).status, 401, 'the link opens only its page, not the API');

    const again = await call(`/api/trips/${id}/share-link`, { method: 'POST', cookie: ada });
    assert.equal((await call(made.body.path)).status, 404, 'a new link replaces the old one');
    assert.equal((await call(again.body.path)).status, 200);
    assert.equal((await call(`/api/trips/${id}/share-link`, { method: 'DELETE', cookie: ada })).status, 204);
    assert.equal((await call(again.body.path)).status, 404, 'turned off');
  } finally { done(); }
});

test('with sign-in off, anyone can make a read-only link', async () => {
  const { call, store, done } = await setup({ disabled: true });
  try {
    const trip = store.create({ name: 'Open', startLocation: { label: 'Home', latitude: -37.8, longitude: 144.9 }, preferences: { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'any', interests: [], exclusions: [], requiredStops: [], lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } } });
    const made = await call(`/api/trips/${trip.id}/share-link`, { method: 'POST' });
    assert.equal(made.status, 201);
    assert.equal((await call(made.body.path)).status, 200);
    assert.deepEqual([(await call(`/api/trips/${trip.id}/sharing`)).body.signInOff, (await call(`/api/trips/${trip.id}/sharing`)).body.link], [true, true]);
  } finally { done(); }
});

test('a read-only link can be made to stop working after some days', async () => {
  const { call, store, done } = await setup({ disabled: true });
  try {
    const trip = store.create({ name: 'Short', startLocation: { label: 'Home', latitude: -37.8, longitude: 144.9 }, preferences: { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'any', interests: [], exclusions: [], requiredStops: [], lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } } });
    const link = `/api/trips/${trip.id}/share-link`;
    for (const body of [{ expiresInDays: 0 }, { expiresInDays: 366 }, { expiresInDays: 1.5 }, { expiresInDays: '7' }, { expiresInDays: 7, also: 1 }, [7]])
      assert.equal((await call(link, { body })).status, 400, JSON.stringify(body));
    const made = await call(link, { body: { expiresInDays: 7 } });
    assert.equal(made.status, 201);
    const days = (Date.parse(made.body.expiresAt) - Date.now()) / 864e5;
    assert.ok(days > 6.9 && days <= 7, 'a week from now');
    const page = await call(made.body.path);
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.body, new RegExp(trip.id), 'the page leads nowhere else: no trip ID');
    assert.equal((await call(`/api/trips/${trip.id}/sharing`)).body.linkExpiresAt, made.body.expiresAt);
    // The same token, as if a week had passed.
    const token = made.body.path.slice('/shared/'.length);
    store.setShareLinkHash(trip.id, createHash('sha256').update(token).digest('hex'), new Date(Date.now() - 1000).toISOString());
    assert.equal((await call(made.body.path)).status, 404, 'expired');
    assert.equal((await call(`/api/trips/${trip.id}/sharing`)).body.link, false, 'an expired link shows as off');
    const forever = await call(link, { body: {} });
    assert.equal(forever.body.expiresAt, undefined);
    assert.equal((await call(forever.body.path)).status, 200);
  } finally { done(); }
});

test('API keys: made once, read or write scope, only on /api/v1, and removable', async () => {
  const { auth, call, base, done } = await setup();
  const keyCall = (path: string, key?: string, method = 'GET', body?: unknown) => fetch(base + path, { method,
    headers: { 'content-type': 'application/json', ...(key ? { authorization: 'Bearer ' + key } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    const { cookie } = await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } });
    const read = (await call('/api/me/api-keys', { cookie, body: { name: 'Home Assistant', scope: 'read' } })).body;
    const write = (await call('/api/me/api-keys', { cookie, body: { name: 'Shortcut', scope: 'write' } })).body;
    assert.match(read.secret, /^trip_[0-9a-f]{64}$/);
    assert.equal((await call('/api/me/api-keys', { cookie, body: { name: 'x', scope: 'admin' } })).status, 400);
    const listed = (await call('/api/me/api-keys', { cookie })).body.keys;
    assert.deepEqual(listed.map((k: { name: string }) => k.name), ['Home Assistant', 'Shortcut']);
    assert.ok(!JSON.stringify(listed).includes(read.secret.slice(5, 20)), 'the list never holds a key');
    const trip = { name: 'Coast', startDate: '2027-01-01', endDate: '2027-01-02', startLocation: { label: 'Home', latitude: -37.8, longitude: 144.9 } };
    assert.equal((await keyCall('/api/v1/trips', read.secret)).status, 200);
    assert.equal((await keyCall('/api/v1/trips', read.secret, 'POST', trip)).status, 403);
    assert.equal((await keyCall('/api/v1/trips', write.secret, 'POST', trip)).status, 201);
    assert.equal((await keyCall('/api/v1/trips')).status, 401);
    assert.equal((await keyCall('/api/v1/trips', 'trip_' + '0'.repeat(64))).status, 401);
    assert.equal((await keyCall('/api/trips', read.secret)).status, 401, 'a key does not work outside /api/v1');
    assert.equal((await keyCall('/api/v1/admin/users', read.secret)).status, 404, 'a key reaches trips only');
    assert.equal((await call('/api/v1/trips', { cookie })).status, 401, 'a session cookie does not work on /api/v1');
    assert.ok((await call('/api/me/api-keys', { cookie })).body.keys[0].lastUsedAt);
    assert.equal((await call('/api/me/api-keys/' + read.key.id, { cookie, method: 'DELETE' })).status, 200);
    assert.equal((await keyCall('/api/v1/trips', read.secret)).status, 401);
  } finally { done(); }
});

test('a new setup code ends the old password and API keys', async () => {
  const { call, base, done } = await setup();
  try {
    const admin = (await call('/api/auth/setup', { body: { name: 'admin@example.com', newPassword: 'one'.repeat(5) } })).cookie!;
    const added = await call('/api/admin/users', { body: { email: 'bob@example.com' }, cookie: admin });
    const bob = { name: 'bob@example.com', password: 'two'.repeat(5) };
    const { cookie } = await call('/api/auth/claim', { body: { name: bob.name, setupCode: added.body.setupCode, newPassword: bob.password } });
    const { secret } = (await call('/api/me/api-keys', { body: { name: 'Script', scope: 'write' }, cookie })).body;
    const keyed = async () => (await fetch(base + '/api/v1/trips', { headers: { authorization: 'Bearer ' + secret } })).status;
    assert.equal(await keyed(), 200);
    const reset = await call(`/api/admin/users/${added.body.user.id}`, { method: 'PATCH', body: { newSetupCode: true }, cookie: admin });
    assert.equal((await call('/api/auth/login', { body: bob })).status, 401);
    assert.equal(await keyed(), 401);
    assert.equal((await call('/api/auth/claim', { body: { name: bob.name, setupCode: reset.body.setupCode, newPassword: 'new'.repeat(5) } })).status, 200);
  } finally { done(); }
});

test('signing in finds the person whose email it is now, not whose it was', async () => {
  const { call, done } = await setup();
  try {
    const admin = (await call('/api/auth/setup', { body: { name: 'old@example.com', newPassword: 'one'.repeat(5) } })).cookie!;
    assert.equal((await call('/api/me/profile', { method: 'PATCH', body: { email: 'new@example.com' }, cookie: admin })).status, 200);
    const added = await call('/api/admin/users', { body: { email: 'temp@example.com' }, cookie: admin });
    await call(`/api/admin/users/${added.body.user.id}`, { method: 'PATCH', body: { email: 'old@example.com' }, cookie: admin });
    const claimed = await call('/api/auth/claim', { body: { name: 'old@example.com', setupCode: added.body.setupCode, newPassword: 'two'.repeat(5) } });
    assert.equal(claimed.body.user?.id, added.body.user.id);
    assert.equal((await call('/api/auth/password', { body: { name: 'x', currentPassword: 'one'.repeat(5), newPassword: 'six'.repeat(5) }, cookie: admin })).status, 200);
  } finally { done(); }
});

test('the cookie is Secure through Trip\'s own tunnel, and not on a plain visit that only claims HTTPS', async () => {
  const { base, done } = await setup();
  try {
    const body = { name: 'admin@example.com', password: 'one'.repeat(5), newPassword: 'one'.repeat(5) };
    const post = async (path: string, headers = {}) => (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https', ...headers }, body: JSON.stringify(body) })).headers.get('set-cookie');
    assert.doesNotMatch((await post('/api/auth/setup'))!, /Secure/);
    assert.match((await post('/api/auth/login', { 'cf-connecting-ip': '203.0.113.5' }))!, /Secure/);
    assert.match((await post('/api/auth/login', { origin: 'https://trip.example.com' }))!, /Secure/, 'the browser opened Trip over HTTPS');
    assert.doesNotMatch((await post('/api/auth/login', { origin: 'http://192.0.2.4:3000' }))!, /Secure/, 'a Secure cookie would not come back over plain HTTP');
  } finally { done(); }
});

test('a badly encoded address is a 400, not a server error', async () => {
  const { base, done } = await setup({ disabled: true });
  try { for (const path of ['/api/admin/users/%', '/api/trips/%zz']) assert.equal((await fetch(base + path)).status, 400); }
  finally { done(); }
});

test('a wrong password takes as long for an unknown email address as for a real one', async () => {
  const { call, done } = await setup();
  try {
    await call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } });
    const quickest = async (path: string, name: string, body: object) => {
      const times: number[] = [];
      for (let i = 0; i < 2; i++) { const from = performance.now(); assert.equal((await call(path, { body: { name, ...body } })).status, 401); times.push(performance.now() - from); }
      return Math.min(...times);
    };
    const real = await quickest('/api/auth/login', 'ada@example.com', { password: pw('x') }), unknown = await quickest('/api/auth/login', 'eve@example.com', { password: pw('x') });
    assert.ok(unknown > real / 3, `unknown ${unknown.toFixed(1)} ms, real ${real.toFixed(1)} ms`);
  } finally { done(); }
});
