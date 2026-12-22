import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from './app.ts';
import { Auth } from './auth.ts';
import { accessList, TunnelManager } from './tunnel.ts';
import { openTripStore } from './trips/store.ts';

const pw = (tag: string) => [tag, 'words', 'for', 'testing'].join('-');

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'trip-profile-'));
  const store = openTripStore(join(dir, 'trips.sqlite'));
  const changes: Array<[string, string]> = [];
  const log = console.log; console.log = () => {};
  const auth = new Auth({ store, onEmailChange: (add, drop) => changes.push([add, drop]) });
  console.log = log;
  const server = createServer(createHandler({ tripStore: store, auth })).listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (path: string, method = 'GET', body?: unknown, cookie?: string) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: res.status === 204 ? null : await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  return { call, changes, done: () => { server.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('accounts keep an email and a display name; admin email changes are passed on for Cloudflare Access', async () => {
  const { call, changes, done } = await setup();
  try {
    const admin = await call('/api/auth/setup', 'POST', { name: 'ada@example.com', displayName: 'Ada L', email: 'Ada@Example.com', newPassword: pw('a') });
    assert.equal(admin.status, 201);
    assert.deepEqual([admin.body.user.displayName, admin.body.user.email], ['Ada L', 'ada@example.com']);
    const c = admin.cookie!;
    const bob = (await call('/api/admin/users', 'POST', { name: 'bob@example.com', email: 'bob@example.com', displayName: 'Bob' }, c)).body.user;
    assert.deepEqual(changes.pop(), ['bob@example.com', '']);
    assert.equal((await call('/api/admin/users', 'POST', { name: 'bobby@example.com', email: 'BOB@example.com' }, c)).status, 409, 'one email per person');
    assert.equal((await call('/api/admin/users', 'POST', { name: 'eve', email: 'not an email' }, c)).status, 400);
    await call('/api/admin/users/' + bob.id, 'PATCH', { email: 'robert@example.com' }, c);
    assert.deepEqual(changes.pop(), ['robert@example.com', 'bob@example.com']);
    await call('/api/admin/users/' + bob.id, 'PATCH', { displayName: 'Robert' }, c);
    assert.equal(changes.length, 0, 'a name change leaves Access alone');
    assert.equal((await call('/api/me/profile', 'PATCH', { displayName: '' }, c)).body.user.displayName, undefined, 'blank clears it');
    await call('/api/admin/users/' + bob.id, 'DELETE', undefined, c);
    assert.deepEqual(changes.pop(), ['', 'robert@example.com']);
  } finally { done(); }
});

test('members set their own display name but not their email', async () => {
  const { call, done } = await setup();
  try {
    const c = (await call('/api/auth/setup', 'POST', { name: 'ada@example.com', newPassword: pw('a') })).cookie!;
    const { setupCode } = (await call('/api/admin/users', 'POST', { name: 'mia@example.com' }, c)).body;
    const m = (await call('/api/auth/claim', 'POST', { name: 'mia@example.com', setupCode, newPassword: pw('m') })).cookie!;
    assert.equal((await call('/api/me/profile', 'PATCH', { displayName: 'Mia R' }, m)).body.user.displayName, 'Mia R');
    assert.equal((await call('/api/me/profile', 'PATCH', { email: 'outsider@example.com' }, m)).status, 403, 'an email can let someone through Cloudflare Access');
    assert.equal((await call('/api/me/profile', 'PATCH', { role: 'admin' }, m)).status, 400);
  } finally { done(); }
});

test('Cloudflare Access lets in Trip’s users, or is public', () => {
  assert.equal(accessList('users', ['Ada@Example.com', undefined, 'bob@example.com', 'ada@example.com']), 'ada@example.com\nbob@example.com');
  assert.equal(accessList('public', ['ada@example.com']), '');
  assert.equal(accessList(undefined, ['ada@example.com']), '', 'public until an admin chooses users');
});

test('users mode with nobody to let in fails instead of going public', async () => {
  const tunnel = new TunnelManager(() => ({ TUNNEL_ENABLED: 'true', CLOUDFLARE_API_TOKEN: 'x', CLOUDFLARE_ACCOUNT_ID: 'acct', APP_HOSTNAME: 'trip.example.com', ACCESS_ALLOW: 'users', ACCESS_EMAILS: '' }));
  await tunnel.sync();
  assert.match(String(tunnel.status().setupError), /nobody to let in/);
});
