import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Access, accessSetup, teamDomain } from './access.ts';
import { createHandler } from './app.ts';
import { Auth } from './auth.ts';
import { openTripStore } from './trips/store.ts';

// A stand-in for Cloudflare: its own key pair, its certs address, and tokens shaped as its docs describe.
const AUD = 'a1'.repeat(32), TEAM = 'team.cloudflareaccess.com', now = () => Math.floor(Date.now() / 1000);
const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const ours = pair(), stranger = pair();
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(claims: Record<string, unknown> = {}, { key = ours.privateKey, kid = 'k1', alg = 'RS256' }: { key?: KeyObject; kid?: string; alg?: string } = {}) {
  const body = part({ alg, kid, typ: 'JWT' }) + '.' + part({ aud: [AUD], email: 'Sam@Example.com', iss: 'https://' + TEAM, type: 'app', iat: now(), nbf: now(), exp: now() + 3600, ...claims });
  return body + '.' + sign('RSA-SHA256', Buffer.from(body), key).toString('base64url');
}

async function setup() {
  const env: Record<string, string> = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
  const cloudflare = { asked: [] as string[], keys: { k1: ours.publicKey } as Record<string, KeyObject>, down: false };
  const access = new Access(() => accessSetup(env, null), (async (url: string) => {
    cloudflare.asked.push(url);
    if (cloudflare.down) throw new Error('down');
    return Response.json({ keys: Object.entries(cloudflare.keys).map(([kid, key]) => ({ ...key.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' })) });
  }) as unknown as typeof fetch);
  const dir = mkdtempSync(join(tmpdir(), 'trip-access-')), store = openTripStore(join(dir, 'trips.sqlite')), events: string[] = [];
  const [log, warn] = [console.log, console.warn]; console.log = () => {}; console.warn = () => {};
  const auth = new Auth({ store, access, onAuthenticated: (user, _ip, event) => events.push(user.name + ' ' + event) });
  const app = createServer(createHandler({ tripStore: store, auth })).listen(0, '127.0.0.1');
  await new Promise(r => app.once('listening', r));
  const base = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const get = async (path: string, headers: Record<string, string> = {}) => await (await fetch(base + path, { headers })).json() as any;
  const signIn = async (jwt?: string) => { const r = await post('/api/auth/access', {}, jwt ? { 'cf-access-jwt-assertion': jwt } : {}); return { status: r.status, session: r.headers.getSetCookie().find(c => c.startsWith('trip_session='))?.split(';')[0] }; };
  const addAdmin = () => post('/api/auth/setup', { name: 'ada@example.com', newPassword: 'words-for-testing-' + now() });
  return { env, cloudflare, access, store, events, post, get, signIn, addAdmin, done: () => { console.log = log; console.warn = warn; app.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('someone Cloudflare Access let in is signed in to the account with their email', async () => {
  const t = await setup();
  try {
    const jwt = { 'cf-access-jwt-assertion': token() };
    assert.equal((await t.get('/api/auth/me', jwt)).access, null, 'the first admin makes a password first');
    assert.equal((await t.signIn(token())).status, 409);
    const admin = (await t.addAdmin()).headers.getSetCookie()[0].split(';')[0];
    assert.equal((await t.get('/api/auth/me', jwt)).access, 'sam@example.com');
    assert.deepEqual(await t.signIn(token()), { status: 403, session: undefined }, 'nobody in Trip has that email yet, and no account is made');
    assert.equal(t.store.listUsers().length, 1);

    t.store.createUser({ name: 'sam@example.com', email: 'sam@example.com', role: 'member' });
    const { status, session } = await t.signIn(token());
    assert.equal(status, 200);
    assert.equal((await t.get('/api/auth/me', { cookie: session! })).user.email, 'sam@example.com');
    assert.ok(t.events.includes('sam@example.com sign_in'));
    assert.deepEqual(t.cloudflare.asked, [`https://${TEAM}/cdn-cgi/access/certs`], 'the keys are kept');

    const seen = (await t.get('/api/admin/sso', { cookie: admin, ...jwt })).access;
    assert.deepEqual([seen.enabled, seen.problem, seen.visitor, !!seen.lastOkAt], [true, null, 'sam@example.com', true]);
    assert.match(seen.lastError.message, /no Trip account/);

    t.env.ACCESS_SIGNIN_DISABLE = 'true';
    assert.equal((await t.signIn(token())).status, 409, 'the switch turns it off');
    assert.equal((await t.get('/api/auth/me', jwt)).access, null);
    assert.equal((await t.get('/api/admin/sso', { cookie: admin })).access.problem, null, 'and it can be turned on again');
  } finally { t.done(); }
});

test('a request cannot sign in by claiming to be someone', async () => {
  const t = await setup();
  try {
    await t.addAdmin();
    t.store.createUser({ name: 'sam@example.com', email: 'sam@example.com', role: 'member' });
    const good = token(), [head, , signature] = good.split('.');
    const bad: Record<string, string | undefined> = {
      'no token': undefined,
      'not a token': 'sam@example.com',
      'signed by someone else': token({}, { key: stranger.privateKey }),
      'an email swapped in': [head, part({ ...JSON.parse(Buffer.from(good.split('.')[1], 'base64url').toString()), email: 'ada@example.com' }), signature].join('.'),
      'no signature': good.split('.').slice(0, 2).join('.') + '.',
      'alg none': token({}, { alg: 'none' }),
      'alg HS256': token({}, { alg: 'HS256' }),
      'an unknown key': token({}, { kid: 'k9' }),
      'another application': token({ aud: ['b2'.repeat(32)] }),
      'another team': token({ iss: 'https://other.cloudflareaccess.com' }),
      'expired': token({ exp: now() - 1 }),
      'no expiry': token({ exp: undefined }),
      'not valid yet': token({ nbf: now() + 600 }),
      'a service token, which is no person': token({ email: undefined, common_name: 'app.access' }),
    };
    for (const [why, jwt] of Object.entries(bad)) assert.deepEqual(await t.signIn(jwt), { status: 401, session: undefined }, why);
    const plain = await t.post('/api/auth/access', {}, { 'cf-access-authenticated-user-email': 'sam@example.com', cookie: 'CF_Authorization=' + good });
    assert.equal(plain.status, 401, 'only the signed header counts');
    assert.equal(t.cloudflare.asked.length, 1, 'bad tokens cannot make Trip ask Cloudflare over and over');
    assert.equal((await t.signIn(good)).status, 200);
  } finally { t.done(); }
});

test('new signing keys are picked up, and an unreachable Cloudflare lets nobody in', async t0 => {
  const t = await setup();
  try {
    await t.addAdmin();
    t.store.createUser({ name: 'sam@example.com', email: 'sam@example.com', role: 'member' });
    t0.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    t.cloudflare.down = true;
    assert.equal((await t.signIn(token())).status, 401);
    assert.match(t.access.lastError!.message, /could not be fetched/);
    t.cloudflare.down = false;
    t0.mock.timers.tick(61_000);
    assert.equal((await t.signIn(token())).status, 200);
    t.cloudflare.keys = { k2: stranger.publicKey };
    t0.mock.timers.tick(61_000);
    assert.equal((await t.signIn(token({}, { key: stranger.privateKey, kid: 'k2' }))).status, 200, 'after Cloudflare changes its key');
  } finally { t.done(); }
});

test('it is off, with a reason, until it can work', () => {
  const api = { TUNNEL_ENABLED: 'true', CLOUDFLARE_API_TOKEN: 'x', CLOUDFLARE_ACCOUNT_ID: 'y', ACCESS_TEAM_DOMAIN: 'team' };
  assert.equal(accessSetup({}, null).problem, 'team');
  assert.equal(accessSetup({ ACCESS_TEAM_DOMAIN: 'team' }, null).problem, 'aud');
  assert.equal(accessSetup({ ACCESS_TEAM_DOMAIN: 'team', ACCESS_AUD: 'short' }, null).problem, 'aud');
  assert.equal(accessSetup(api, AUD).problem, 'public', 'a public tunnel asks nobody who they are');
  assert.equal(accessSetup({ ...api, ACCESS_ALLOW: 'users' }, null).problem, 'tunnel');
  assert.deepEqual(accessSetup({ ...api, ACCESS_ALLOW: 'users' }, AUD), { off: false, config: { team: TEAM, aud: AUD } });
  for (const typed of ['team', 'Team.cloudflareaccess.com', 'https://team.cloudflareaccess.com/']) assert.equal(teamDomain(typed), TEAM);
  for (const typed of ['', 'evil.example.com', 'team.cloudflareaccess.com.evil.com', 'a b', 'x@team']) assert.equal(teamDomain(typed), undefined, typed);
});
