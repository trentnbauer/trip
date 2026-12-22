import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { GarageClient, GarageError } from './garage.ts';

test('uses bearer auth for read-only car list and detail requests', async t => {
  const requests: Array<{ url: string; method: string; auth: string | undefined }> = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url ?? '', method: req.method ?? '', auth: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(req.url === '/api/v1/cars' ? JSON.stringify({ cars: [{ id: 'car-1' }] }) : JSON.stringify({ car: { id: 'car-1' }, history: [] }));
  }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const client = new GarageClient(() => ({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: 'secret-test-key' }));
  assert.deepEqual(await client.cars(), [{ id: 'car-1' }]);
  assert.deepEqual(await client.car('car-1'), { car: { id: 'car-1' }, history: [] });
  assert.deepEqual(requests.map(r => [r.url, r.method, r.auth]), [
    ['/api/v1/cars', 'GET', 'Bearer secret-test-key'],
    ['/api/v1/cars/car-1', 'GET', 'Bearer secret-test-key'],
  ]);
});

test('refuses redirects and never follows them with the API key', async () => {
  let followed = false;
  const client = new GarageClient(() => ({ baseUrl: 'https://garage.example.test', apiKey: 'secret' }), async () => {
    followed = true; return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test' } });
  });
  await assert.rejects(client.cars(), /redirected/);
  assert.equal(followed, true);
});

test('rejects invalid addresses and malformed Garage responses', async () => {
  const invalid = new GarageClient(() => ({ baseUrl: 'javascript:alert(1)', apiKey: 'secret' }));
  await assert.rejects(invalid.cars(), /http or https/);
  const malformed = new GarageClient(() => ({ baseUrl: 'https://garage.example.test', apiKey: 'secret' }), async () => new Response('{', { status: 200 }));
  await assert.rejects(malformed.cars(), /invalid JSON/);
});

test('reports an unsuccessful connection test without leaking credentials', async () => {
  const client = new GarageClient(() => ({ baseUrl: 'https://garage.example.test', apiKey: 'sensitive-key' }), async () => new Response(null, { status: 401 }));
  const result = await client.test();
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /rejected the API key/);
  assert.ok(!JSON.stringify(result).includes('sensitive-key'));
});

test('remembers when Garage last answered and the last error, without the key', async () => {
  let ok = true;
  const client = new GarageClient(() => ({ baseUrl: 'https://garage.example.test', apiKey: 'sensitive-key' }),
    async () => ok ? Response.json({ cars: [] }) : new Response(null, { status: 401 }));
  assert.equal(client.lastOkAt, null);
  await client.cars();
  assert.ok(client.lastOkAt && !client.lastError);
  ok = false;
  await assert.rejects(client.cars(), /rejected the API key/);
  assert.match(client.lastError?.message ?? '', /rejected the API key/);
  assert.ok(!JSON.stringify(client.lastError).includes('sensitive-key'));
});

test("asks whose key it is, and treats a Garage that can't say as no problem", async () => {
  const make = (me: () => Response) => new GarageClient(() => ({ baseUrl: 'https://garage.example.test', apiKey: 'k' }),
    async url => String(url).endsWith('/me') ? me() : Response.json({ cars: [] }));
  const says = make(() => Response.json({ name: 'Sam', key: 'Trip', access: 'readings', units: { distance: 'mi', volume: 'gal' } }));
  assert.deepEqual((await says.test()).key, { name: 'Sam', access: 'readings', units: 'mi' });
  for (const answer of [() => new Response(null, { status: 404 }), () => Response.json({ name: 1, access: 'x' })]) {
    const older = make(answer), result = await older.test();
    assert.equal(result.ok, true);
    assert.equal(result.key, undefined);
    assert.equal(older.lastError, null);
  }
});
