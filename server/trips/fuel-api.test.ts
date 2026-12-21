import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { openTripGarageVehicleStore } from './garage-vehicle-store.ts';
import type { GarageFuelSummary } from '../garage-fuel.ts';
import { parseTripCreate } from './validation.ts';

async function startFuelApi(t: { after(fn: () => void | Promise<void>): void }, includeRoute = true, garageConfig?: { distanceUnit: 'km' | 'mi'; volumeUnit: 'L' | 'us_gal' | 'imp_gal'; summary: GarageFuelSummary }) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-fuel-api-'));
  const databasePath = join(directory, 'trips.sqlite');
  const store = openTripStore(databasePath);
  const garageVehicles = garageConfig ? openTripGarageVehicleStore(databasePath) : undefined;
  const parsed = parseTripCreate({
    name: 'Fuel estimate test',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 },
  });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = store.create(parsed.value);
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const stop = store.createStop({
    name: 'Finish', category: 'attraction',
    location: { label: 'Finish', latitude: -38.1, longitude: 145.2 },
    durationMinutes: 15, origin: 'manual',
  });
  store.addStopToDay(day.id, stop.id, 1);
  if (includeRoute) {
    store.replaceRouteLegs(day.id, [{
      order: 1,
      toStopId: stop.id,
      fromLocation: trip.startLocation,
      toLocation: stop.location,
      distanceMetres: 120_000,
      durationSeconds: 3600,
      provider: 'test-router',
      calculatedAt: '2026-12-20T00:00:00.000Z',
    }]);
  }
  if (garageConfig) garageVehicles!.set(trip.id, 'garage-car-1', 'Test vehicle', garageConfig.distanceUnit, garageConfig.volumeUnit);
  const garageAdmin = garageConfig ? {
    status: () => ({ configured: true, connected: true }),
    test: async () => ({ ok: true, cars: 1, ms: 1 }),
    cars: async () => [],
    car: async () => ({ car: { id: 'garage-car-1' }, history: [] }),
    fuelSummary: async () => garageConfig.summary,
  } : undefined;
  const server = createServer(createHandler({ tripStore: store, garageVehicleStore: garageVehicles, garageAdmin })).listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    garageVehicles?.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return { base: 'http://127.0.0.1:' + address.port, tripId: trip.id };
}

const json = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('calculates fuel from saved route-leg distance and user-supplied vehicle data', async t => {
  const { base, tripId } = await startFuelApi(t);
  const response = await fetch(base + '/api/trips/' + tripId + '/fuel-estimate', json({
    consumptionLitresPer100Km: 8.5,
    fuelPricePerLitre: 1.85,
  }));
  assert.equal(response.status, 200);
  const body = await response.json() as { fuelEstimate: {
    distanceKm: number; distanceMetres: number; estimatedLitres: number; estimatedCost: number;
    routeLegCount: number; consumptionLitresPer100Km: number; fuelPricePerLitre: number;
  } };
  assert.equal(body.fuelEstimate.distanceKm, 120);
  assert.equal(body.fuelEstimate.distanceMetres, 120_000);
  assert.equal(body.fuelEstimate.estimatedLitres, 10.2);
  assert.equal(body.fuelEstimate.estimatedCost, 18.87);
  assert.equal(body.fuelEstimate.routeLegCount, 1);
  assert.equal(body.fuelEstimate.consumptionLitresPer100Km, 8.5);
  assert.equal(body.fuelEstimate.fuelPricePerLitre, 1.85);
});

test('rejects invalid fuel inputs and unsupported methods', async t => {
  const { base, tripId } = await startFuelApi(t);
  const endpoint = base + '/api/trips/' + tripId + '/fuel-estimate';
  const invalid = await fetch(endpoint, json({ consumptionLitresPer100Km: 0, fuelPricePerLitre: 1.85 }));
  assert.equal(invalid.status, 400);
  const wrongMethod = await fetch(endpoint);
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
});

test('returns an actionable response when route estimates are missing', async t => {
  const { base, tripId } = await startFuelApi(t, false);
  const response = await fetch(base + '/api/trips/' + tripId + '/fuel-estimate', json({
    consumptionLitresPer100Km: 8.5,
    fuelPricePerLitre: 1.85,
  }));
  assert.equal(response.status, 422);
  assert.match((await response.json() as { error: string }).error, /route estimates/i);
});


test('uses a linked Garage car fuel summary when manual values are omitted', async t => {
  const { base, tripId } = await startFuelApi(t, true, {
    distanceUnit: 'km', volumeUnit: 'L',
    summary: {
      distanceUnit: 'km', volumeUnit: 'L',
      economy: { value: 8.5, unit: 'L/100km', fillupRecordIds: ['fill-1', 'fill-2'] },
      usualGrade: '95 RON',
      lastPriceByGrade: [{ grade: '95 RON', pricePerUnit: 1.85, recordId: 'fill-2', date: '2026-12-20' }],
    },
  });
  const response = await fetch(base + '/api/trips/' + tripId + '/fuel-estimate', json({}));
  assert.equal(response.status, 200);
  const body = await response.json() as { fuelEstimate: {
    estimatedLitres: number; estimatedCost: number; consumptionSource: string; fuelPriceSource: string;
    garageSource: { carId: string; fuelGrade: string; fillupRecordIds: string[] };
  } };
  assert.equal(body.fuelEstimate.estimatedLitres, 10.2);
  assert.equal(body.fuelEstimate.estimatedCost, 18.87);
  assert.equal(body.fuelEstimate.consumptionSource, 'garage');
  assert.equal(body.fuelEstimate.fuelPriceSource, 'garage');
  assert.equal(body.fuelEstimate.garageSource.carId, 'garage-car-1');
  assert.equal(body.fuelEstimate.garageSource.fuelGrade, '95 RON');
  assert.deepEqual(body.fuelEstimate.garageSource.fillupRecordIds, ['fill-1', 'fill-2']);
});

test('converts an explicitly selected US gallon Garage vehicle into metric fuel inputs', async t => {
  const { base, tripId } = await startFuelApi(t, true, {
    distanceUnit: 'mi', volumeUnit: 'us_gal',
    summary: {
      distanceUnit: 'mi', volumeUnit: 'gal',
      economy: { value: 25, unit: 'mpg', fillupRecordIds: ['fill-3'] },
      usualGrade: 'Premium',
      lastPriceByGrade: [{ grade: 'Premium', pricePerUnit: 3.5, recordId: 'fill-3', date: '2026-12-20' }],
    },
  });
  const response = await fetch(base + '/api/trips/' + tripId + '/fuel-estimate', json({}));
  assert.equal(response.status, 200);
  const body = await response.json() as { fuelEstimate: { consumptionLitresPer100Km: number; fuelPricePerLitre: number } };
  assert.equal(body.fuelEstimate.consumptionLitresPer100Km, 9.41);
  assert.equal(body.fuelEstimate.fuelPricePerLitre, 0.9246);
});

test('allows a manual value to override only one Garage-derived fuel input', async t => {
  const { base, tripId } = await startFuelApi(t, true, {
    distanceUnit: 'km', volumeUnit: 'L',
    summary: {
      distanceUnit: 'km', volumeUnit: 'L',
      economy: { value: 8.5, unit: 'L/100km', fillupRecordIds: ['fill-1'] },
      usualGrade: '95 RON',
      lastPriceByGrade: [{ grade: '95 RON', pricePerUnit: 1.85, recordId: 'fill-1', date: '2026-12-20' }],
    },
  });
  const response = await fetch(base + '/api/trips/' + tripId + '/fuel-estimate', json({ fuelPricePerLitre: 2 }));
  assert.equal(response.status, 200);
  const body = await response.json() as { fuelEstimate: { consumptionSource: string; fuelPriceSource: string; fuelPricePerLitre: number } };
  assert.equal(body.fuelEstimate.consumptionSource, 'garage');
  assert.equal(body.fuelEstimate.fuelPriceSource, 'manual');
  assert.equal(body.fuelEstimate.fuelPricePerLitre, 2);
});
