import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

async function startFuelApi(t: { after(fn: () => void | Promise<void>): void }, includeRoute = true) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-fuel-api-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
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
  const server = createServer(createHandler({ tripStore: store })).listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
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
