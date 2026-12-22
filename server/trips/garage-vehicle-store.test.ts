import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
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
  const first = links.set(trip.id, 'car-1', '1985 Mercedes-Benz 230E', 'km', 'L');
  assert.equal(first.distanceUnit, 'km');
  assert.equal(first.volumeUnit, 'L');
  const updated = links.set(trip.id, 'car-2', '2010 Holden Commodore', 'mi', 'us_gal');
  assert.equal(updated.carId, 'car-2');
  assert.equal(updated.distanceUnit, 'mi');
  assert.equal(updated.volumeUnit, 'us_gal');
  assert.equal(links.get(trip.id)?.carLabel, '2010 Holden Commodore');
  assert.equal(links.declined(trip.id), false);
  assert.equal(links.delete(trip.id), true);
  assert.equal(links.get(trip.id), undefined);
  assert.equal(links.declined(trip.id), true, 'going without a car is remembered');
  links.set(trip.id, 'car-1', 'Car 1', 'km', 'L');
  assert.equal(links.declined(trip.id), false);
});

test('deletes the trip vehicle link when its trip is deleted', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-garage-link-delete-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), links = openTripGarageVehicleStore(path);
  t.after(() => { links.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = trips.create(tripInput());
  links.set(trip.id, 'car-1', 'Car 1', 'km', 'L');
  trips.delete(trip.id);
  assert.equal(links.get(trip.id), undefined);
});


test('migrates existing Garage links without guessing mile-based gallon types', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-garage-link-migration-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path);
  t.after(() => { trips.close(); rmSync(dir, { recursive: true, force: true }); });
  const metricTrip = trips.create(tripInput()), imperialTrip = trips.create(tripInput());
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE trip_garage_vehicles (
    trip_id TEXT PRIMARY KEY NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    car_id TEXT NOT NULL, car_label TEXT NOT NULL, distance_unit TEXT NOT NULL,
    linked_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`);
  const insert = db.prepare('INSERT INTO trip_garage_vehicles VALUES (?, ?, ?, ?, ?, ?)');
  insert.run(metricTrip.id, 'metric-car', 'Metric car', 'km', '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z');
  insert.run(imperialTrip.id, 'mile-car', 'Mile car', 'mi', '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z');
  db.close();
  const links = openTripGarageVehicleStore(path);
  t.after(() => links.close());
  assert.equal(links.get(metricTrip.id)?.volumeUnit, 'L');
  assert.equal(links.get(imperialTrip.id)?.volumeUnit, null);
});
