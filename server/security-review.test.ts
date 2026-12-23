// The whole-app security review (plan.md, Phase 1) as tests: every API path the web app calls needs sign-in,
// admin paths need an admin, crafted bodies never cause a 500, and every answer carries the security headers.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler, SECURITY_HEADERS } from './app.ts';
import { Auth } from './auth.ts';
import { openTripStore } from './trips/store.ts';

const pw = (tag: string) => [tag, 'review', 'words', 'here'].join('-');
const appPaths = () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const paths = new Set([...app.matchAll(/'(\/api\/[a-zA-Z/-]*)'/g)].map(m => m[1].endsWith('/') ? m[1] + 'x' : m[1]));
  for (const tripPath of ['days', 'stops', 'photos', 'journal', 'costs', 'checklist', 'ideas', 'lifecycle', 'revisions', 'share-link', 'fuel-estimate', 'road-alerts', 'route-legs', 'track']) paths.add('/api/trips/x/' + tripPath);
  return [...paths].filter(p => !p.startsWith('/api/auth/'));
};

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'trip-review-'));
  const store = openTripStore(join(dir, 'trips.sqlite'));
  const log = console.log; console.log = () => {};
  const auth = new Auth({ store });
  console.log = log;
  const server = createServer(createHandler({ tripStore: store, auth })).listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (path: string, init: { method?: string; body?: string; cookie?: string } = {}) => {
    const res = await fetch(base + path, { method: init.method ?? 'GET', body: init.body, headers: { 'content-type': 'application/json', ...(init.cookie ? { cookie: init.cookie } : {}) } });
    await res.arrayBuffer();
    return res;
  };
  const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0] ?? '';
  const json = (body: unknown) => JSON.stringify(body);
  const admin = cookieOf(await call('/api/auth/setup', { method: 'POST', body: json({ name: 'ada@example.com', newPassword: pw('a') }) }));
  const made = await fetch(base + '/api/admin/users', { method: 'POST', headers: { 'content-type': 'application/json', cookie: admin }, body: json({ name: 'bob@example.com', role: 'member' }) }).then(r => r.json());
  const member = cookieOf(await call('/api/auth/claim', { method: 'POST', body: json({ name: 'bob@example.com', setupCode: made.setupCode, newPassword: pw('b') }) }));
  return { call, admin, member, done: () => { server.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('every API path the app calls needs sign-in, and admin paths need an admin', async () => {
  const { call, member, done } = await setup();
  try {
    const paths = appPaths();
    assert.ok(paths.length > 20, 'found the app\'s API paths');
    for (const path of paths) for (const method of ['GET', 'POST']) {
      assert.equal((await call(path, { method, body: method === 'POST' ? '{}' : undefined })).status, 401, `${method} ${path} without sign-in`);
    }
    for (const path of paths.filter(p => p.startsWith('/api/admin/'))) {
      assert.equal((await call(path, { cookie: member })).status, 403, `GET ${path} as a member`);
    }
  } finally { done(); }
});

test('only the fixed public routes answer without sign-in', async () => {
  const { call, done } = await setup();
  try {
    for (const path of ['/healthz', '/', '/app.js', '/styles.css', '/api/auth/me']) assert.equal((await call(path)).status, 200, path);
    assert.equal((await call('/shared/' + 'x'.repeat(43))).status, 404, 'a wrong read-only link is just not found');
  } finally { done(); }
});

test('crafted request bodies never make the server fail with a 500', async () => {
  const { call, admin, done } = await setup();
  try {
    const bodies = ['', 'null', '[]', '"x"', '{"__proto__":{"admin":true}}', '{"name":' + '9'.repeat(400) + '}', '{"startDate":"2027-02-31","name":{}}', '{'.repeat(2000), 'not json'];
    for (const path of appPaths()) for (const method of ['POST', 'PUT', 'PATCH'] as const) for (const body of bodies) {
      const status = (await call(path, { method, body, cookie: admin })).status;
      assert.notEqual(status, 500, `${method} ${path} with ${body.slice(0, 30)} answered ${status}`);
    }
  } finally { done(); }
});

test('every answer carries the security headers, and the page can only run its own scripts', async () => {
  const { call, done } = await setup();
  try {
    for (const path of ['/', '/api/trips', '/healthz', '/nothing-here']) {
      const res = await call(path);
      for (const name of ['x-content-type-options', 'referrer-policy', 'x-frame-options', 'content-security-policy']) assert.ok(res.headers.get(name), `${name} on ${path}`);
    }
    const csp = SECURITY_HEADERS['content-security-policy'];
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /script-src 'self' [^;]*'sha256-/, 'the inline theme script is allowed by hash, not unsafe-inline');
    assert.doesNotMatch(csp.split(';').find(d => d.trim().startsWith('script-src'))!, /unsafe-inline/);
    assert.doesNotMatch(csp, /unpkg\.com(?!\/maplibre-gl@)/, 'unpkg.com serves anyone\'s code, so only the map library is allowed');
  } finally { done(); }
});

test('each security integration has a way back in that wins over its settings', async () => {
  const { securityIntegrations } = await import('./env.ts');
  const key = ['bouncer', 'value', 'x'].join('-');
  const on = { CROWDSEC_LAPI_URL: 'http://crowdsec:8080', BOUNCER_KEY_trip: key, FAIL2BAN_DIR: '/fail2ban', TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: key };
  assert.deepEqual(securityIntegrations(on), { crowdsec: true, fail2ban: true, turnstileSiteKey: 'site', turnstileSecret: key });
  assert.deepEqual(securityIntegrations({ ...on, CROWDSEC_DISABLE: 'true', FAIL2BAN_DISABLE: 'TRUE', TURNSTILE_DISABLE: ' true ' }), { crowdsec: false, fail2ban: false, turnstileSiteKey: '', turnstileSecret: '' });
});
