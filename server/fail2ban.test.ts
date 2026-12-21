import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
