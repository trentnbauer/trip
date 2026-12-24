import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

async function startScheduleApi(t: { after(fn: () => void | Promise<void>): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-schedule-api-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  const parsed = parseTripCreate({
    name: 'Schedule test',
    startDate: '2027-03-12',
    endDate: '2027-03-12',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 },
    preferences: { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300 },
  });
  if (!parsed.ok) throw new Error('Test trip input was invalid.');
  const trip = store.create(parsed.value);
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const stop = store.createStop({
    name: 'Lookout', category: 'scenic_lookout',
    location: { label: 'Lookout', latitude: -37.81, longitude: 144.91 },
    durationMinutes: 30, origin: 'manual',
  });
  store.addStopToDay(day.id, stop.id, 1);
  store.replaceRouteLegs(day.id, [{
    order: 1,
    toStopId: stop.id,
    fromLocation: trip.startLocation,
    toLocation: stop.location,
    distanceMetres: 2000,
    durationSeconds: 1800,
    provider: 'test-router',
    calculatedAt: '2026-12-20T00:00:00.000Z',
  }, {
    order: 2,
    fromStopId: stop.id,
    fromLocation: stop.location,
    toLocation: trip.startLocation,
    distanceMetres: 1500,
    durationSeconds: 900,
    provider: 'test-router',
    calculatedAt: '2026-12-20T00:00:00.000Z',
  }]);
  const server = createServer(createHandler({ tripStore: store }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return { origin: 'http://127.0.0.1:' + address.port, tripId: trip.id, dayId: day.id, store };
}

test('returns a read-only day schedule using persisted route legs and stop durations', async t => {
  const { origin, tripId, dayId, store } = await startScheduleApi(t);
  const response = await fetch(origin + '/api/trips/' + tripId + '/days/' + dayId + '/schedule?startTime=08:00');
  assert.equal(response.status, 200);
  const body = await response.json() as {
    schedule: { startTime: string; finishTime: string; stops: Array<{ arrivalTime: string; departureTime: string }> };
    routeLegs: Array<{ provider: string }>;
  };
  assert.equal(body.schedule.startTime, '08:00');
  assert.equal(body.schedule.finishTime, '09:15');
  assert.equal(body.schedule.totalDrivingMinutes, 45);
  assert.deepEqual(body.schedule.stops.map(stop => [stop.arrivalTime, stop.departureTime]), [['08:30', '09:00']]);
  assert.equal(body.routeLegs[0].provider, 'test-router');
  assert.equal(body.routeLegs.length, 2);
  assert.equal(store.listDayStops(dayId).length, 1);
  assert.equal(store.listRouteLegs(dayId).length, 2);
});

test('requires a valid start time and complete route estimates', async t => {
  const { origin, tripId, dayId, store } = await startScheduleApi(t);
  const missingTime = await fetch(origin + '/api/trips/' + tripId + '/days/' + dayId + '/schedule');
  assert.equal(missingTime.status, 400);
  const invalidTime = await fetch(origin + '/api/trips/' + tripId + '/days/' + dayId + '/schedule?startTime=8am');
  assert.equal(invalidTime.status, 400);
  store.replaceRouteLegs(dayId, []);
  const incomplete = await fetch(origin + '/api/trips/' + tripId + '/days/' + dayId + '/schedule?startTime=08:00');
  assert.equal(incomplete.status, 422);
});

test('returns 404 for a missing trip day and rejects non-GET methods', async t => {
  const { origin, tripId, dayId } = await startScheduleApi(t);
  const missing = await fetch(origin + '/api/trips/' + tripId + '/days/missing/schedule?startTime=08:00');
  assert.equal(missing.status, 404);
  const method = await fetch(origin + '/api/trips/' + tripId + '/days/' + dayId + '/schedule?startTime=08:00', { method: 'POST' });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'GET');
});

test('two stops at the same place have no drive between them, and the day still has a schedule', async t => {
  const { origin, tripId, dayId, store } = await startScheduleApi(t), url = origin + '/api/trips/' + tripId + '/days/' + dayId;
  const lunch = store.createStop({ name: 'Kiosk', category: 'lunch', location: { ...store.listDayStops(dayId)[0].stop.location, label: 'Kiosk' }, durationMinutes: 45, origin: 'manual' });
  store.addStopToDay(dayId, lunch.id, 2);
  assert.equal((await fetch(url + '/route-legs/refresh', { method: 'POST' })).status, 200);
  const response = await fetch(url + '/schedule?startTime=09:00');
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { schedule: { stops: unknown[] } }).schedule.stops.length, 2);
});
