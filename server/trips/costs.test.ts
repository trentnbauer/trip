import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripCostStore, parseCostInput } from './costs.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

test('a cost is a known category, a sane amount and an optional day and note', () => {
  assert.deepEqual(parseCostInput({ category: 'fuel', amount: 80.456, note: ' Shell Torquay ' }), { category: 'fuel', amount: 80.46, note: 'Shell Torquay' });
  for (const bad of [[], 'x', { category: 'tips', amount: 1 }, { category: 'food', amount: -1 }, { category: 'food', amount: Infinity },
    { category: 'food', amount: '12' }, { category: 'food', amount: 1, note: 'x'.repeat(201) }, { category: 'food', amount: 1, extra: true }]) {
    assert.throws(() => parseCostInput(bad), TypeError, JSON.stringify(bad));
  }
});

test('adds, lists and removes a trip cost over HTTP, only on days of that trip', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-costs-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), costs = openTripCostStore(path);
  const input = parseTripCreate({ name: 'Costs', startLocation: { label: 'S', latitude: 0, longitude: 0 } });
  if (!input.ok) throw new Error('Test trip input is invalid.');
  const trip = trips.create(input.value), other = trips.create(input.value);
  const day = trips.createDay(trip.id, { dayNumber: 1, date: '2027-01-10', startLocation: null, endLocation: null, notes: '' });
  const otherDay = trips.createDay(other.id, { dayNumber: 1, startLocation: null, endLocation: null, notes: '' });
  const server = createServer(createHandler({ tripStore: trips, costStore: costs })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { costs.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const url = `http://127.0.0.1:${address.port}/api/trips/${trip.id}/costs`;
  const post = (body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const added = await post({ category: 'accommodation', amount: 140, dayId: day.id, note: 'Motel' });
  assert.equal(added.status, 201);
  const cost = await added.json() as { id: string; dayId: string; amount: number };
  assert.deepEqual([cost.dayId, cost.amount], [day.id, 140]);
  assert.equal((await post({ category: 'food', amount: 12, dayId: otherDay.id })).status, 400, 'a day of another trip');
  const stop = trips.createStop({ name: 'Lunch', category: 'lunch', location: { label: 'L', latitude: 0, longitude: 0 }, durationMinutes: 30, origin: 'manual' });
  trips.addStopToDay(day.id, stop.id, 1);
  const lunch = await (await post({ category: 'food', amount: 12, dayId: day.id, stopId: stop.id })).json() as { id: string; stopId: string };
  assert.equal(lunch.stopId, stop.id);
  assert.deepEqual([(await post({ category: 'food', amount: 12, dayId: day.id, stopId: 'x' })).status, (await post({ category: 'food', amount: 12, stopId: stop.id })).status], [400, 400], 'only at a stop of that day');
  costs.delete(trip.id, lunch.id);
  assert.equal((await post({ category: 'food' })).status, 400);
  assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' })).status, 400);
  assert.equal((await post({ category: 'food', amount: 1, note: 'x'.repeat(5000) })).status, 413);
  assert.equal(((await (await fetch(url)).json()) as unknown[]).length, 1);
  assert.equal(((await (await fetch(url.replace(trip.id, other.id))).json()) as unknown[]).length, 0, 'costs stay on their own trip');
  const put = (body: unknown, at = url) => fetch(at + '/' + cost.id, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const fillUp = { date: '2027-01-10', odometer: 1000, volume: 40, units: 'km:L', full: true };
  assert.deepEqual(await (await put({ category: 'fuel', amount: 90, fillUp })).json(), costs.list(trip.id)[0]);
  assert.deepEqual([costs.list(trip.id)[0].amount, costs.list(trip.id)[0].note, costs.list(trip.id)[0].dayId], [90, undefined, undefined], 'an edit replaces every field');
  costs.markSent(trip.id, cost.id, 'car-1');
  assert.equal((await put({ category: 'fuel', amount: 95, dayId: day.id, fillUp })).status, 200);
  assert.equal(costs.list(trip.id)[0].garageCarId, 'car-1', 'a fill-up already in Garage is not sent twice after an edit');
  assert.equal((await put({ category: 'fuel', amount: -1 })).status, 400);
  assert.equal((await put({ category: 'food', amount: 1, dayId: otherDay.id })).status, 400);
  assert.equal((await put({ category: 'food', amount: 1 }, url.replace(trip.id, other.id))).status, 404, 'not editable through another trip');
  assert.equal((await fetch(url.replace(trip.id, other.id) + '/' + cost.id, { method: 'DELETE' })).status, 404, 'not removable through another trip');
  assert.equal((await fetch(url + '/' + cost.id, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(url + '/' + cost.id, { method: 'DELETE' })).status, 404);
  const id = '3f0c7a52-6d1e-4b7a-9c55-0a1b2c3d4e5f', named = { id, category: 'food', amount: 20, dayId: day.id };
  assert.deepEqual([(await post(named)).status, (await post({ ...named, amount: 25 })).status], [201, 200], 'sent again, it is not added twice');
  assert.deepEqual(costs.list(trip.id).map(c => [c.id, c.amount]), [[id, 25]]);
  assert.equal((await fetch(url.replace(trip.id, other.id), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, category: 'food', amount: 1 }) })).status, 409, 'an id another trip has');
  assert.equal(costs.list(trip.id)[0].amount, 25);
  assert.equal((await post({ ...named, id: 'x' })).status, 400);
  trips.delete(trip.id);
  assert.deepEqual(costs.list(trip.id), [], 'removed with the trip');
});
