import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

const validInput = () => {
  const result = parseTripCreate({
    name: 'Coastal weekend',
    startDate: '2027-03-12',
    endDate: '2027-03-14',
    startLocation: { label: 'Example town', latitude: -37.8, longitude: 144.9 },
    preferences: { interests: ['coastal', 'photography'] },
  });
  if (!result.ok) throw new Error('Test input is invalid.');
  return result.value;
};

test('creates, reads, updates and deletes trips', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const created = store.create(validInput());
  assert.match(created.id, /^[0-9a-f-]{36}$/);
  assert.equal(created.status, 'draft');
  assert.deepEqual(store.get(created.id), created);
  assert.equal(store.get('missing'), undefined);
  assert.equal(store.list().length, 1);

  assert.equal(store.update({ ...created, name: 'Updated weekend', status: 'planned' }), true);
  const updated = store.get(created.id);
  assert.equal(updated?.name, 'Updated weekend');
  assert.equal(updated?.status, 'planned');
  assert.equal(typeof updated?.updatedAt, 'string');

  assert.equal(store.update({ ...created, id: 'missing' }), false);
  assert.equal(store.delete(created.id), true);
  assert.equal(store.delete(created.id), false);
  assert.deepEqual(store.list(), []);
});

test('persists trips after the database is closed and reopened', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-'));
  const databasePath = join(directory, 'trips.sqlite');
  const first = openTripStore(databasePath);
  const created = first.create(validInput());
  first.close();

  const second = openTripStore(databasePath);
  t.after(() => { second.close(); rmSync(directory, { recursive: true, force: true }); });
  assert.deepEqual(second.get(created.id), created);
});

test('refuses to open a database created by a newer schema version', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'trips.sqlite');
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA user_version = 99');
  db.close();

  assert.throws(() => openTripStore(databasePath), /newer than this app supports/);
});


test('migrates a version 1 database to version 2 without losing trips', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-v1-'));
  const databasePath = join(directory, 'trips.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = validInput();
  const db = new DatabaseSync(databasePath);
  db.exec(`
    CREATE TABLE trips (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
      status TEXT NOT NULL CHECK (status IN ('draft', 'planned', 'completed', 'archived')),
      start_date TEXT, end_date TEXT, start_location TEXT NOT NULL, end_location TEXT,
      preferences TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX trips_updated_at_idx ON trips(updated_at DESC);
    PRAGMA user_version = 1;
  `);
  db.prepare(`
    INSERT INTO trips (id, name, status, start_date, end_date, start_location, end_location, preferences, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('existing-trip', input.name, 'draft', input.startDate ?? null, input.endDate ?? null,
    JSON.stringify(input.startLocation), input.endLocation ? JSON.stringify(input.endLocation) : null,
    JSON.stringify(input.preferences), '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z');
  db.close();

  const store = openTripStore(databasePath);
  t.after(() => store.close());
  assert.equal(store.get('existing-trip')?.name, input.name);
  const check = new DatabaseSync(databasePath);
  assert.equal((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 2);
  check.close();
});

test('persists trip days, stops and their day associations', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-itinerary-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  const day = store.createDay(trip.id, {
    dayNumber: 1,
    date: '2027-03-12',
    startLocation: trip.startLocation,
    notes: 'Allow time for photographs.',
  });
  const first = store.createStop({
    name: 'Example lookout', category: 'scenic_lookout',
    location: { label: 'Example ridge', latitude: -37.7, longitude: 144.8 },
    durationMinutes: 30, origin: 'manual',
  });
  const second = store.createStop({
    name: 'Example cafe', category: 'cafe',
    location: { label: 'Example village', latitude: -37.8, longitude: 144.9 },
    durationMinutes: 45, origin: 'manual',
  });
  store.addStopToDay(day.id, first.id, 1);
  store.addStopToDay(day.id, second.id, 2);

  assert.deepEqual(store.getDay(trip.id, day.id), day);
  assert.deepEqual(store.listDays(trip.id), [day]);
  assert.deepEqual(store.getStop(first.id), first);
  assert.deepEqual(store.listDayStops(day.id).map(item => item.stop.id), [first.id, second.id]);
});

test('reorders persisted day stops and keeps the associations intact', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-order-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const stops = ['A', 'B', 'C'].map(name => store.createStop({
    name, category: 'attraction', location: { label: name, latitude: 1, longitude: 2 },
    durationMinutes: 10, origin: 'manual',
  }));
  stops.forEach((stop, index) => store.addStopToDay(day.id, stop.id, index + 1));

  const result = store.reorderDayStops(day.id, [stops[2].id, stops[0].id, stops[1].id]);
  assert.deepEqual(result.map(item => [item.stopId, item.order]), [
    [stops[2].id, 1], [stops[0].id, 2], [stops[1].id, 3],
  ]);
  assert.deepEqual(store.listDayStops(day.id).map(item => item.stop.name), ['C', 'A', 'B']);
  assert.throws(() => store.reorderDayStops(day.id, [stops[0].id, stops[0].id, stops[2].id]), /duplicate stop IDs/i);
});

test('updates and deletes trip days and stops with association cleanup', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-cleanup-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  const day = store.createDay(trip.id, { dayNumber: 1, notes: 'Original' });
  const stop = store.createStop({
    name: 'Example rest stop', category: 'rest',
    location: { label: 'Example', latitude: 1, longitude: 2 },
    durationMinutes: 5, origin: 'manual',
  });
  store.addStopToDay(day.id, stop.id, 1);

  assert.equal(store.updateDay({ ...day, notes: 'Updated' }), true);
  assert.equal(store.getDay(trip.id, day.id)?.notes, 'Updated');
  assert.equal(store.updateStop({ ...stop, name: 'Updated rest stop' }), true);
  assert.equal(store.getStop(stop.id)?.name, 'Updated rest stop');
  assert.equal(store.removeStopFromDay(day.id, stop.id), true);
  assert.deepEqual(store.listDayStops(day.id), []);
  store.addStopToDay(day.id, stop.id, 1);
  assert.equal(store.deleteStop(stop.id), true);
  assert.deepEqual(store.listDayStops(day.id), []);
  assert.equal(store.deleteDay(trip.id, day.id), true);
  assert.equal(store.getDay(trip.id, day.id), undefined);
});

test('enforces unique trip days and unique stop positions within a day', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-constraints-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  assert.throws(() => store.createDay(trip.id, { dayNumber: 1, notes: '' }));
  const first = store.createStop({
    name: 'First', category: 'rest', location: { label: 'A', latitude: 1, longitude: 2 },
    durationMinutes: 1, origin: 'manual',
  });
  const second = store.createStop({
    name: 'Second', category: 'rest', location: { label: 'B', latitude: 2, longitude: 3 },
    durationMinutes: 1, origin: 'manual',
  });
  store.addStopToDay(day.id, first.id, 1);
  assert.throws(() => store.addStopToDay(day.id, second.id, 1));
  assert.throws(() => store.addStopToDay(day.id, first.id, 2));
  assert.throws(() => store.addStopToDay(day.id, second.id, 0), /positive whole number/i);
});
