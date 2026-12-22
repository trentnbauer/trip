import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { handleGarageAdminApi, handleGarageVehiclesApi, type GarageAdminService } from './garage-api.ts';

function serverFor(service: GarageAdminService) {
  return createServer((req, res) => {
    void handleGarageAdminApi(req, res, service).then(handled => {
      if (!handled && !res.headersSent) res.writeHead(404).end();
    });
  });
}

test('exposes configured status, connection test and read-only car routes', async t => {
  const service: GarageAdminService = {
    status: () => ({ configured: true, address: 'https://garage.example.test', keySet: true }),
    test: async () => ({ ok: true, cars: 2, ms: 12 }),
    cars: async () => [{ id: 'car-1' }, { id: 'car-2' }],
    car: async id => ({ car: { id }, history: [], reminders: [], parts: [], notes: [], tasks: [] }),
    fuelSummary: async (_id, units) => ({ distanceUnit: units, volumeUnit: units === 'km' ? 'L' : 'gal', economy: { value: 8.2, unit: units === 'km' ? 'L/100km' : 'mpg', fillupRecordIds: ['f1'] }, lastPriceByGrade: [], usualGrade: '95 RON' }),
  };
  const server = serverFor(service).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const origin = `http://127.0.0.1:${address.port}`;
  assert.deepEqual(await (await fetch(origin + '/api/admin/garage/status')).json(), { configured: true, address: 'https://garage.example.test', keySet: true });
  assert.deepEqual(await (await fetch(origin + '/api/admin/garage/test', { method: 'POST' })).json(), { ok: true, cars: 2, ms: 12 });
  assert.deepEqual(await (await fetch(origin + '/api/admin/garage/cars')).json(), { cars: [{ id: 'car-1' }, { id: 'car-2' }] });
  assert.deepEqual(await (await fetch(origin + '/api/admin/garage/cars/car-1')).json(), { car: { id: 'car-1' }, history: [], reminders: [], parts: [], notes: [], tasks: [] });
  assert.deepEqual(await (await fetch(origin + '/api/admin/garage/cars/car-1/fuel-summary?units=km')).json(), { distanceUnit: 'km', volumeUnit: 'L', economy: { value: 8.2, unit: 'L/100km', fillupRecordIds: ['f1'] }, lastPriceByGrade: [], usualGrade: '95 RON' });
  assert.equal((await fetch(origin + '/api/admin/garage/cars/car-1/fuel-summary?units=unknown')).status, 400);
});

test('returns a gateway error when the upstream Garage is unavailable', async t => {
  const service: GarageAdminService = {
    status: () => ({ configured: true }), test: async () => ({ ok: false, cars: 0, ms: 1 }),
    cars: async () => { throw new Error('Could not connect to Garage.'); },
    car: async () => ({}), fuelSummary: async () => ({ distanceUnit: 'km', volumeUnit: 'L', economy: null, lastPriceByGrade: [] }),
  };
  const server = serverFor(service).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const response = await fetch(`http://127.0.0.1:${address.port}/api/admin/garage/cars`);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'Could not connect to Garage.' });
});

test('lists Garage cars with the fuel economy from their fill-ups, in litres per 100 km', async t => {
  const service: GarageAdminService = {
    status: () => ({ configured: true }), test: async () => ({ ok: true, cars: 3, ms: 1 }),
    cars: async () => [{ id: 'car-1', year: 2019, make: 'Make', model: 'Wagon', specs: { fluids: [{ system: 'Fuel tank', capacity: '55 L' }] } }, { id: 'car-2', name: 'Ute' }, { id: 'car-3' }, 'junk'],
    car: async () => ({}),
    fuelSummary: async (id, units) => {
      if (id === 'car-3') throw new Error('No records.');
      return { distanceUnit: units, volumeUnit: units === 'km' ? 'L' : 'gal', economy: id === 'car-1' ? { value: units === 'km' ? 8.2 : 30, unit: units === 'km' ? 'L/100km' : 'mpg', fillupRecordIds: [] } : null, lastPriceByGrade: [] };
    },
  };
  const server = createServer((req, res) => { void handleGarageVehiclesApi(req, res, service).then(handled => { if (!handled) res.writeHead(404).end(); }); }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const origin = `http://127.0.0.1:${address.port}/api/garage/vehicles`;
  assert.deepEqual((await (await fetch(origin + '?units=km&volume=L')).json()).vehicles, [
    { id: 'car-1', label: '2019 Make Wagon', consumptionLitresPer100Km: 8.2, tankLitres: 55 },
    { id: 'car-2', label: 'Ute', consumptionLitresPer100Km: null, tankLitres: null },
    { id: 'car-3', label: 'car-3', consumptionLitresPer100Km: null, tankLitres: null },
  ]);
  // 30 US mpg is about 7.84 L/100 km.
  assert.equal((await (await fetch(origin + '?units=mi&volume=us_gal')).json()).vehicles[0].consumptionLitresPer100Km, 7.84);
  assert.equal((await fetch(origin + '?units=km&volume=us_gal')).status, 400);
  assert.equal((await fetch(origin)).status, 400);
});
