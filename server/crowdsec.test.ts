import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crowdsec, proxyList } from './crowdsec.ts';

const config = (overrides: Record<string, unknown> = {}) => ({
  enabled: true, lapiUrl: 'http://crowdsec:8080', key: 'bouncer', machineId: '', machinePass: '',
  trustedProxies: '', logFile: '', failureAction: 'pass' as const, ...overrides,
});

test('only exact trusted proxy addresses can supply the client IP', () => {
  let c = config();
  const cs = crowdsec(() => c);
  const request = (peer: string, forwarded: string) => ({ socket: { remoteAddress: peer }, headers: { 'x-forwarded-for': forwarded } });
  assert.equal(cs.ipOf(request('10.0.0.2', '203.0.113.5')), '10.0.0.2');
  c = config({ trustedProxies: '10.0.0.2, ::1' });
  assert.equal(cs.ipOf(request('10.0.0.2', '198.51.100.4')), '198.51.100.4');
  assert.equal(cs.ipOf(request('10.0.0.3', '198.51.100.4')), '10.0.0.3');
  assert.deepEqual(proxyList('10.0.0.2, invalid ::1'), ['10.0.0.2', '::1']);
});

test('enforces live ban decisions and follows the configured outage action', async () => {
  let c = config(), down = false;
  const calls: string[] = [];
  const request = async (url: URL | RequestInfo) => {
    calls.push(String(url));
    if (down) throw new Error('connection refused');
    return { ok: true, json: async () => [{ type: 'ban' }] } as Response;
  };
  const cs = crowdsec(() => c, request as typeof fetch);
  assert.equal(await cs.decision('203.0.113.9'), true);
  assert.equal(calls.length, 1);
  c = config({ enabled: false });
  assert.equal(await cs.decision('203.0.113.10'), false);
  c = config(); down = true;
  const warn = console.warn; console.warn = () => {};
  assert.equal(await cs.decision('203.0.113.11'), false);
  c = config({ failureAction: 'ban' });
  assert.equal(await cs.decision('203.0.113.12'), true);
  console.warn = warn;
});

test('writes CrowdSec-compatible JSON auth events to the shared log', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-crowdsec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'auth.log');
  const cs = crowdsec(() => config({ logFile: file }));
  cs.event('203.0.113.9', 'trip_auth_failed');
  const event = JSON.parse(readFileSync(file, 'utf8').trim());
  assert.deepEqual([event.type, event.source_ip], ['trip_auth_failed', '203.0.113.9']);
  assert.ok(Number.isFinite(Date.parse(event.timestamp)));
});

test('uses CF-Connecting-IP only when the request comes from Trip cloudflared on loopback', () => {
  const request = (peer: string, visitor: string) => ({ socket: { remoteAddress: peer }, headers: { 'cf-connecting-ip': visitor } });
  const localTunnel = crowdsec(() => config({ tunnel: true }));
  assert.equal(localTunnel.ipOf(request('127.0.0.1', '203.0.113.7')), '203.0.113.7');
  assert.equal(localTunnel.ipOf(request('::ffff:127.0.0.1', '2001:db8::7')), '2001:db8::7');
  assert.equal(localTunnel.ipOf(request('10.0.0.8', '203.0.113.7')), '10.0.0.8');
  const noTunnel = crowdsec(() => config({ tunnel: false }));
  assert.equal(noTunnel.ipOf(request('127.0.0.1', '203.0.113.7')), '127.0.0.1');
});


test('returns a bounded newest-first feed of valid local auth events', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-crowdsec-activity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'auth.log');
  const cs = crowdsec(() => config({ logFile: file }));
  cs.event('203.0.113.9', 'trip_auth_failed');
  cs.event('198.51.100.4', 'trip_auth_failed');
  const feed = cs.activity();
  assert.equal(feed.length, 2);
  assert.deepEqual(feed.map(item => item.ip), ['198.51.100.4', '203.0.113.9']);
  assert.ok(feed.every(item => item.type === 'trip_auth_failed' && Number.isFinite(Date.parse(item.at))));
});
