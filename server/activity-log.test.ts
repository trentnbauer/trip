import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Auth } from './auth.ts';
import { createHandler } from './app.ts';
import { openActivityLogStore } from './activity-log.ts';

test('stores and returns a bounded, newest-first activity feed', t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-activity-'));
  const store = openActivityLogStore(join(directory, 'trip.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const first = store.record({ type: 'sign_in', actorId: 'user-1', actorName: 'Admin', ip: '192.0.2.10', summary: 'Admin signed in', createdAt: '2026-12-21T00:00:00.000Z' });
  const second = store.record({ type: 'settings_changed', actorName: 'Admin', summary: 'Changed settings: AI_MODEL', metadata: { keys: ['AI_MODEL'] }, createdAt: '2026-12-21T00:00:01.000Z' });
  assert.equal(store.list(1)[0].id, second.id);
  assert.equal(store.list(100).length, 2);
  assert.equal(store.list(100)[1].id, first.id);
  assert.deepEqual(store.list(100)[1], first);
  assert.deepEqual(store.list(100)[0].metadata, { keys: ['AI_MODEL'] });
  assert.throws(() => store.record({ type: 'sign_in', summary: ' '.repeat(2) }), /between 1 and 240/);
});

test('activity API requires an administrator and validates the limit', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-activity-api-'));
  const store = openActivityLogStore(join(directory, 'trip.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  store.record({ type: 'sign_in', actorName: 'Admin', summary: 'Admin signed in' });
  let role: 'admin' | 'member' = 'member';
  const auth = {
    disabled: false,
    handle: async () => false,
    userFor: () => ({ id: 'test-user', name: 'Test user', role }),
  } as unknown as Auth;
  const server = createServer(createHandler({ auth, activityLog: store }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const base = 'http://127.0.0.1:' + address.port;

  assert.equal((await fetch(base + '/api/admin/activity')).status, 403);
  role = 'admin';
  const response = await fetch(base + '/api/admin/activity?limit=10');
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { events: unknown[] }).events.length, 1);
  assert.equal((await fetch(base + '/api/admin/activity?limit=101')).status, 400);
});

test('cuts a summary that is too long instead of losing the event', () => {
  const store = openActivityLogStore(':memory:');
  try {
    store.record({ type: 'settings_changed', summary: 'Updated settings: ' + 'KEY, '.repeat(100) });
    assert.equal(store.list()[0].summary.length, 240);
  } finally { store.close(); }
});
