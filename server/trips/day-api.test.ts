import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';

const tripInput = {
  name: 'Example weekend',
  startLocation: { label: 'Example start', latitude: -37.8, longitude: 144.9 },
};

async function startApi(t: { after(fn: () => void | Promise<void>): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-day-api-'));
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

async function createTrip(base: string): Promise<string> {
  const response = await fetch(`${base}/api/trips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(tripInput),
  });
  assert.equal(response.status, 201);
  return ((await response.json()) as { trip: { id: string } }).trip.id;
}

const json = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('creates, lists and retrieves trip days', async t => {
  const base = await startApi(t);
  const tripId = await createTrip(base);
  const listUrl = `${base}/api/trips/${tripId}/days`;
  assert.deepEqual((await (await fetch(listUrl)).json()), { days: [] });

  const created = await fetch(listUrl, json({
    dayNumber: 1,
    date: '2027-03-12',
    startLocation: { label: 'Example town', latitude: -37.8, longitude: 144.9 },
    notes: 'Allow time for photographs.',
  }));
  assert.equal(created.status, 201);
  assert.match(created.headers.get('location') ?? '', /\/days\//);
  const { day } = await created.json() as { day: { id: string; tripId: string; dayNumber: number } };
  assert.equal(day.tripId, tripId);
  assert.equal(day.dayNumber, 1);

  const retrieved = await fetch(`${listUrl}/${day.id}`);
  assert.equal(retrieved.status, 200);
  assert.equal((await retrieved.json() as { day: { id: string } }).day.id, day.id);
  assert.equal(((await (await fetch(listUrl)).json()) as { days: unknown[] }).days.length, 1);
});

test('partially updates and deletes trip days', async t => {
  const base = await startApi(t);
  const tripId = await createTrip(base);
  const listUrl = `${base}/api/trips/${tripId}/days`;
  const created = await fetch(listUrl, json({ dayNumber: 1, date: '2027-03-12', notes: 'Original' }));
  const { day } = await created.json() as { day: { id: string } };

  const updated = await fetch(`${listUrl}/${day.id}`, json({
    dayNumber: 2,
    date: null,
    notes: 'Updated',
  }, 'PATCH'));
  assert.equal(updated.status, 200);
  const value = (await updated.json() as { day: any }).day;
  assert.equal(value.dayNumber, 2);
  assert.equal(value.date, undefined);
  assert.equal(value.notes, 'Updated');

  const deleted = await fetch(`${listUrl}/${day.id}`, { method: 'DELETE' });
  assert.equal(deleted.status, 204);
  assert.equal((await fetch(`${listUrl}/${day.id}`)).status, 404);
});

test('rejects duplicate day numbers within one trip', async t => {
  const base = await startApi(t);
  const tripId = await createTrip(base);
  const url = `${base}/api/trips/${tripId}/days`;
  assert.equal((await fetch(url, json({ dayNumber: 1 }))).status, 201);
  const duplicate = await fetch(url, json({ dayNumber: 1 }));
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json() as { error: string }).error, 'A trip day with this day number already exists');
});

test('rejects invalid day input, unknown trips and unsupported methods', async t => {
  const base = await startApi(t);
  const tripId = await createTrip(base);
  const url = `${base}/api/trips/${tripId}/days`;
  assert.equal((await fetch(url, json({ dayNumber: 0 }))).status, 400);
  assert.equal((await fetch(`${base}/api/trips/missing/days`)).status, 404);
  assert.equal((await fetch(url, { method: 'DELETE' })).status, 405);
});

test('prevents changing a day number to one already used by another day', async t => {
  const base = await startApi(t);
  const tripId = await createTrip(base);
  const url = `${base}/api/trips/${tripId}/days`;
  const first = await fetch(url, json({ dayNumber: 1 }));
  const second = await fetch(url, json({ dayNumber: 2 }));
  const firstId = ((await first.json()) as { day: { id: string } }).day.id;
  const secondId = ((await second.json()) as { day: { id: string } }).day.id;
  const conflict = await fetch(`${url}/${secondId}`, json({ dayNumber: 1 }, 'PATCH'));
  assert.equal(conflict.status, 409);
  assert.equal((await fetch(`${url}/${firstId}`)).status, 200);
});

test('days take their dates from the trip and follow when it moves, unless they have their own', async t => {
  const base = await startApi(t), trip = `${base}/api/trips/${await createTrip(base)}`;
  const dates = async () => ((await (await fetch(`${trip}/days`)).json()) as { days: Array<{ date?: string }> }).days.map(day => day.date);
  const add = async (body: unknown) => ((await (await fetch(`${trip}/days`, json(body))).json()) as { day: { id: string; date?: string } }).day;
  const patch = async (url: string, body: unknown) => assert.equal((await fetch(url, json(body, 'PATCH'))).status, 200);
  await add({ dayNumber: 1, notes: '' });
  assert.deepEqual(await dates(), [undefined], 'a trip without dates has undated days');

  await patch(trip, { startDate: '2027-02-28', endDate: '2027-03-02' });
  assert.equal((await add({ dayNumber: 2, notes: '' })).date, '2027-03-01', 'a new day answers with its date');
  const repeated = await add({ dayNumber: 3, date: '2027-03-02', notes: '' }), own = await add({ dayNumber: 4, date: '2027-04-01', notes: '' });
  assert.deepEqual(await dates(), ['2027-02-28', '2027-03-01', '2027-03-02', '2027-04-01']);

  await patch(`${trip}/days/${repeated.id}`, { notes: 'Beach' });
  await patch(trip, { startDate: '2027-05-01', endDate: '2027-05-04' });
  assert.deepEqual(await dates(), ['2027-05-01', '2027-05-02', '2027-05-03', '2027-04-01'], 'moving the trip moves its days, not a date set by hand');

  await patch(`${trip}/days/${repeated.id}`, { dayNumber: 5 });
  assert.deepEqual(await dates(), ['2027-05-01', '2027-05-02', '2027-04-01', '2027-05-05'], 'a renumbered day moves too');
  await patch(`${trip}/days/${own.id}`, { date: null });
  await patch(trip, { startDate: null, endDate: null });
  assert.deepEqual(await dates(), [undefined, undefined, undefined, undefined]);
});

test('removing a day moves the later ones up, with the dates they take from the trip', async t => {
  const base = await startApi(t);
  const tripId = await createTrip(base), url = `${base}/api/trips/${tripId}/days`;
  await fetch(`${base}/api/trips/${tripId}`, json({ startDate: '2027-01-10' }, 'PATCH'));
  const ids: string[] = [];
  for (const day of [{ dayNumber: 1 }, { dayNumber: 2 }, { dayNumber: 3 }, { dayNumber: 4, date: '2027-02-01' }]) {
    ids.push((await (await fetch(url, json(day))).json() as { day: { id: string } }).day.id);
  }
  assert.equal((await fetch(`${url}/${ids[1]}`, { method: 'DELETE' })).status, 204);
  const { days } = await (await fetch(url)).json() as { days: Array<{ id: string; dayNumber: number; date: string }> };
  assert.deepEqual(days.map(d => [d.id, d.dayNumber, d.date]), [[ids[0], 1, '2027-01-10'], [ids[2], 2, '2027-01-11'], [ids[3], 3, '2027-02-01']]);
  assert.equal((await fetch(url, json({ dayNumber: 4 }))).status, 201, 'the next number is free again');
});
