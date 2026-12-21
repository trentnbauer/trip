import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fail2ban } from './fail2ban.ts';

test('writes only auth failure timestamps and IPs for Fail2Ban to consume', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-fail2ban-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f2b = fail2ban(dir);
  f2b.failure('203.0.113.9');
  const line = readFileSync(join(dir, 'log', 'auth.log'), 'utf8').trim();
  assert.match(line, /^\d+ trip_auth_failed 203\.0\.113\.9$/);
  f2b.failure('127.0.0.1');
  assert.equal(readFileSync(join(dir, 'log', 'auth.log'), 'utf8').trim().split(String.fromCharCode(10)).length, 1);
});

test('honours an unexpired ban marker and ignores expired markers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-fail2ban-ban-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'bans'));
  const f2b = fail2ban(dir);
  writeFileSync(join(dir, 'bans', '203.0.113.9'), `${Date.now() / 1000 + 60} auth`);
  assert.equal(await f2b.blocked('203.0.113.9'), true);
  writeFileSync(join(dir, 'bans', '203.0.113.10'), `${Date.now() / 1000 - 60} auth`);
  assert.equal(await f2b.blocked('203.0.113.10'), false);
  assert.equal(await f2b.blocked('127.0.0.1'), false);
});

test('lists active Fail2Ban markers and validates activity entries', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-fail2ban-admin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'bans'));
  writeFileSync(join(dir, 'bans', '203.0.113.9'), `${Date.now() / 1000 + 60} auth`);
  writeFileSync(join(dir, 'bans', 'activity.jsonl'), JSON.stringify({
    id: '0123456789abcdef0123456789abcdef',
    at: new Date().toISOString(), action: 'ban', ip: '203.0.113.9', reason: 'auth',
  }) + String.fromCharCode(10) + '{broken json}' + String.fromCharCode(10) + 'null');
  const f2b = fail2ban(dir);
  assert.equal((await f2b.list()).length, 1);
  assert.deepEqual((await f2b.activity()).map(item => [item.action, item.ip]), [['ban', '203.0.113.9']]);
  const eventLog = join(dir, 'log', 'auth.log');
  mkdirSync(join(dir, 'log'));
  writeFileSync(eventLog, `${Math.floor(Date.now() / 1000)} trip_auth_failed 203.0.113.10`);
  assert.equal((await f2b.lastEvent())?.ip, '203.0.113.10');
});

test('Fail2Ban health is based on a recent sidecar heartbeat', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-fail2ban-health-'));
  try {
    const f2b = fail2ban(dir);
    assert.equal(f2b.healthy(), false);
    writeFileSync(join(dir, 'healthcheck'), 'ok');
    assert.equal(f2b.healthy(), true);
    utimesSync(join(dir, 'healthcheck'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    assert.equal(f2b.healthy(), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
