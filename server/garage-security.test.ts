// The security review of the link to Garage (plan.md, Phase 4): whatever Garage sends, or doesn't, Trip stays usable and gives nothing away.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createHandler } from './app.ts';
import { GarageClient } from './garage.ts';
import { summariseGarageFuel, type GarageFuelRecord } from './garage-fuel.ts';
import { openTripCompletionStore } from './trips/completion-store.ts';
import { openTripCostStore } from './trips/costs.ts';
import { openTripGarageVehicleStore } from './trips/garage-vehicle-store.ts';
import { openTripStore } from './trips/store.ts';
import { parseTripCreate } from './trips/validation.ts';

const KEY = ['garage', 'planted', 'value'].join('_');
async function start(t: TestContext, answer: () => Response | Promise<Response>) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-garage-security-')), path = join(dir, 'trips.sqlite');
  const tripStore = openTripStore(path), costStore = openTripCostStore(path), garageVehicleStore = openTripGarageVehicleStore(path), completionStore = openTripCompletionStore(path);
  const input = parseTripCreate({ name: 'Security', startDate: '2027-03-12', endDate: '2027-03-13', startLocation: { label: 'S', latitude: 0, longitude: 0 } });
  if (!input.ok) throw new Error('Test trip input is invalid.');
  const trip = tripStore.create(input.value);
  garageVehicleStore.set(trip.id, 'car-1', 'Wagon', 'km', 'L');
  const client = new GarageClient(() => ({ baseUrl: 'https://garage.example.test', apiKey: KEY }), async () => answer());
  const garageAdmin = {
    status: () => ({ address: 'https://garage.example.test' }), cars: () => client.cars(), car: (id: string) => client.car(id), test: () => client.test(),
    addFuel: client.addFuel.bind(client), addOdometer: client.addOdometer.bind(client),
    fuelSummary: async (id: string, units: 'km' | 'mi') => { const r = await client.car(id); return summariseGarageFuel(Array.isArray(r.history) ? r.history as GarageFuelRecord[] : [], units); },
  };
  const server = createServer(createHandler({ tripStore, costStore, garageVehicleStore, completionStore, garageAdmin })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { completionStore.close(); garageVehicleStore.close(); costStore.close(); tripStore.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const origin = `http://127.0.0.1:${address.port}`, base = `${origin}/api/trips/${trip.id}`;
  const post = (url: string, body: unknown, method = 'POST') => fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { origin, base, post };
}

test('nonsense, errors and silence from Garage never break Trip or show the key', async t => {
  let answer: () => Response = () => new Response('');
  const { origin, base, post } = await start(t, () => answer());
  const cost = await (await post(base + '/costs', { category: 'fuel', amount: 1, fillUp: { date: '2026-12-01', odometer: 5, volume: 5, units: 'km:L', full: true } })).json() as { id: string };
  assert.equal((await post(base + '/complete', {})).status, 200);
  const junk = [null, 1, 'x', [], {}, { id: {} }, { id: '../..', title: { a: 1 }, dueDate: 'soon', dueOdo: 'NaN', due: '99', column: 7, drive: [], type: 'Fuel', date: 'x', gallons: {}, odo: [] }];
  const answers: Array<[string, () => Response]> = [
    ['empty', () => new Response('')], ['a page', () => new Response('<html>', { status: 200 })], ['null', () => Response.json(null)], ['a list', () => Response.json([])],
    ['no fields', () => Response.json({})], ['wrong types', () => Response.json({ cars: 'x', car: 'x', history: {}, tasks: 'x', reminders: 7 })],
    ['junk lists', () => Response.json({ cars: junk, car: junk[6], history: junk, tasks: junk, reminders: junk })],
    ['server error', () => new Response(KEY, { status: 500 })], ['refused', () => Response.json({ error: { deep: true } }, { status: 400 })],
    ['redirect', () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } })],
    ['connection lost', () => { throw new TypeError('fetch failed'); }],
  ];
  for (const [name, make] of answers) {
    answer = make;
    for (const request of [
      () => fetch(origin + '/api/garage/vehicles?units=km&volume=L'), () => fetch(origin + '/api/admin/garage/cars'), () => fetch(base + '/garage-vehicle'),
      () => fetch(base + '/garage-vehicle/fuel-summary'), () => fetch(base + '/garage-checklist?marginKm=100'), () => fetch(base + '/garage-return'),
      () => post(base + '/garage-return', { carId: 'car-1', fillUpIds: [cost.id], odometer: 10 }), () => post(base + '/fuel-estimate', {}),
      () => post(base + '/garage-vehicle', { carId: 'car-1', distanceUnit: 'km', volumeUnit: 'L' }, 'PUT'),
    ]) {
      const response = await request(), text = await response.text();
      assert.notEqual(response.status, 500, `${name}: ${response.url}`);
      assert.doesNotThrow(() => JSON.parse(text), `${name}: ${response.url}`);
      assert.ok(!text.includes(KEY), `${name}: ${response.url} shows the key`);
    }
    for (const path of ['', '/days', '/costs', '/lifecycle', '/checklist']) assert.equal((await fetch(base + path)).status, 200, `${name}: ${path} still works`);
  }
});

test('people on a trip see the car, not its VIN, plate, insurance or prices', async t => {
  const secret = { vin: 'V1', plate: 'P1', policyNo: 'N1', insurer: 'I1', purchasePrice: 1, docs: [{ id: 'd' }] };
  const { base, post } = await start(t, () => Response.json({ car: { id: 'car-1', make: 'Make', model: 'Wagon', odometer: 5, ...secret }, history: [] }));
  for (const response of [await fetch(base + '/garage-vehicle'), await post(base + '/garage-vehicle', { carId: 'car-1', distanceUnit: 'km' }, 'PUT')]) {
    assert.deepEqual((await response.json() as { car: unknown }).car, { id: 'car-1', make: 'Make', model: 'Wagon', odometer: 5 });
  }
});

test('an endless answer is cut off at the limit, and a car ID cannot climb to another route', async () => {
  let sent = 0, cancelled = false;
  const endless = () => new Response(new ReadableStream({ pull(c) { sent += 65536; c.enqueue(new Uint8Array(65536)); }, cancel() { cancelled = true; } }));
  const urls: string[] = [];
  const client = new GarageClient(() => ({ baseUrl: 'https://garage.example.test', apiKey: KEY }), async url => { urls.push(String(url)); return endless(); });
  await assert.rejects(client.cars(), /too large/);
  assert.ok(sent < 4 * 1024 * 1024 && cancelled, `stopped after ${sent} bytes`);
  urls.length = 0;
  for (const id of ['', '.', '..']) await assert.rejects(client.addOdometer(id, 1), /ID is invalid/);
  assert.deepEqual(urls, []);
  await assert.rejects(client.car('../../x?y#z'));
  assert.deepEqual(urls, ['https://garage.example.test/api/v1/cars/..%2F..%2Fx%3Fy%23z']);
});
