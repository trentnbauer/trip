import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createHandler } from './app.ts';

test('blocks a client before protected API handlers while keeping health checks available', async (t) => {
  const server = createServer(createHandler({ security: {
    ipOf: () => '203.0.113.9',
    blocked: async ip => ip === '203.0.113.9',
    failure: () => {},
  } }));
  server.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const origin = `http://127.0.0.1:${address.port}`;
  assert.equal((await fetch(origin + '/healthz')).status, 200);
  assert.equal((await fetch(origin + '/api/trips')).status, 403);
});

test('does not block a signed-in admin even when the IP has a ban decision', async (t) => {
  const auth = {
    userFor: () => ({ id: 'admin', name: 'Admin', role: 'admin', hasPassword: true }),
    handle: async () => false,
  };
  const server = createServer(createHandler({ auth: auth as never, security: {
    ipOf: () => '203.0.113.9',
    blocked: async () => true,
    failure: () => {},
  } }));
  server.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const response = await fetch(`http://127.0.0.1:${address.port}/api/trips`);
  assert.notEqual(response.status, 403);
});

test('answers 429 past the request limit, but never for /healthz or a signed-in admin', async (t) => {
  const { rateLimiter } = await import('./rate-limit.ts');
  const start = async (options: Parameters<typeof createHandler>[0]) => {
    const server = createServer(createHandler(options));
    server.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
    return `http://127.0.0.1:${address.port}`;
  };
  const security = { ipOf: () => '203.0.113.9', blocked: async () => false, failure: () => {} };
  const origin = await start({ security, rateLimit: rateLimiter(2) });
  const statuses = [];
  for (let i = 0; i < 3; i++) statuses.push((await fetch(origin + '/api/trips')).status);
  assert.notEqual(statuses[1], 429);
  assert.equal(statuses[2], 429);
  assert.equal((await fetch(origin + '/healthz')).status, 200);
  const auth = { userFor: () => ({ id: 'admin', name: 'Admin', role: 'admin', hasPassword: true }), handle: async () => false };
  const adminOrigin = await start({ auth: auth as never, security, rateLimit: rateLimiter(1) });
  for (let i = 0; i < 3; i++) assert.notEqual((await fetch(adminOrigin + '/api/trips')).status, 429);
});
