import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler, handle } from '../app.ts';
import { openTripStore } from './store.ts';

const validTrip = () => ({
  name: 'Example weekend',
  startDate: '2027-03-12',
  endDate: '2027-03-14',
  startLocation: { label: 'Example start', latitude: -37.8, longitude: 144.9 },
  endLocation: { label: 'Example finish', latitude: -38.1, longitude: 145.2 },
  preferences: { interests: ['scenic', 'photography'], dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300 },
});

async function startApi(t: { after(fn: () => void | Promise<void>): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-api-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  const server = createServer(createHandler({ tripStore: store })).listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return `http://127.0.0.1:${address.port}`;
}

const json = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('creates, lists and retrieves trips over HTTP', async t => {
  const base = await startApi(t);
  const createdResponse = await fetch(`${base}/api/trips`, json(validTrip()));
  assert.equal(createdResponse.status, 201);
  assert.match(createdResponse.headers.get('location') ?? '', /^\/api\/trips\//);
  const { trip } = await createdResponse.json() as { trip: { id: string; name: string; status: string } };
  assert.equal(trip.name, 'Example weekend');
  assert.equal(trip.status, 'draft');

  const listResponse = await fetch(`${base}/api/trips`);
  assert.equal(listResponse.status, 200);
  const list = await listResponse.json() as { trips: Array<{ id: string }> };
  assert.deepEqual(list.trips.map(item => item.id), [trip.id]);

  const getResponse = await fetch(`${base}/api/trips/${encodeURIComponent(trip.id)}`);
  assert.equal(getResponse.status, 200);
  assert.equal((await getResponse.json() as { trip: { id: string } }).trip.id, trip.id);
});

test('partially updates a trip without resetting omitted preferences', async t => {
  const base = await startApi(t);
  const created = await fetch(`${base}/api/trips`, json(validTrip()));
  const { trip } = await created.json() as { trip: { id: string } };

  const response = await fetch(`${base}/api/trips/${trip.id}`, json({
    name: 'Updated weekend',
    status: 'planned',
    preferences: { dailyDrivingTargetMinutes: 150 },
  }, 'PATCH'));
  assert.equal(response.status, 200);
  const updated = (await response.json() as { trip: any }).trip;
  assert.equal(updated.name, 'Updated weekend');
  assert.equal(updated.status, 'planned');
  assert.equal(updated.preferences.dailyDrivingTargetMinutes, 150);
  assert.equal(updated.preferences.dailyDrivingMaxMinutes, 300);
  assert.deepEqual(updated.preferences.interests, ['scenic', 'photography']);
});

test('deletes a trip and returns 404 for subsequent reads', async t => {
  const base = await startApi(t);
  const created = await fetch(`${base}/api/trips`, json(validTrip()));
  const { trip } = await created.json() as { trip: { id: string } };

  const deleted = await fetch(`${base}/api/trips/${trip.id}`, { method: 'DELETE' });
  assert.equal(deleted.status, 204);
  const missing = await fetch(`${base}/api/trips/${trip.id}`);
  assert.equal(missing.status, 404);
});

test('rejects malformed JSON, unsupported content types and invalid trip data', async t => {
  const base = await startApi(t);
  const malformed = await fetch(`${base}/api/trips`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
  });
  assert.equal(malformed.status, 400);

  const unsupported = await fetch(`${base}/api/trips`, {
    method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}',
  });
  assert.equal(unsupported.status, 415);

  const invalid = await fetch(`${base}/api/trips`, json({ ...validTrip(), startLocation: { latitude: 100, longitude: 0 } }));
  assert.equal(invalid.status, 400);
  const body = await invalid.json() as { error: string; issues: unknown[] };
  assert.equal(body.error, 'Validation failed');
  assert.ok(body.issues.length > 0);
});

test('rejects oversized bodies and unsupported methods', async t => {
  const base = await startApi(t);
  const oversized = await fetch(`${base}/api/trips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ value: 'x'.repeat(1024 * 1024 + 1) }),
  });
  assert.equal(oversized.status, 413);

  const method = await fetch(`${base}/api/trips`, { method: 'DELETE' });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'GET, POST');
});

test('returns 503 when trip routes are mounted without a store', async t => {
  const server = createServer(handle).listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  const response = await fetch(`http://127.0.0.1:${address.port}/api/trips`);
  assert.equal(response.status, 503);
});

test('returns 404 for unknown trip API paths', async t => {
  const base = await startApi(t);
  const response = await fetch(`${base}/api/trips/not-a-trip/extra`);
  assert.equal(response.status, 404);
});

test('duplicates a trip through the API with a new ID and draft status', async t => {
  const base = await startApi(t);
  const created = await fetch(`${base}/api/trips`, json(validTrip()));
  const { trip: source } = await created.json() as { trip: { id: string; name: string } };

  const response = await fetch(`${base}/api/trips/${encodeURIComponent(source.id)}/duplicate`, json({}));
  assert.equal(response.status, 201);
  assert.match(response.headers.get('location') ?? '', /^\\/api\\/trips\\//);
  const { trip: duplicate } = await response.json() as { trip: { id: string; name: string; status: string; startDate: string; preferences: { interests: string[] } } };
  assert.notEqual(duplicate.id, source.id);
  assert.equal(duplicate.name, 'Copy of ' + source.name);
  assert.equal(duplicate.status, 'draft');
  assert.equal(duplicate.startDate, '2027-03-12');
  assert.deepEqual(duplicate.preferences.interests, ['scenic', 'photography']);

  const missing = await fetch(`${base}/api/trips/missing/duplicate`, json({}));
  assert.equal(missing.status, 404);
  const wrongMethod = await fetch(`${base}/api/trips/${encodeURIComponent(source.id)}/duplicate`);
  assert.equal(wrongMethod.status, 405);
});
