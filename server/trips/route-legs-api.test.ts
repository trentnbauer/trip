import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

async function startApi(t: { after(fn: () => void | Promise<void>): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-route-legs-api-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  const parsed = parseTripCreate({
    name: 'Example route',
    startLocation: { label: 'Example start', latitude: -37.8, longitude: 144.9 },
  });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = store.create(parsed.value);
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const first = store.createStop({
    name: 'First stop', category: 'attraction',
    location: { label: 'First', latitude: -37.7, longitude: 144.8 },
    durationMinutes: 10, origin: 'manual',
  });
  const second = store.createStop({
    name: 'Second stop', category: 'attraction',
    location: { label: 'Second', latitude: -37.6, longitude: 144.7 },
    durationMinutes: 10, origin: 'manual',
  });
  store.addStopToDay(day.id, first.id, 1);
  store.addStopToDay(day.id, second.id, 2);

  const server = createServer(createHandler({ tripStore: store })).listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return {
    base: `http://127.0.0.1:${address.port}`,
    tripId: trip.id,
    dayId: day.id,
    first,
    second,
    startLocation: trip.startLocation,
  };
}

const routeLeg = (order: number, fromLocation: { label: string; latitude: number; longitude: number }, toLocation: { label: string; latitude: number; longitude: number }, extra: Record<string, unknown> = {}) => ({
  order,
  ...extra,
  fromLocation,
  toLocation,
  distanceMetres: 1200 * order,
  durationSeconds: 240 * order,
  provider: 'example-router',
  calculatedAt: '2027-01-01T00:00:00.000Z',
});

const json = (body: unknown, method = 'PUT') => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('retrieves and replaces ordered route legs for a trip day', async t => {
  const { base, tripId, dayId, first, second, startLocation } = await startApi(t);
  const endpoint = `${base}/api/trips/${tripId}/days/${dayId}/route-legs`;
  assert.deepEqual(await (await fetch(endpoint)).json(), { routeLegs: [] });

  const response = await fetch(endpoint, json({
    legs: [
      routeLeg(1, startLocation, first.location, { toStopId: first.id }),
      routeLeg(2, first.location, second.location, { fromStopId: first.id, toStopId: second.id }),
    ],
  }));
  assert.equal(response.status, 200);
  const saved = (await response.json() as { routeLegs: Array<{ order: number; fromStopId?: string; toStopId?: string }> }).routeLegs;
  assert.deepEqual(saved.map(leg => leg.order), [1, 2]);
  assert.equal(saved[0].fromStopId, undefined);
  assert.equal(saved[0].toStopId, first.id);
  assert.equal(saved[1].fromStopId, first.id);
  assert.equal(saved[1].toStopId, second.id);

  const listed = (await (await fetch(endpoint)).json() as { routeLegs: Array<{ id: string }> }).routeLegs;
  assert.deepEqual(listed.map(leg => leg.id), saved.map(leg => (leg as { id: string }).id));
});

test('rejects invalid route estimates and stop references outside the day', async t => {
  const { base, tripId, dayId, first, startLocation } = await startApi(t);
  const endpoint = `${base}/api/trips/${tripId}/days/${dayId}/route-legs`;
  const invalidCoordinate = routeLeg(1, { ...startLocation, latitude: 91 }, first.location, { toStopId: first.id });
  assert.equal((await fetch(endpoint, json({ legs: [invalidCoordinate] }))).status, 400);

  const unknownStop = routeLeg(1, startLocation, first.location, { toStopId: 'not-in-this-day' });
  assert.equal((await fetch(endpoint, json({ legs: [unknownStop] }))).status, 400);
  const noStop = routeLeg(1, startLocation, first.location, {});
  assert.equal((await fetch(endpoint, json({ legs: [noStop] }))).status, 400, 'a day with stops needs legs that touch them');
});

test('clears route estimates with an empty replacement and handles missing resources', async t => {
  const { base, tripId, dayId, first, startLocation } = await startApi(t);
  const endpoint = `${base}/api/trips/${tripId}/days/${dayId}/route-legs`;
  await fetch(endpoint, json({ legs: [routeLeg(1, startLocation, first.location, { toStopId: first.id })] }));
  const cleared = await fetch(endpoint, json({ legs: [] }));
  assert.equal(cleared.status, 200);
  assert.deepEqual((await cleared.json() as { routeLegs: unknown[] }).routeLegs, []);

  assert.equal((await fetch(`${base}/api/trips/missing/days/${dayId}/route-legs`)).status, 404);
  assert.equal((await fetch(`${base}/api/trips/${tripId}/days/missing/route-legs`)).status, 404);
  const method = await fetch(endpoint, { method: 'POST' });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'GET, PUT');
});
