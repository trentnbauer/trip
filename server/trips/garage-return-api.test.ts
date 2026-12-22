import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createHandler } from '../app.ts';
import { GarageClient, GarageError } from '../garage.ts';
import { openTripCompletionStore } from './completion-store.ts';
import { openTripCostStore, parseCostInput } from './costs.ts';
import { openTripGarageVehicleStore } from './garage-vehicle-store.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

const fillUp = (odometer: number, volume: number, units = 'km:L') => ({ date: '2026-12-20', odometer, volume, units, full: true });

async function start(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-garage-return-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), costs = openTripCostStore(path), links = openTripGarageVehicleStore(path), completions = openTripCompletionStore(path);
  const input = parseTripCreate({ name: 'Return', startLocation: { label: 'S', latitude: 0, longitude: 0 } });
  if (!input.ok) throw new Error('Test trip input is invalid.');
  const trip = trips.create(input.value);
  // A small Garage: it keeps fill-ups, refuses going backwards, and can lose its answer after saving.
  const g = { odometer: 1000, history: [] as Record<string, unknown>[], writes: 0, loseAnswer: false };
  const garage = {
    status: () => ({}), cars: async () => [], fuelSummary: async () => { throw new Error('unused'); },
    car: async () => ({ car: { id: 'car-1', odometer: g.odometer }, history: [...g.history] }),
    addFuel: async (_id: string, fill: { odometer: number; date: string; volume: number }) => {
      g.writes++;
      if (fill.odometer < g.odometer) throw new GarageError('Garage said: too low', 400);
      g.odometer = fill.odometer; g.history.push({ type: 'Fuel', date: fill.date, odo: String(fill.odometer), gallons: String(fill.volume) });
      if (g.loseAnswer) { g.loseAnswer = false; throw new GarageError('Garage did not respond within 8 seconds.'); }
      return {};
    },
    addOdometer: async (_id: string, odometer: number) => { const updated = odometer > g.odometer; if (updated) g.odometer = odometer; return { updated }; },
  };
  const server = createServer(createHandler({ tripStore: trips, costStore: costs, garageVehicleStore: links, completionStore: completions, garageAdmin: garage as never })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { completions.close(); links.close(); costs.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const base = `http://127.0.0.1:${address.port}/api/trips/${trip.id}`;
  const call = async (sub: string, body?: unknown) => {
    const response = await fetch(base + sub, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
  };
  return { trip, links, costs, g, call };
}

test('a fill-up is checked where it enters, and only a fuel cost can be one', () => {
  assert.deepEqual(parseCostInput({ category: 'fuel', amount: 80, fillUp: fillUp(1200, 40) }).fillUp, fillUp(1200, 40));
  for (const bad of [null, [], {}, { ...fillUp(1, 1), date: '2026-02-30' }, { ...fillUp(1, 1), date: '2026-13-45' }, fillUp(-1, 1), fillUp(1, 0), fillUp(1, 1, 'km:gal'), { ...fillUp(1, 1), full: 'yes' }, { ...fillUp(1, 1), extra: 1 }]) {
    assert.throws(() => parseCostInput({ category: 'fuel', amount: 1, fillUp: bad }), TypeError, JSON.stringify(bad));
  }
  assert.throws(() => parseCostInput({ category: 'food', amount: 1, fillUp: fillUp(1, 1) }), TypeError);
});

test('a finished trip shows its fill-ups and odometer, and sends only what was chosen, once', async t => {
  const { links, trip, g, call } = await start(t);
  links.set(trip.id, 'car-1', 'Wagon', 'km', 'L');
  const second = (await call('/costs', { category: 'fuel', amount: 90, fillUp: fillUp(1400, 45) })).body;
  const first = (await call('/costs', { category: 'fuel', amount: 80, fillUp: fillUp(1200, 40) })).body;
  await call('/costs', { category: 'fuel', amount: 10 });
  assert.equal((await call('/garage-return')).status, 409, 'not before the trip is done');
  await call('/start', { startOdometer: 1000, odometerUnit: 'km' });
  assert.equal((await call('/complete', { endOdometer: 1500 })).status, 200);

  const shown = (await call('/garage-return')).body;
  assert.deepEqual([shown.currentOdometer, shown.endOdometer, shown.fillUps.map((f: any) => [f.id, f.sent])], [1000, 1500, [[first.id, false], [second.id, false]]]);
  assert.equal(g.writes, 0, 'looking sends nothing');

  assert.equal((await call('/garage-return', { carId: 'car-2', fillUpIds: [first.id] })).status, 409, 'another car than the one shown');
  for (const bad of [[], { carId: 'car-1' }, { carId: 'car-1', fillUpIds: ['nope'] }, { carId: 'car-1', fillUpIds: [], odometer: '1500' }, { carId: 'car-1', fillUpIds: [], odometer: 1.5 }]) {
    assert.equal((await call('/garage-return', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(g.writes, 0);

  const all = { carId: 'car-1', fillUpIds: [second.id, first.id], odometer: 1500 };
  assert.deepEqual((await call('/garage-return', all)).body, { sentFillUps: 2, odometerSent: true });
  assert.deepEqual([g.odometer, g.history.map(r => r.odo)], [1500, ['1200', '1400']], 'in odometer order');
  assert.deepEqual((await call('/garage-return', all)).body, { sentFillUps: 0, odometerSent: false }, 'nothing is sent again');
  assert.equal(g.writes, 2);
});

test('the start reading can go before the trip is done, unless a fill-up below it is waiting', async t => {
  const { links, trip, g, call } = await start(t);
  links.set(trip.id, 'car-1', 'Wagon', 'km', 'L');
  await call('/start', { startOdometer: 1100, odometerUnit: 'km' });
  const reading = (odometer?: number) => ({ carId: 'car-1', fillUpIds: [], odometer });
  assert.deepEqual((await call('/garage-return', reading(1100))).body, { sentFillUps: 0, odometerSent: true });
  assert.deepEqual((await call('/garage-return', reading(1100))).body, { sentFillUps: 0, odometerSent: false });
  assert.equal((await call('/garage-return', reading())).status, 409);
  const fill = (await call('/costs', { category: 'fuel', amount: 80, fillUp: fillUp(1200, 40) })).body;
  assert.equal((await call('/garage-return', { carId: 'car-1', fillUpIds: [fill.id], odometer: 1200 })).status, 409, 'fill-ups wait until the trip is done');
  assert.equal((await call('/garage-return', reading(1300))).status, 409);
  assert.equal(g.odometer, 1100);
});

test('a lost answer or a double click never makes a second fill-up', async t => {
  const { links, trip, g, call } = await start(t);
  links.set(trip.id, 'car-1', 'Wagon', 'km', 'L');
  const one = (await call('/costs', { category: 'fuel', amount: 80, fillUp: fillUp(1200, 40) })).body;
  await call('/complete', {});
  const body = { carId: 'car-1', fillUpIds: [one.id] };
  g.loseAnswer = true;
  assert.equal((await call('/garage-return', body)).status, 503);
  await Promise.all([call('/garage-return', body), call('/garage-return', body)]);
  assert.equal(g.history.length, 1);
  assert.equal((await call('/garage-return')).body.fillUps[0].sent, true);
});

test('stops at the first fill-up Garage refuses, and says why', async t => {
  const { links, trip, g, call } = await start(t);
  links.set(trip.id, 'car-1', 'Wagon', 'km', 'L');
  const low = (await call('/costs', { category: 'fuel', amount: 1, fillUp: fillUp(900, 40) })).body, next = (await call('/costs', { category: 'fuel', amount: 1, fillUp: fillUp(1200, 40) })).body;
  await call('/complete', {});
  const result = await call('/garage-return', { carId: 'car-1', fillUpIds: [low.id, next.id], odometer: 1300 });
  assert.equal(result.status, 503);
  assert.match(result.body.error, /too low/);
  assert.deepEqual([g.odometer, g.history.length], [1000, 0]);
});

test('converts to the units of a mile-based Garage', async t => {
  const { links, trip, call } = await start(t);
  links.set(trip.id, 'car-1', 'Wagon', 'mi', 'us_gal');
  await call('/costs', { category: 'fuel', amount: 80, fillUp: fillUp(1609.344, 37.854) });
  await call('/complete', { startOdometer: 0, endOdometer: 3218.688, odometerUnit: 'km' });
  const { body } = await call('/garage-return');
  assert.deepEqual([body.fillUps[0].odometer, body.fillUps[0].volume, body.endOdometer], [1000, 10, 2000]);
});

test('the client posts JSON with the key and passes on why Garage refused', async () => {
  const seen: Array<[string, RequestInit | undefined]> = [];
  const client = new GarageClient(() => ({ baseUrl: 'https://garage.example.test', apiKey: 'test-key' }), async (url, init) => {
    seen.push([String(url), init]);
    return Response.json({ error: 'Odometer is lower than the last one.' }, { status: 400 });
  });
  await assert.rejects(client.addOdometer('a/b', 12), /Garage said: Odometer is lower/);
  assert.equal(seen[0][0], 'https://garage.example.test/api/v1/cars/a%2Fb/odometer');
  assert.deepEqual([seen[0][1]?.method, seen[0][1]?.body, seen.length], ['POST', '{"odometer":12}', 1]);
});
