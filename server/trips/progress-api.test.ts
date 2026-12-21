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
  const directory = mkdtempSync(join(tmpdir(), 'trip-progress-api-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  const parsed = parseTripCreate({
    name: 'Progress test trip',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 },
  });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = store.create(parsed.value);
  const firstDay = store.createDay(trip.id, { dayNumber: 1, date: '2027-03-12', notes: '' });
  const secondDay = store.createDay(trip.id, { dayNumber: 2, notes: '' });
  const first = store.createStop({
    name: 'First stop', category: 'attraction',
    location: { label: 'First', latitude: -37.7, longitude: 144.8 }, durationMinutes: 20, origin: 'manual',
  });
  const second = store.createStop({
    name: 'Second stop', category: 'photography',
    location: { label: 'Second', latitude: -37.6, longitude: 144.7 }, durationMinutes: 40, origin: 'manual',
  });
  store.addStopToDay(firstDay.id, first.id, 1);
  store.addStopToDay(firstDay.id, second.id, 2);
  store.addStopToDay(secondDay.id, first.id, 1);
  store.setStopVisited(firstDay.id, first.id, true);
  store.replaceRouteLegs(firstDay.id, [{
    order: 1, toStopId: first.id, fromLocation: trip.startLocation, toLocation: first.location,
    distanceMetres: 1200, durationSeconds: 240, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z',
  }]);

  const server = createServer(createHandler({ tripStore: store })).listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return { base: `http://127.0.0.1:${address.port}`, tripId: trip.id, firstDay, secondDay };
}

test('returns trip and per-day visit progress with route totals', async t => {
  const { base, tripId, firstDay, secondDay } = await startApi(t);
  const response = await fetch(`${base}/api/trips/${tripId}/progress`);
  assert.equal(response.status, 200);
  const body = await response.json() as {
    totalStops: number; visitedStops: number; remainingStops: number; completionPercent: number;
    distanceMetres: number; drivingSeconds: number;
    days: Array<{ dayId: string; totalStops: number; visitedStops: number; completionPercent: number; complete: boolean }>;
  };
  assert.equal(body.totalStops, 3);
  assert.equal(body.visitedStops, 1);
  assert.equal(body.remainingStops, 2);
  assert.equal(body.completionPercent, 33);
  assert.equal(body.distanceMetres, 1200);
  assert.equal(body.drivingSeconds, 240);
  assert.deepEqual(body.days.map(day => [day.dayId, day.totalStops, day.visitedStops, day.completionPercent, day.complete]), [
    [firstDay.id, 2, 1, 50, false],
    [secondDay.id, 1, 0, 0, false],
  ]);
});

test('returns zero progress for trips with no days or stops', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-progress-empty-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  const parsed = parseTripCreate({ name: 'Empty', startLocation: { label: 'Start', latitude: 0, longitude: 0 } });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = store.create(parsed.value);
  const server = createServer(createHandler({ tripStore: store })).listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/trips/${trip.id}/progress`);
    assert.equal(response.status, 200);
    const body = await response.json() as { totalStops: number; completionPercent: number; days: unknown[] };
    assert.equal(body.totalStops, 0);
    assert.equal(body.completionPercent, 0);
    assert.deepEqual(body.days, []);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('handles missing trips and unsupported methods', async t => {
  const { base, tripId } = await startApi(t);
  assert.equal((await fetch(`${base}/api/trips/missing/progress`)).status, 404);
  const method = await fetch(`${base}/api/trips/${tripId}/progress`, { method: 'POST' });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'GET');
});
