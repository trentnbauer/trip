import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { openTripGarageVehicleStore } from './garage-vehicle-store.ts';
import { parseTripCreate } from './validation.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Garage vehicle API', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};
const garage = {
  status: async () => ({ configured: true, connected: true }),
  test: async () => ({ connected: true }),
  cars: async () => [{ id: 'car-1' }],
  car: async (id: string) => ({ car: { id, year: 1985, make: 'Mercedes-Benz', model: '230E' }, history: [] }),
  fuelSummary: async (_id: string, units: 'km' | 'mi') => ({ distanceUnit: units, volumeUnit: units === 'km' ? 'L' : 'gal', economy: null, lastPriceByGrade: [] }),
};

test('links a trip to a verified Garage car and exposes its fuel summary', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-garage-vehicle-api-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), links = openTripGarageVehicleStore(path), trip = trips.create(tripInput());
  const server = createServer(createHandler({ tripStore: trips, garageVehicleStore: links, garageAdmin: garage })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { links.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${trip.id}/garage-vehicle`;
  assert.deepEqual(await (await fetch(endpoint)).json(), { linked: false, declined: false });
  const put = await fetch(endpoint, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ carId: 'car-1', distanceUnit: 'km', volumeUnit: 'L' }) });
  assert.equal(put.status, 200);
  const linked = await put.json() as { carLabel: string; carId: string; volumeUnit: string };
  assert.equal(linked.carId, 'car-1');
  assert.equal(linked.volumeUnit, 'L');
  assert.equal(linked.carLabel, '1985 Mercedes-Benz 230E');
  const get = await (await fetch(endpoint)).json() as { available: boolean; car: { model: string } };
  assert.equal(get.available, true);
  assert.equal(get.car.model, '230E');
  const origin = new URL(endpoint).origin;
  const list = await (await fetch(origin + '/api/trips')).json() as { garageCars: Record<string, unknown> };
  assert.deepEqual(list.garageCars, { [trip.id]: { id: 'car-1', label: '1985 Mercedes-Benz 230E' } });
  const journal = await fetch(origin + '/journal?car=car-1');
  assert.equal(journal.status, 200, 'Garage opens the journal at this address');
  assert.match(journal.headers.get('content-type') ?? '', /text\/html/);
  const fuel = await (await fetch(endpoint + '/fuel-summary')).json() as { distanceUnit: string; volumeUnit: string; metricInputs: { consumptionLitresPer100Km: number | null; fuelPricePerLitre: number | null } };
  assert.equal(fuel.distanceUnit, 'km');
  assert.equal(fuel.volumeUnit, 'L');
  assert.equal(fuel.metricInputs.consumptionLitresPer100Km, null);
  assert.equal(fuel.metricInputs.fuelPricePerLitre, null);
  assert.equal((await fetch(endpoint, { method: 'DELETE' })).status, 200);
  assert.deepEqual(await (await fetch(endpoint)).json(), { linked: false, declined: true });
});

test('rejects missing Garage car IDs and unsupported distance units', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-garage-vehicle-validation-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), links = openTripGarageVehicleStore(path), trip = trips.create(tripInput());
  const server = createServer(createHandler({ tripStore: trips, garageVehicleStore: links, garageAdmin: garage })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { links.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const endpoint = `http://127.0.0.1:${address.port}/api/trips/${trip.id}/garage-vehicle`;
  assert.equal((await fetch(endpoint, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ distanceUnit: 'km' }) })).status, 400);
  assert.equal((await fetch(endpoint, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ carId: 'car-1', distanceUnit: 'yards' }) })).status, 400);
  assert.equal((await fetch(endpoint, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ carId: 'car-1', distanceUnit: 'mi' }) })).status, 400);
});
