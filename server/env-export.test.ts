import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createHandler } from './app.ts';
import { Auth } from './auth.ts';
import { envLine, envVariables } from './env-export.ts';
import { createSecretBox, SETTINGS, SettingsService } from './settings.ts';
import { openTripStore } from './trips/store.ts';

// Built at run time so nothing credential-shaped sits in the source (GitGuardian).
const planted = () => ['planted', 'value', String(Date.now())].join('-');
const pw = (tag: string) => [tag, 'words', 'for', 'testing'].join('-');

async function setup(env: Record<string, string> = {}, authOptions: { disabled?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-env-export-'));
  const file = join(dir, 'trips.sqlite');
  const store = openTripStore(file);
  const settings = new SettingsService(store, env, createSecretBox({ APP_SECRET_KEY: 'k'.repeat(40) }, dir));
  const log = console.log; console.log = () => {};
  const auth = new Auth({ store, ...authOptions });
  console.log = log;
  const server = createServer(createHandler({ tripStore: store, auth, settings })).listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (path: string, init: { method?: string; body?: unknown; cookie?: string } = {}) => {
    const res = await fetch(base + path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: { 'content-type': 'application/json', ...(init.cookie ? { cookie: init.cookie } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, cookie: res.headers.get('set-cookie')?.split(';')[0], body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
  const quiet = async <T>(fn: () => Promise<T>) => { const l = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = l; } };
  const admin = async () => (await quiet(() => call('/api/auth/setup', { body: { name: 'ada@example.com', newPassword: pw('a') } }))).cookie!;
  // Moves every session's sign-in time back, as if the admin signed in a while ago.
  const age = (minutes: number) => {
    const db = new DatabaseSync(file);
    db.prepare('UPDATE sessions SET created_at = ?').run(new Date(Date.now() - minutes * 60_000).toISOString());
    db.close();
  };
  return { settings, call, quiet, admin, age, done: () => { server.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('every setting saved in the app goes in the file, so a lost data volume can be rebuilt from it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-env-all-'));
  const store = openTripStore(join(dir, 'trips.sqlite'));
  try {
    const settings = new SettingsService(store, {}, createSecretBox({ APP_SECRET_KEY: 'k'.repeat(32) }, dir));
    const valid: Record<string, string> = { APP_HOSTNAME: 'trip.example.com', APP_URL: 'https://trip.example.com', SMTP_PORT: '465', SMTP_SECURITY: 'ssl', SMTP_FROM: 'trip@example.com', ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', ACCESS_AUD: 'a1'.repeat(32), OAUTH_TRUST_EMAIL: 'true', ACCESS_ALLOW: 'users', TUNNEL_ENABLED: 'true', TURNSTILE_FAILURE_ACTION: 'block',
      CROWDSEC_FAILURE_ACTION: 'ban', CROWDSEC_TRUSTED_PROXIES: '172.18.0.2', RATE_LIMIT_PER_MINUTE: '120', BACKUP_INTERVAL_HOURS: '12', BACKUP_RETENTION_DAYS: '7', BACKUP_RUN_ON_START: 'false', AI_LOG: 'true' };
    const sample = (key: string, url: boolean) => url ? 'https://example.org' : key.endsWith('_DISABLE') ? 'true' : /^AI_.*_MODE$/.test(key) ? 'always' : valid[key] ?? 'value-' + key.length;
    settings.save(Object.fromEntries(SETTINGS.map(s => [s.key, sample(s.key, s.url)])));
    const exported = new Set(envVariables(settings).map(v => v.key));
    // APP_HOSTNAME_PREVIOUS is Trip's own record of the last hostname it set up, not a setting.
    assert.deepEqual(SETTINGS.map(s => s.key).filter(k => !exported.has(k)), ['APP_HOSTNAME_PREVIOUS']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('values that could be misread are quoted', () => {
  assert.equal(envLine('A', 'plain-value'), 'A=plain-value');
  assert.equal(envLine('A', 'two words'), 'A="two words"');
  assert.equal(envLine('A', 'has#hash'), 'A="has#hash"');
  assert.equal(envLine('A', 'say "hi" $HOME'), 'A="say \\"hi\\" \\$HOME"');
});

test('the list shows each variable and its status, and never a secret value', async () => {
  const secret = planted();
  const { settings, call, admin, done } = await setup({ OSRM_BASE_URL: 'https://router.example.org', NOMINATIM_BASE_URL: 'https://geo.example.org', AUTH_DISABLE: 'false', TURNSTILE_SECRET_KEY: secret, CLOUDFLARE_API_TOKEN: planted(), APP_SECRET_KEY: planted() });
  try {
    settings.save({ AI_API_KEY: secret, AI_BASE_URL: 'https://ai.example.org', PROVIDER_USER_AGENT: 'trip-test' });
    const res = await call('/api/admin/env', { cookie: await admin() });
    assert.equal(res.status, 200);
    const byKey = Object.fromEntries(res.body.variables.map((v: { key: string }) => [v.key, v]));
    assert.equal(byKey.OSRM_BASE_URL.status, 'env-only');
    assert.equal(byKey.OSRM_BASE_URL.value, 'https://router.example.org');
    assert.equal(byKey.AI_BASE_URL.status, 'app-only');
    assert.equal(byKey.AUTH_DISABLE.status, 'env-only');
    assert.deepEqual([byKey.AI_API_KEY.secret, byKey.AI_API_KEY.value], [true, undefined]);
    assert.deepEqual([byKey.TURNSTILE_SECRET_KEY.secret, byKey.TURNSTILE_SECRET_KEY.value], [true, undefined]);
    assert.deepEqual([byKey.CLOUDFLARE_API_TOKEN.secret, byKey.CLOUDFLARE_API_TOKEN.value], [true, undefined], 'the Cloudflare token is exported, but never shown');
    assert.equal(byKey.APP_SECRET_KEY, undefined);
    assert.ok(!JSON.stringify(res.body).includes(secret), 'no secret value in the response');
    assert.equal(res.body.enabled, false, 'off until an admin turns it on');
  } finally { done(); }
});

test('only admins see it: members and signed-out visitors are refused', async () => {
  const { call, quiet, admin, done } = await setup();
  try {
    const adminCookie = await admin();
    const added = await quiet(() => call('/api/admin/users', { body: { name: 'bob@example.com', role: 'member' }, cookie: adminCookie }));
    const claimed = await quiet(() => call('/api/auth/claim', { body: { name: 'bob@example.com', setupCode: added.body.setupCode, newPassword: pw('b') } }));
    for (const path of ['/api/admin/env', '/api/admin/env/download']) {
      assert.equal((await call(path, { cookie: claimed.cookie })).status, 403, `member: ${path}`);
      assert.equal((await call(path)).status, 401, `signed out: ${path}`);
    }
    assert.equal((await call('/api/admin/env/export', { method: 'PUT', body: { enabled: true }, cookie: claimed.cookie })).status, 403);
  } finally { done(); }
});

test('turning it on needs a sign-in in the last 5 minutes; the file has the secrets and locks itself off', async () => {
  const secret = planted();
  const { settings, call, admin, age, done } = await setup({ OSRM_BASE_URL: 'https://router.example.org' });
  try {
    settings.save({ AI_BASE_URL: 'https://ai.example.org', AI_MODEL: 'model with space' });
    settings.save({ AI_API_KEY: secret });
    const cfToken = planted();
    settings.save({ CLOUDFLARE_ACCOUNT_ID: 'account-123', CLOUDFLARE_API_TOKEN: cfToken });
    const cookie = await admin();
    assert.equal((await call('/api/admin/env/download', { cookie })).status, 403, 'off by default');
    age(6);
    const stale = await call('/api/admin/env/export', { method: 'PUT', body: { enabled: true }, cookie });
    assert.equal(stale.status, 400);
    assert.match(stale.body.error, /sign in again/);
    age(1);
    assert.equal((await call('/api/admin/env/export', { method: 'PUT', body: { enabled: true }, cookie })).status, 200);
    const file = await call('/api/admin/env/download', { cookie });
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-disposition') ?? '', /attachment; filename="trip.env"/);
    assert.equal(file.headers.get('cache-control'), 'no-store');
    const lines = (file.body as string).split('\n');
    assert.ok(lines.includes('ALLOW_ENV_EXPORT=false'));
    assert.ok(lines.includes(`AI_API_KEY=${secret}`), 'secrets are in the download');
    assert.ok(lines.includes('AI_MODEL="model with space"'));
    assert.ok(lines.includes('OSRM_BASE_URL=https://router.example.org'));
    assert.ok(!lines.some(l => l.startsWith('APP_SECRET_KEY')));
    assert.ok(lines.includes(`CLOUDFLARE_API_TOKEN=${cfToken}`) && lines.includes('CLOUDFLARE_ACCOUNT_ID=account-123'), 'the Cloudflare setup moves with the file');
    assert.equal((await call('/api/admin/env/download', { cookie })).status, 403, 'one download each time it is turned on');
    assert.equal((await call('/api/admin/env', { cookie })).body.enabled, false);
  } finally { done(); }
});

test('ALLOW_ENV_EXPORT=false locks it off, and so does sign-in being turned off', async () => {
  const locked = await setup({ ALLOW_ENV_EXPORT: 'false' });
  try {
    const cookie = await locked.admin();
    locked.settings.setEnvExport(true);
    assert.equal((await locked.call('/api/admin/env', { cookie })).body.lockedOff, true);
    assert.equal((await locked.call('/api/admin/env/export', { method: 'PUT', body: { enabled: true }, cookie })).status, 400);
    assert.equal((await locked.call('/api/admin/env/download', { cookie })).status, 403);
  } finally { locked.done(); }
  const open = await setup({}, { disabled: true });
  try {
    open.settings.setEnvExport(true);
    assert.equal((await open.call('/api/admin/env/download')).status, 403, 'no download while anyone is an admin');
    assert.equal((await open.call('/api/admin/env/export', { method: 'PUT', body: { enabled: true } })).status, 400);
  } finally { open.done(); }
});
