import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from './app.ts';
import { Auth } from './auth.ts';
import { landing, Oidc, oidcConfig, safeIssuer } from './oidc.ts';
import { createSecretBox, SettingsService } from './settings.ts';
import { openTripStore } from './trips/store.ts';

const made = () => randomBytes(12).toString('hex'); // nothing credential-shaped in the source

/** Trip with one admin, one member and a stand-in provider. docker/sso/test.sh does this against a real one. */
async function setup() {
  const provider = { account: { email: 'Sam@Example.com', email_verified: true } as Record<string, unknown>, issuer: '', tokenStatus: 200, exchanged: [] as URLSearchParams[], challenge: '' };
  const idp = createServer(async (req, res) => {
    const reply = (body: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/.well-known/openid-configuration') return reply({ issuer: provider.issuer, authorization_endpoint: at + '/auth?x=1', token_endpoint: at + '/token', userinfo_endpoint: at + '/me' });
    if (req.url === '/token') {
      let body = ''; for await (const chunk of req) body += chunk;
      const form = new URLSearchParams(body); provider.exchanged.push(form);
      const proven = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === provider.challenge;
      return provider.tokenStatus === 200 && proven && form.get('client_secret') === secret ? reply({ access_token: token }) : reply({ error: 'invalid_grant' }, 400);
    }
    if (req.url === '/me' && req.headers.authorization === 'Bearer ' + token) return reply(provider.account);
    return reply({}, 404);
  }).listen(0, '127.0.0.1');
  await new Promise(r => idp.once('listening', r));
  const at = `http://127.0.0.1:${(idp.address() as { port: number }).port}`, secret = made(), token = made();
  provider.issuer = at;
  const env: Record<string, string> = { OAUTH_ISSUER: at + '/', OAUTH_CLIENT_ID: 'trip', OAUTH_CLIENT_SECRET: secret, OAUTH_NAME: 'Home' };
  const dir = mkdtempSync(join(tmpdir(), 'trip-oidc-')), store = openTripStore(join(dir, 'trips.sqlite'));
  const oidc = new Oidc(() => oidcConfig(env)), events: string[] = [];
  const [log, warn] = [console.log, console.warn]; console.log = () => {}; console.warn = () => {};
  const auth = new Auth({ store, oidc, onAuthenticated: (user, _ip, event) => events.push(user.name + ' ' + event) });
  const app = createServer(createHandler({ tripStore: store, auth })).listen(0, '127.0.0.1');
  await new Promise(r => app.once('listening', r));
  const base = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  /** What the browser does: ask Trip, go to the provider, come back. */
  const start = async (to: unknown = '/', origin = 'https://trip.example.com') => {
    const response = await post('/api/auth/sso', { to }, { origin });
    const { url } = await response.json() as { url: string }, sent = new URL(url);
    provider.challenge = sent.searchParams.get('code_challenge')!;
    return { sent, cookie: response.headers.get('set-cookie')! };
  };
  const back = async (query: string, cookie = '') => {
    const response = await fetch(base + '/api/auth/sso/callback?' + query, { redirect: 'manual', headers: { cookie: cookie.split(';')[0] } });
    return { status: response.status, location: response.headers.get('location'), secure: response.headers.getSetCookie().some(c => c.startsWith('trip_session=') && c.endsWith('; Secure')), session: response.headers.getSetCookie().find(c => c.startsWith('trip_session='))?.split(';')[0] };
  };
  const signIn = async (to?: unknown) => { const { sent, cookie } = await start(to); return back('code=c&state=' + sent.searchParams.get('state'), cookie); };
  return { provider, env, store, oidc, events, base, post, start, back, signIn, done: () => { console.log = log; console.warn = warn; app.close(); idp.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const admin = { name: 'ada@example.com', newPassword: 'words-for-testing-' + made() };

test('signs in the person whose email the provider vouches for, and returns them to the page they opened', async () => {
  const t = await setup();
  try {
    const me = async (cookie = '') => await (await fetch(t.base + '/api/auth/me', { headers: { cookie } })).json() as { user: { email: string } | null; sso: string | null };
    assert.equal((await me()).sso, null, 'the first admin makes a password first');
    assert.equal((await t.post('/api/auth/sso', {}, { origin: 'https://trip.example.com' })).status, 409);
    await t.post('/api/auth/setup', admin);
    t.store.createUser({ name: 'sam@example.com', email: 'sam@example.com', role: 'member' });
    assert.equal((await me()).sso, 'Home');

    const { sent, cookie } = await t.start('/journal?car=v1');
    assert.equal(sent.searchParams.get('redirect_uri'), 'https://trip.example.com/api/auth/sso/callback');
    assert.equal(sent.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(sent.searchParams.get('x'), '1', "the provider's own query stays");
    assert.match(cookie, /HttpOnly; SameSite=Lax; Max-Age=600; Secure/);
    const state = sent.searchParams.get('state')!;
    const result = await t.back('code=abc&state=' + state, cookie);
    assert.deepEqual([result.status, result.location], [302, '/journal?car=v1']);
    assert.equal(result.secure, true, 'the sign-in started on an https address');
    assert.equal((await me(result.session)).user?.email, 'sam@example.com');
    assert.equal(t.provider.exchanged[0].get('code'), 'abc');
    assert.ok(t.events.includes('sam@example.com sign_in'));
    assert.ok(t.oidc.lastOkAt);

    const again = await t.back('code=abc&state=' + state, cookie);
    assert.deepEqual([again.location, again.session], ['/?sso=expired', undefined], 'an answer works once');
  } finally { t.done(); }
});

test('refuses anyone it should not let in, and says why', async () => {
  const t = await setup();
  try {
    await t.post('/api/auth/setup', admin);
    const refused = async (code: string, result: Promise<{ location: string | null; session?: string }>) => { const r = await result; assert.deepEqual([r.location, r.session], ['/?sso=' + code, undefined]); };
    await refused('unknown', t.signIn());
    t.store.createUser({ name: 'sam@example.com', email: 'sam@example.com', role: 'member' });

    t.provider.account = { email: 'sam@example.com' };
    await refused('unverified', t.signIn());
    t.env.OAUTH_TRUST_EMAIL = 'true';
    assert.ok((await t.signIn()).session, 'the admin chose to trust it');
    t.provider.account = { email: 'sam@example.com', email_verified: false };
    await refused('unverified', t.signIn()); // said to be unverified, so never trusted
    t.provider.account = { sub: '1' };
    await refused('no-email', t.signIn());
    t.provider.account = { email: 'sam@example.com', email_verified: true };

    const one = await t.start();
    const state = 'code=c&state=' + one.sent.searchParams.get('state');
    await refused('expired', t.back(state)); // a link sent to someone else: no cookie
    await refused('expired', t.back(state, 'trip_sso=other'));
    await refused('refused', t.back('error=access_denied&state=' + one.sent.searchParams.get('state'), one.cookie));
    t.provider.tokenStatus = 500;
    await refused('failed', t.signIn());
    const lost = await t.signIn('/journal?car=v1');
    assert.equal(lost.location, '/journal?car=v1&sso=failed', 'signing in with a password still opens the journal');
    assert.ok(!JSON.stringify(t.oidc.lastError).includes(t.env.OAUTH_CLIENT_SECRET));
    t.provider.tokenStatus = 200;

    // An account whose old sign-in name is this email, but whose email has changed, is not theirs.
    t.provider.account = { email: 'old@example.com', email_verified: true };
    t.store.createUser({ name: 'old@example.com', email: 'new@example.com', role: 'member' });
    await refused('unknown', t.signIn());

    const two = await t.start();
    t.env.OAUTH_CLIENT_ID = 'changed';
    await refused('expired', t.back('code=c&state=' + two.sent.searchParams.get('state'), two.cookie));
    t.env.OAUTH_CLIENT_SECRET = '';
    assert.equal((await t.post('/api/auth/sso', {}, { origin: 'https://trip.example.com' })).status, 409);
  } finally { t.done(); }
});

test('a provider that names another issuer is not used, and passwords keep working', async () => {
  const t = await setup();
  try {
    await t.post('/api/auth/setup', admin);
    t.provider.issuer = 'https://other.example.com';
    assert.equal((await t.post('/api/auth/sso', {}, { origin: 'https://trip.example.com' })).status, 503);
    assert.match(t.oidc.lastError!.message, /different issuer/);
    assert.equal((await t.post('/api/auth/login', { name: admin.name, password: admin.newPassword })).status, 200);
    assert.equal((await t.post('/api/auth/sso', {})).status, 400, 'no Origin header: not a browser on this page');
  } finally { t.done(); }
});

test('only lands on its own pages', () => {
  for (const page of ['/journal?car=a%20b', '/trips/k7m2x9qd/drive', '/admin/ai', '/settings']) assert.equal(landing(page), page);
  for (const bad of ['https://evil.example', '//evil.example/journal', '/\\evil.example/journal', '/api/auth/logout', '/shared/abc', 'javascript:alert(1)', '', null, {}]) assert.equal(landing(bad), '/', String(bad));
});

test('the issuer must be https, and a new one drops the saved client secret', () => {
  assert.ok(safeIssuer('https://auth.example.com/app/') && safeIssuer('http://127.0.0.1:5556/dex'));
  assert.ok(!safeIssuer('http://auth.example.com') && !safeIssuer('http://localhost.evil.example'));
  const saved: Record<string, string> = {}, dir = mkdtempSync(join(tmpdir(), 'trip-oidc-box-'));
  try {
    const service = new SettingsService({ listAppSettings: () => ({ ...saved }), saveAppSettings: values => { for (const [k, v] of Object.entries(values)) if (v === null) delete saved[k]; else saved[k] = v; } }, {}, createSecretBox({ APP_SECRET_KEY: made() + made() }, dir));
    assert.throws(() => service.save({ OAUTH_ISSUER: 'http://auth.example.com' }), /https/);
    const secret = made();
    service.save({ OAUTH_CLIENT_SECRET: secret }); service.save({ OAUTH_CLIENT_ID: 'trip' }); service.save({ OAUTH_ISSUER: 'https://auth.example.com' });
    assert.equal(oidcConfig(service.effective())?.clientSecret, secret);
    assert.ok(!JSON.stringify([saved, service.views()]).includes(secret));
    service.save({ OAUTH_ISSUER: 'https://other.example.com' });
    assert.equal(oidcConfig(service.effective()), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
