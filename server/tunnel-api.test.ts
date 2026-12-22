import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { handleTunnelAdminApi, type TunnelAdminService } from './tunnel-api.ts';

function setup(service: TunnelAdminService) {
  const server = createServer((req, res) => { void handleTunnelAdminApi(req, res, service).then(handled => { if (!handled) res.writeHead(404).end(); }); });
  server.listen(0, '127.0.0.1');
  return new Promise<{ origin: string; close: () => Promise<void> }>(resolve => server.once('listening', () => {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test server address');
    resolve({ origin: `http://127.0.0.1:${address.port}`, close: () => new Promise(done => server.close(() => done())) });
  }));
}

test('Admin Tunnel API reports state, updates settings, and tests Cloudflare API credentials', async t => {
  const saved: Record<string, unknown>[] = [];
  const service: TunnelAdminService = {
    status: () => ({ enabled: true, status: 'connected' }),
    update: async values => { saved.push(values); return { enabled: true, status: 'starting' }; },
    test: async () => ({ ok: true }),
  };
  const s = await setup(service); t.after(s.close);
  assert.deepEqual(await (await fetch(s.origin + '/api/admin/tunnel')).json(), { enabled: true, status: 'connected' });
  const updated = await fetch(s.origin + '/api/admin/tunnel', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ TUNNEL_ENABLED: 'true' }) });
  assert.equal(updated.status, 200);
  assert.deepEqual(saved, [{ TUNNEL_ENABLED: 'true' }]);
  assert.deepEqual(await (await fetch(s.origin + '/api/admin/tunnel/test', { method: 'POST' })).json(), { ok: true });
});

test('Admin Tunnel API validates JSON and surfaces configuration errors', async t => {
  const service: TunnelAdminService = {
    status: () => ({}),
    update: async () => { throw new RangeError('Invalid tunnel setting'); },
    test: async () => ({ ok: false, error: 'Invalid API token' }),
  };
  const s = await setup(service); t.after(s.close);
  const invalid = await fetch(s.origin + '/api/admin/tunnel', { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(invalid.status, 400);
  const rejected = await fetch(s.origin + '/api/admin/tunnel', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ UNKNOWN: 'x' }) });
  assert.equal(rejected.status, 400);
  const testResult = await fetch(s.origin + '/api/admin/tunnel/test', { method: 'POST' });
  assert.equal(testResult.status, 503);
});
