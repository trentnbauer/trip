import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { handleSecurityAdminApi, type SecurityAdminService } from './security-api.ts';

function serverFor(service: SecurityAdminService, onActivity?: Parameters<typeof handleSecurityAdminApi>[3]) {
  return createServer((req, res) => {
    void handleSecurityAdminApi(req, res, service, onActivity).then(handled => {
      if (!handled && !res.headersSent) res.writeHead(404).end();
    });
  });
}

test('exposes provider status and Fail2Ban activity through the Admin API', async t => {
  const service: SecurityAdminService = {
    status: async () => ({ provider: 'fail2ban', enabled: true }),
    test: async () => ({ provider: 'fail2ban', logExists: true }),
    decisions: async () => [],
    add: async () => {},
    remove: async () => {},
    fail2banBans: async () => [{ ip: '203.0.113.9' }],
    fail2banActivity: async () => [{ action: 'ban', ip: '203.0.113.9' }],
    activity: async () => [{ type: 'trip_auth_failed', ip: '203.0.113.9', at: '2027-01-01T00:00:00.000Z' }],
    health: async () => ({ provider: 'fail2ban', enabled: true, healthy: true, activeBans: 1 }),
  };
  const server = serverFor(service); server.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const origin = `http://127.0.0.1:${address.port}`;
  assert.deepEqual(await (await fetch(origin + '/api/admin/security/status')).json(), { provider: 'fail2ban', enabled: true });
  assert.deepEqual(await (await fetch(origin + '/api/admin/security/fail2ban/bans')).json(), [{ ip: '203.0.113.9' }]);
  assert.deepEqual(await (await fetch(origin + '/api/admin/security/fail2ban/activity')).json(), [{ action: 'ban', ip: '203.0.113.9' }]);
  assert.deepEqual(await (await fetch(origin + '/api/admin/security/activity')).json(), [{ type: 'trip_auth_failed', ip: '203.0.113.9', at: '2027-01-01T00:00:00.000Z' }]);
  assert.deepEqual(await (await fetch(origin + '/api/admin/security/health')).json(), { provider: 'fail2ban', enabled: true, healthy: true, activeBans: 1 });
});

test('validates manual CrowdSec bans and supports removal by decision ID', async t => {
  const added: unknown[] = [], removed: string[] = [], events: unknown[] = [];
  const service: SecurityAdminService = {
    status: async () => ({ provider: 'crowdsec' }),
    test: async () => ({ engineError: '' }),
    decisions: async () => [{ id: 12 }],
    add: async (...args) => { added.push(args); },
    remove: async id => { removed.push(id); },
    fail2banBans: async () => [],
    fail2banActivity: async () => [],
    activity: async () => [],
    health: async () => ({ provider: 'crowdsec', enabled: true, healthy: true }),
  };
  const server = serverFor(service, (_req, event) => events.push(event)); server.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const origin = `http://127.0.0.1:${address.port}`;
  const invalid = await fetch(origin + '/api/admin/security/decisions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ip: 'not-an-ip', duration: '24h' }) });
  assert.equal(invalid.status, 400);
  const created = await fetch(origin + '/api/admin/security/decisions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ip: '203.0.113.9', duration: '24h', reason: 'manual test' }) });
  assert.equal(created.status, 201);
  assert.deepEqual(added, [['203.0.113.9', '24h', 'manual test']]);
  const deleted = await fetch(origin + '/api/admin/security/decisions/12', { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.deepEqual(removed, ['12']);
  assert.deepEqual(events, [
    { type: 'ban_added', targetIp: '203.0.113.9', duration: '24h' },
    { type: 'ban_removed', decisionId: '12' },
  ]);
});

test('an admin cannot block their own address, however it is written', async t => {
  const added: string[] = [];
  const service = { add: async (ip: string) => { added.push(ip); } } as unknown as SecurityAdminService;
  const server = createServer((req, res) => { void handleSecurityAdminApi(req, res, service, undefined, String(req.headers['x-own'])); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const ban = async (ip: string, own: string) => (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/admin/security/decisions`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-own': own }, body: JSON.stringify({ ip, duration: '4h' }) })).status;
  assert.equal(await ban('203.0.113.7', '203.0.113.7'), 400);
  assert.equal(await ban('::ffff:203.0.113.7', '203.0.113.7'), 400);
  assert.equal(await ban('2001:DB8:0:0::1', '2001:db8::1'), 400);
  assert.equal(await ban('203.0.113.8', '203.0.113.7'), 201);
  assert.deepEqual(added, ['203.0.113.8']);
});
