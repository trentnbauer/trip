import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openTripStore } from './store.ts';
import { openTripGarageVehicleStore } from './garage-vehicle-store.ts';
import { parseTripCreate } from './validation.ts';

const tripInput = () => {
  const result = parseTripCreate({ name: 'Garage link', startDate: '2027-03-12', endDate: '2027-03-13',
    startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 }, preferences: {} });
  if (!result.ok) throw new Error('Test trip input is invalid.');
  return result.value;
};

test('stores one Garage car reference and explicit distance units per trip', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-garage-link-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), links = openTripGarageVehicleStore(path);
  t.after(() => { links.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = trips.create(tripInput());
  const first = links.set(trip.id, 'car-1', '1985 Mercedes-Benz 230E', 'km');
  assert.equal(first.distanceUnit, 'km');
  const updated = links.set(trip.id, 'car-2', '2010 Holden Commodore', 'mi');
  assert.equal(updated.carId, 'car-2');
  assert.equal(updated.distanceUnit, 'mi');
  assert.equal(links.get(trip.id)?.carLabel, '2010 Holden Commodore');
  assert.equal(links.delete(trip.id), true);
  assert.equal(links.get(trip.id), undefined);
});

test('deletes the trip vehicle link when its trip is deleted', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-garage-link-delete-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), links = openTripGarageVehicleStore(path);
  t.after(() => { links.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = trips.create(tripInput());
  links.set(trip.id, 'car-1', 'Car 1', 'km');
  trips.delete(trip.id);
  assert.equal(links.get(trip.id), undefined);
});
