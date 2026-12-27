import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openTripCostStore } from './costs.ts';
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


test('migrates a version 1 database to the current schema without losing trips', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-v1-'));
  const databasePath = join(directory, 'trips.sqlite');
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
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  assert.equal(store.get('existing-trip')?.name, input.name);
  assert.match(store.get('existing-trip')?.shortId ?? '', /^[a-z2-9]{8}$/, 'a trip from before short ids gets one');
  const check = new DatabaseSync(databasePath);
  assert.equal((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 28);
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


test('migrates a version 2 database to the current schema', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-v2-'));
  const databasePath = join(directory, 'trips.sqlite');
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
    CREATE TABLE trip_days (
      id TEXT PRIMARY KEY NOT NULL, trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      day_number INTEGER NOT NULL CHECK (day_number BETWEEN 1 AND 366), date TEXT,
      start_location TEXT, end_location TEXT, notes TEXT NOT NULL DEFAULT '', UNIQUE (trip_id, day_number)
    );
    CREATE INDEX trip_days_trip_idx ON trip_days(trip_id, day_number);
    CREATE TABLE stops (
      id TEXT PRIMARY KEY NOT NULL, place_id TEXT,
      name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
      category TEXT NOT NULL CHECK (category IN ('attraction', 'scenic_lookout', 'beach', 'photography', 'cafe', 'lunch', 'dinner', 'accommodation', 'fuel', 'rest')),
      location TEXT NOT NULL, description TEXT,
      duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 0 AND 1440),
      notes TEXT, origin TEXT NOT NULL CHECK (origin IN ('manual', 'generated', 'imported'))
    );
    CREATE INDEX stops_place_idx ON stops(place_id);
    CREATE TABLE trip_day_stops (
      id TEXT PRIMARY KEY NOT NULL,
      trip_day_id TEXT NOT NULL REFERENCES trip_days(id) ON DELETE CASCADE,
      stop_id TEXT NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
      visit_order INTEGER NOT NULL CHECK (visit_order > 0),
      planned_arrival TEXT, planned_departure TEXT,
      locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
      UNIQUE (trip_day_id, stop_id), UNIQUE (trip_day_id, visit_order)
    );
    CREATE INDEX trip_day_stops_day_idx ON trip_day_stops(trip_day_id, visit_order);
    PRAGMA user_version = 2;
  `);
  db.close();

  const store = openTripStore(databasePath);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const check = new DatabaseSync(databasePath);
  assert.equal((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 28);
  check.close();
  assert.deepEqual(store.listRouteLegs('no-day'), []);
});

test('persists ordered route legs and replaces the current route atomically', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-routes-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const first = store.createStop({
    name: 'First', category: 'attraction', location: { label: 'First', latitude: -37.7, longitude: 144.8 },
    durationMinutes: 10, origin: 'manual',
  });
  const second = store.createStop({
    name: 'Second', category: 'attraction', location: { label: 'Second', latitude: -37.8, longitude: 144.9 },
    durationMinutes: 15, origin: 'manual',
  });
  store.addStopToDay(day.id, first.id, 1);
  store.addStopToDay(day.id, second.id, 2);
  const endLocation = { label: 'Example finish', latitude: -38, longitude: 145 };

  const route = [
    { order: 1, toStopId: first.id, fromLocation: trip.startLocation, toLocation: first.location, distanceMetres: 2500, durationSeconds: 300, provider: 'test-router', calculatedAt: '2027-01-01T00:00:00.000Z' },
    { order: 2, fromStopId: first.id, toStopId: second.id, fromLocation: first.location, toLocation: second.location, distanceMetres: 5000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2027-01-01T00:00:00.000Z', geometry: 'encoded-route', tollMetres: 1800 },
    { order: 3, fromStopId: second.id, fromLocation: second.location, toLocation: endLocation, distanceMetres: 3200, durationSeconds: 420, provider: 'test-router', calculatedAt: '2027-01-01T00:00:00.000Z' },
  ];
  const saved = store.replaceRouteLegs(day.id, route);
  assert.deepEqual(saved.map(item => item.order), [1, 2, 3]);
  assert.deepEqual(store.listRouteLegs(day.id), saved);
  assert.equal(saved[1].geometry, 'encoded-route');
  assert.equal(saved[1].tollMetres, 1800);
  assert.equal('tollMetres' in saved[0], false, 'unknown stays unknown');
  assert.equal(store.replaceRouteLegs(day.id, [{ ...route[0], tollMetres: Number.NaN }])[0].tollMetres, undefined, 'a nonsense value is not stored');
  store.replaceRouteLegs(day.id, route);

  const replacement = store.replaceRouteLegs(day.id, [{ ...route[1], order: 1 }]);
  assert.equal(replacement.length, 1);
  assert.equal(store.listRouteLegs(day.id).length, 1);
  assert.equal(replacement[0].fromStopId, first.id);
});

test('rejects route legs with invalid order, stop references or measurements', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-route-validation-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const stop = store.createStop({
    name: 'Associated', category: 'rest', location: { label: 'Here', latitude: 1, longitude: 2 },
    durationMinutes: 5, origin: 'manual',
  });
  store.addStopToDay(day.id, stop.id, 1);
  const leg = {
    order: 1, toStopId: stop.id, fromLocation: trip.startLocation, toLocation: stop.location,
    distanceMetres: 100, durationSeconds: 60, provider: 'test', calculatedAt: '2027-01-01T00:00:00.000Z',
  };
  assert.throws(() => store.replaceRouteLegs(day.id, [{ ...leg, order: 2 }]), /contiguous sequence/i);
  assert.throws(() => store.replaceRouteLegs(day.id, [{ ...leg, toStopId: 'other-day-stop' }]), /belong to the selected trip day/i);
  assert.throws(() => store.replaceRouteLegs(day.id, [{ ...leg, distanceMetres: -1 }]), /finite non-negative/i);
  assert.throws(() => store.replaceRouteLegs('missing-day', []), /Trip day does not exist/i);
  assert.deepEqual(store.listRouteLegs(day.id), []);
});

test('keeps route endpoint location snapshots when a referenced stop is deleted', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-route-delete-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const first = store.createStop({
    name: 'First', category: 'rest', location: { label: 'First', latitude: 1, longitude: 2 },
    durationMinutes: 5, origin: 'manual',
  });
  const second = store.createStop({
    name: 'Second', category: 'rest', location: { label: 'Second', latitude: 2, longitude: 3 },
    durationMinutes: 5, origin: 'manual',
  });
  store.addStopToDay(day.id, first.id, 1);
  store.addStopToDay(day.id, second.id, 2);
  store.replaceRouteLegs(day.id, [{
    order: 1, fromStopId: first.id, toStopId: second.id,
    fromLocation: first.location, toLocation: second.location,
    distanceMetres: 100, durationSeconds: 60, provider: 'test', calculatedAt: '2027-01-01T00:00:00.000Z',
  }]);

  assert.equal(store.deleteStop(first.id), true);
  const saved = store.listRouteLegs(day.id)[0];
  assert.equal(saved.fromStopId, undefined);
  assert.equal(saved.toStopId, second.id);
  assert.deepEqual(saved.fromLocation, first.location);
  assert.equal(store.deleteDay(trip.id, day.id), true);
  assert.deepEqual(store.listRouteLegs(day.id), []);
});


test('creates immutable revision snapshots with increasing per-trip numbers', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-revisions-'));
  const databasePath = join(directory, 'trips.sqlite');
  const store = openTripStore(databasePath);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  const day = store.createDay(trip.id, { dayNumber: 1, notes: 'First version' });
  const stop = store.createStop({
    name: 'Original lookout', category: 'scenic_lookout',
    location: { label: 'Ridge', latitude: -37.8, longitude: 144.9 },
    durationMinutes: 20, origin: 'manual',
  });
  store.addStopToDay(day.id, stop.id, 1);
  store.replaceRouteLegs(day.id, [{
    order: 1, toStopId: stop.id, fromLocation: trip.startLocation, toLocation: stop.location,
    distanceMetres: 1200, durationSeconds: 240, provider: 'test-router',
    calculatedAt: '2027-01-01T00:00:00.000Z',
  }]);

  const first = store.createRevision(trip.id, 'Initial itinerary');
  assert.equal(first.revisionNumber, 4);
  assert.equal(first.reason, 'Initial itinerary');
  assert.equal(first.snapshot.trip.name, trip.name);
  assert.equal(first.snapshot.days[0].day.notes, 'First version');
  assert.equal(first.snapshot.days[0].stops[0].stop.name, 'Original lookout');
  assert.equal(first.snapshot.days[0].routeLegs[0].distanceMetres, 1200);

  store.update({ ...trip, name: 'Changed itinerary' });
  store.updateStop({ ...stop, name: 'Renamed lookout' });
  store.updateDay({ ...day, notes: 'Second version' });
  const second = store.createRevision(trip.id);
  assert.equal(second.revisionNumber, 8);
  assert.equal(second.reason, undefined);

  const revisions = store.listRevisions(trip.id);
  assert.deepEqual(revisions.map(item => item.revisionNumber), [8, 7, 6, 5, 4, 3, 2, 1]);
  assert.equal('snapshot' in revisions[0], false);
  const original = store.getRevision(trip.id, first.id);
  assert.equal(original?.snapshot.trip.name, trip.name);
  assert.equal(original?.snapshot.days[0].stops[0].stop.name, 'Original lookout');
  assert.equal(original?.snapshot.days[0].day.notes, 'First version');
});

test('persists revision snapshots across database reopen', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-revision-reopen-'));
  const databasePath = join(directory, 'trips.sqlite');
  const firstStore = openTripStore(databasePath);
  const trip = firstStore.create(validInput());
  const revision = firstStore.createRevision(trip.id, 'Before edits');
  firstStore.close();

  const reopened = openTripStore(databasePath);
  t.after(() => { reopened.close(); rmSync(directory, { recursive: true, force: true }); });
  assert.equal(reopened.getRevision(trip.id, revision.id)?.snapshot.trip.name, trip.name);
  assert.equal(reopened.listRevisions(trip.id)[0].revisionNumber, 1);
});

test('rejects missing trips and invalid revision reasons', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-revision-invalid-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  assert.throws(() => store.createRevision('missing-trip'), /Trip does not exist/i);
  const trip = store.create(validInput());
  assert.throws(() => store.createRevision(trip.id, ''), /between 1 and 200 characters/i);
  assert.throws(() => store.createRevision(trip.id, 'x'.repeat(201)), /between 1 and 200 characters/i);
});

test('cascades revision history when its trip is deleted', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-revision-delete-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const trip = store.create(validInput());
  store.createRevision(trip.id);
  assert.equal(store.delete(trip.id), true);
  assert.deepEqual(store.listRevisions(trip.id), []);
});


test('restores trip, days, stops and route legs from a revision and snapshots the pre-restore state', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-restore-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  const day = store.createDay(trip.id, { dayNumber: 1, notes: 'Original day' });
  const stop = store.createStop({
    name: 'Original lookout', category: 'scenic_lookout',
    location: { label: 'Original ridge', latitude: -37.8, longitude: 144.9 },
    durationMinutes: 25, origin: 'manual',
  });
  store.addStopToDay(day.id, stop.id, 1);
  store.replaceRouteLegs(day.id, [{
    order: 1, toStopId: stop.id, fromLocation: trip.startLocation, toLocation: stop.location,
    distanceMetres: 1500, durationSeconds: 300, provider: 'test-router',
    calculatedAt: '2027-01-01T00:00:00.000Z',
  }]);
  const revision = store.createRevision(trip.id, 'Before edits');

  store.update({ ...trip, name: 'Changed trip' });
  store.updateDay({ ...day, notes: 'Changed day' });
  store.updateStop({ ...stop, name: 'Changed lookout' });
  assert.equal(store.deleteStop(stop.id), true);
  const addedDay = store.createDay(trip.id, { dayNumber: 2, notes: 'New day' });
  const addedStop = store.createStop({
    name: 'New cafe', category: 'cafe',
    location: { label: 'New village', latitude: -38, longitude: 145 },
    durationMinutes: 40, origin: 'manual',
  });
  store.addStopToDay(addedDay.id, addedStop.id, 1);

  const restored = store.restoreRevision(trip.id, revision.id);
  assert.equal(restored.name, trip.name);
  assert.equal(store.get(trip.id)?.name, trip.name);
  assert.deepEqual(store.listDays(trip.id).map(item => item.id), [day.id]);
  assert.equal(store.getDay(trip.id, day.id)?.notes, 'Original day');
  assert.equal(store.getStop(stop.id)?.name, 'Original lookout');
  assert.deepEqual(store.listDayStops(day.id).map(item => item.stop.id), [stop.id]);
  assert.equal(store.listRouteLegs(day.id)[0].distanceMetres, 1500);
  assert.equal(store.listRouteLegs(addedDay.id).length, 0);

  const revisions = store.listRevisions(trip.id);
  assert.equal(revisions.length, 11);
  assert.equal(revisions[0].revisionNumber, 11);
  assert.equal(revisions[0].reason, 'Before restoring version 4');
  const backup = store.getRevision(trip.id, revisions[0].id);
  assert.equal(backup?.snapshot.trip.name, 'Changed trip');
  assert.equal(backup?.snapshot.days.length, 2);
});

test('rejects restoring a revision that does not belong to the trip', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-restore-missing-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const trip = store.create(validInput());
  assert.throws(() => store.restoreRevision(trip.id, 'missing-revision'), /revision does not exist/i);
});


test('automatically snapshots the previous state before trip and itinerary mutations', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-auto-revisions-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  store.update({ ...trip, name: 'Updated trip' });
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const first = store.createStop({
    name: 'First stop', category: 'attraction',
    location: { label: 'First', latitude: -37.7, longitude: 144.8 },
    durationMinutes: 10, origin: 'manual',
  });
  const second = store.createStop({
    name: 'Second stop', category: 'attraction',
    location: { label: 'Second', latitude: -37.8, longitude: 144.9 },
    durationMinutes: 10, origin: 'manual',
  });
  store.addStopToDay(day.id, first.id, 1);
  store.addStopToDay(day.id, second.id, 2);
  store.updateStop({ ...first, name: 'Updated first stop' });
  store.reorderDayStops(day.id, [second.id, first.id]);
  store.replaceRouteLegs(day.id, [{
    order: 1, toStopId: second.id, fromLocation: trip.startLocation, toLocation: second.location,
    distanceMetres: 1000, durationSeconds: 180, provider: 'test-router',
    calculatedAt: '2027-01-01T00:00:00.000Z',
  }]);
  store.removeStopFromDay(day.id, first.id);
  store.deleteDay(trip.id, day.id);

  const revisions = store.listRevisions(trip.id);
  assert.deepEqual(revisions.map(item => item.revisionNumber), [9, 8, 7, 6, 5, 4, 3, 2, 1]);
  const beforeTripUpdate = store.getRevision(trip.id, revisions.find(item => item.revisionNumber === 1)!.id);
  assert.equal(beforeTripUpdate?.snapshot.trip.name, trip.name);
  const beforeDayCreate = store.getRevision(trip.id, revisions.find(item => item.revisionNumber === 2)!.id);
  assert.equal(beforeDayCreate?.snapshot.days.length, 0);
  const beforeFirstAssociation = store.getRevision(trip.id, revisions.find(item => item.revisionNumber === 3)!.id);
  assert.equal(beforeFirstAssociation?.snapshot.days[0].stops.length, 0);
  const beforeSecondAssociation = store.getRevision(trip.id, revisions.find(item => item.revisionNumber === 4)!.id);
  assert.deepEqual(beforeSecondAssociation?.snapshot.days[0].stops.map(item => item.stop.id), [first.id]);
  const beforeStopUpdate = store.getRevision(trip.id, revisions.find(item => item.revisionNumber === 5)!.id);
  assert.equal(beforeStopUpdate?.snapshot.days[0].stops[0].stop.name, 'First stop');
  const beforeReorder = store.getRevision(trip.id, revisions.find(item => item.revisionNumber === 6)!.id);
  assert.deepEqual(beforeReorder?.snapshot.days[0].stops.map(item => item.stop.id), [first.id, second.id]);
  const beforeRoute = store.getRevision(trip.id, revisions.find(item => item.revisionNumber === 7)!.id);
  assert.equal(beforeRoute?.snapshot.days[0].routeLegs.length, 0);
  const beforeRemove = store.getRevision(trip.id, revisions.find(item => item.revisionNumber === 8)!.id);
  assert.equal(beforeRemove?.snapshot.days[0].stops.length, 2);
  const beforeDayDelete = store.getRevision(trip.id, revisions.find(item => item.revisionNumber === 9)!.id);
  assert.equal(beforeDayDelete?.snapshot.days[0].stops.length, 1);
  assert.equal(store.listDays(trip.id).length, 0);
});

test('applies a generated itinerary atomically while preserving saved stops and revision history', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-apply-suggestion-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  const day = store.createDay(trip.id, { dayNumber: 1, date: '2027-03-12', notes: 'Keep this note.' });
  const saved = store.createStop({
    name: 'Saved lookout', category: 'scenic_lookout',
    location: { label: 'Saved lookout', latitude: -37.7, longitude: 144.8 },
    durationMinutes: 30, origin: 'manual',
  });
  store.addStopToDay(day.id, saved.id, 1);
  const expectedRevision = store.listRevisions(trip.id)[0]?.revisionNumber ?? 0;
  const savedPlaceId = 'saved-stop:' + saved.id;
  const newPlaceId = 'overpass:node:123';
  const applied = store.applyItinerarySuggestion(trip.id, expectedRevision, [{
    dayNumber: 1,
    date: '2027-03-12',
    stops: [
      {
        placeId: savedPlaceId,
        place: {
          id: savedPlaceId, name: saved.name, category: saved.category, location: saved.location,
          source: { provider: 'saved-stop' },
        },
        existingStopId: saved.id,
        durationMinutes: 30,
        plannedArrival: '09:10',
        plannedDeparture: '09:40',
      },
      {
        placeId: newPlaceId,
        place: {
          id: newPlaceId, name: 'New waterfall', category: 'attraction',
          location: { label: 'Waterfall', latitude: -37.71, longitude: 144.81 },
          address: '2 Falls Road', website: 'https://example.org/falls',
          source: { provider: 'overpass' },
        },
        durationMinutes: 45,
        plannedArrival: '10:00',
        plannedDeparture: '10:45',
      },
    ],
    routeLegs: [
      {
        order: 1, toPlaceId: savedPlaceId, fromLocation: trip.startLocation, toLocation: saved.location,
        distanceMetres: 2000, durationSeconds: 600, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z',
      },
      {
        order: 2, fromPlaceId: savedPlaceId, toPlaceId: newPlaceId, fromLocation: saved.location,
        toLocation: { label: 'Waterfall', latitude: -37.71, longitude: 144.81 },
        distanceMetres: 3000, durationSeconds: 900, provider: 'test-router', calculatedAt: '2026-12-20T00:00:00.000Z',
      },
    ],
  }]);

  assert.equal(applied.trip.id, trip.id);
  assert.equal(applied.days[0].day.notes, 'Keep this note.');
  assert.deepEqual(applied.days[0].stops.map(item => [item.stop.id, item.stop.origin, item.association.order]), [
    [saved.id, 'manual', 1],
    [applied.days[0].stops[1].stop.id, 'generated', 2],
  ]);
  assert.equal(applied.days[0].stops[0].stop.durationMinutes, 30);
  assert.equal(applied.days[0].stops[0].association.plannedArrival, '09:10');
  assert.equal(applied.days[0].stops[1].stop.durationMinutes, 45);
  assert.deepEqual(applied.days[0].stops[1].stop.details, {
    address: '2 Falls Road', website: 'https://example.org/falls', source: { provider: 'overpass' },
  }, 'AI stops keep where their place data came from');
  assert.equal(applied.days[0].routeLegs.length, 2);
  assert.equal(applied.days[0].routeLegs[1].fromStopId, saved.id);
  assert.equal(applied.days[0].routeLegs[1].toStopId, applied.days[0].stops[1].stop.id);
  assert.equal(store.listRevisions(trip.id)[0]?.revisionNumber, expectedRevision + 1);
});

test('rejects applying a stale suggestion or one that moves an existing saved stop', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-stale-suggestion-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const trip = store.create(validInput());
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const saved = store.createStop({
    name: 'Manual stop', category: 'attraction',
    location: { label: 'Manual stop', latitude: 1, longitude: 2 },
    durationMinutes: 20, origin: 'manual',
  });
  store.addStopToDay(day.id, saved.id, 1);
  const expectedRevision = store.listRevisions(trip.id)[0]?.revisionNumber ?? 0;
  store.createRevision(trip.id, 'Simulate an edit after suggestion generation');
  const placeId = 'saved-stop:' + saved.id;
  assert.throws(() => store.applyItinerarySuggestion(trip.id, expectedRevision, [{
    dayNumber: 1,
    stops: [{
      placeId, place: { id: placeId, name: saved.name, category: saved.category, location: saved.location, source: { provider: 'saved-stop' } },
      existingStopId: saved.id, durationMinutes: 20,
    }],
    routeLegs: [],
  }]), /changed after this itinerary suggestion/i);
  assert.equal(store.listDayStops(day.id).length, 1);
  assert.equal(store.listDayStops(day.id)[0].stop.id, saved.id);
});

test('duplicates a trip with new IDs while preserving days, stops, route legs and preferences', t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-duplicate-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const source = store.create(validInput());
  const start = source.startLocation;
  const finish = source.endLocation!;
  const firstDay = store.createDay(source.id, {
    dayNumber: 1,
    date: '2027-03-12',
    startLocation: start,
    endLocation: finish,
    notes: 'First day notes',
  });
  const secondDay = store.createDay(source.id, {
    dayNumber: 2,
    date: '2027-03-13',
    notes: 'Second day notes',
  });
  const stop = store.createStop({
    placeId: 'osm:node:123',
    name: 'Lookout',
    category: 'scenic_lookout',
    location: { label: 'Lookout', latitude: -37.9, longitude: 145.1 },
    description: 'A scenic stop',
    durationMinutes: 40,
    notes: 'Bring camera',
    origin: 'imported',
  });
  store.addStopToDay(firstDay.id, stop.id, 1);
  store.addStopToDay(secondDay.id, stop.id, 1);
  store.setStopVisited(firstDay.id, stop.id, true);
  const raw = new DatabaseSync(join(directory, 'trips.sqlite'));
  raw.prepare('UPDATE trip_day_stops SET planned_arrival = ?, planned_departure = ?, locked = 1 WHERE trip_day_id = ? AND stop_id = ?')
    .run('11:15', '11:55', firstDay.id, stop.id);
  raw.close();
  store.replaceRouteLegs(firstDay.id, [{
    order: 1,
    toStopId: stop.id,
    fromLocation: start,
    toLocation: stop.location,
    distanceMetres: 12_345,
    durationSeconds: 987,
    provider: 'test-router',
    calculatedAt: '2026-12-20T00:00:00.000Z',
    geometry: 'encoded-polyline',
  }]);

  const duplicate = store.duplicateTrip(source.id);
  assert.ok(duplicate);
  assert.notEqual(duplicate.id, source.id);
  assert.equal(duplicate.name, 'Copy of ' + source.name);
  assert.equal(duplicate.status, 'draft');
  assert.equal(duplicate.startDate, source.startDate);
  assert.equal(duplicate.endDate, source.endDate);
  assert.deepEqual(duplicate.startLocation, source.startLocation);
  assert.deepEqual(duplicate.endLocation, source.endLocation);
  assert.deepEqual(duplicate.preferences, source.preferences);

  const copiedDays = store.listDays(duplicate.id);
  assert.equal(copiedDays.length, 2);
  assert.notEqual(copiedDays[0].id, firstDay.id);
  assert.equal(copiedDays[0].notes, 'First day notes');
  assert.deepEqual(copiedDays[0].startLocation, start);
  assert.equal(copiedDays[1].notes, 'Second day notes');

  const copiedFirstStops = store.listDayStops(copiedDays[0].id);
  const copiedSecondStops = store.listDayStops(copiedDays[1].id);
  assert.equal(copiedFirstStops.length, 1);
  assert.equal(copiedSecondStops.length, 1);
  const copiedStop = copiedFirstStops[0].stop;
  assert.notEqual(copiedStop.id, stop.id);
  assert.equal(copiedSecondStops[0].stop.id, copiedStop.id);
  assert.equal(copiedStop.placeId, stop.placeId);
  assert.equal(copiedStop.name, stop.name);
  assert.equal(copiedStop.notes, stop.notes);
  assert.equal(copiedStop.origin, stop.origin);
  assert.equal(copiedStop.description, stop.description);
  assert.equal(copiedStop.durationMinutes, stop.durationMinutes);
  assert.equal(copiedFirstStops[0].association.plannedArrival, '11:15');
  assert.equal(copiedFirstStops[0].association.plannedDeparture, '11:55');
  assert.equal(copiedFirstStops[0].association.locked, true);
  assert.equal(copiedFirstStops[0].association.visitedAt, undefined);
  assert.ok(store.listDayStops(firstDay.id)[0].association.visitedAt);

  const copiedLegs = store.listRouteLegs(copiedDays[0].id);
  assert.equal(copiedLegs.length, 1);
  assert.notEqual(copiedLegs[0].id, store.listRouteLegs(firstDay.id)[0].id);
  assert.equal(copiedLegs[0].toStopId, copiedStop.id);
  assert.equal(copiedLegs[0].distanceMetres, 12_345);
  assert.equal(copiedLegs[0].geometry, 'encoded-polyline');
  assert.equal(store.listRevisions(duplicate.id).length, 1);
  assert.equal(store.listRevisions(duplicate.id)[0].reason, 'Trip duplicated');
});

test('marking a stop visited saves no version, and restoring one keeps the mark', t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-visited-'));
  const databasePath = join(directory, 'trips.sqlite');
  const store = openTripStore(databasePath);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const trip = store.create(validInput());
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const stop = store.createStop({
    name: 'Visited stop', category: 'attraction',
    location: { label: 'Visited stop', latitude: -37.8, longitude: 144.9 },
    durationMinutes: 20, origin: 'manual',
  });
  store.addStopToDay(day.id, stop.id, 1);
  const revision = store.createRevision(trip.id, 'Before the visit');
  const marked = store.setStopVisited(day.id, stop.id, true);
  assert.ok(marked?.visitedAt);
  assert.equal(store.listRevisions(trip.id)[0].id, revision.id);
  store.restoreRevision(trip.id, revision.id);
  assert.equal(store.listDayStops(day.id)[0].association.visitedAt, marked?.visitedAt);
  store.removeStopFromDay(day.id, stop.id);
  store.restoreRevision(trip.id, store.listRevisions(trip.id)[0].id);
  assert.equal(store.listDayStops(day.id)[0].association.visitedAt, marked?.visitedAt, 'a stop that comes back has the mark it left with');

  const schema = new DatabaseSync(databasePath);
  assert.equal((schema.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 28);
  assert.ok((schema.prepare('PRAGMA table_info(trip_day_stops)').all() as Array<{ name: string }>).some(column => column.name === 'visited_at'));
  schema.close();
});

test('trip summaries total days, stops, visits and route legs per trip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-summary-'));
  const store = openTripStore(join(dir, 'trips.sqlite'));
  try {
    const preferences = { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'any' as const, interests: [], exclusions: [], requiredStops: [], lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } };
    const home = { label: 'Home', latitude: -37.8, longitude: 144.9 };
    const trip = store.create({ name: 'A', startLocation: home, preferences });
    store.create({ name: 'Empty', startLocation: home, preferences });
    const d1 = store.createDay(trip.id, { dayNumber: 1, notes: '' }), d2 = store.createDay(trip.id, { dayNumber: 2, notes: '' });
    const stop = (n: string) => store.createStop({ name: n, category: 'attraction', location: { ...home, label: n }, durationMinutes: 10, origin: 'manual' });
    const a = stop('a'), b = stop('b');
    store.addStopToDay(d1.id, a.id, 1); store.addStopToDay(d2.id, b.id, 1);
    store.replaceRouteLegs(d1.id, [{ order: 1, toStopId: a.id, fromLocation: home, toLocation: home, distanceMetres: 1000, durationSeconds: 60, provider: 'x', calculatedAt: new Date().toISOString() }]);
    store.replaceRouteLegs(d2.id, [{ order: 1, toStopId: b.id, fromLocation: home, toLocation: home, distanceMetres: 500, durationSeconds: 30, provider: 'x', calculatedAt: new Date().toISOString() }]);
    store.setStopVisited(d1.id, a.id, true);
    const summaries = store.listTripSummaries();
    assert.deepEqual(Object.keys(summaries), [trip.id]);
    assert.deepEqual(summaries[trip.id], { days: 2, stops: 2, visited: 1, distanceMetres: 1500, durationSeconds: 90 });
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('restoring a version keeps notes, photos and costs on their days, renumbered days and whether the trip is done', t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-restore-links-'));
  const databasePath = join(directory, 'trips.sqlite');
  const store = openTripStore(databasePath), costs = openTripCostStore(databasePath);
  t.after(() => { costs.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  const trip = store.create(validInput());
  const first = store.createDay(trip.id, { dayNumber: 1, notes: 'first' }), second = store.createDay(trip.id, { dayNumber: 2, notes: 'second' });
  const cost = costs.create(trip.id, { category: 'food', amount: 10, dayId: first.id });
  const revision = store.createRevision(trip.id);

  store.updateDay({ ...first, dayNumber: 3 });
  store.updateDay({ ...second, dayNumber: 1 });
  store.updateDay({ ...first, dayNumber: 2 });
  const added = store.createDay(trip.id, { dayNumber: 3, notes: '' });
  const later = costs.create(trip.id, { category: 'food', amount: 20, dayId: added.id });
  store.update({ ...store.get(trip.id)!, status: 'completed' });

  assert.equal(store.restoreRevision(trip.id, revision.id).status, 'completed');
  assert.equal(store.get(trip.id)?.status, 'completed');
  assert.deepEqual(store.listDays(trip.id).map(day => [day.id, day.dayNumber, day.notes]), [[first.id, 1, 'first'], [second.id, 2, 'second']]);
  const after = Object.fromEntries(costs.list(trip.id).map(item => [item.id, item.dayId]));
  assert.deepEqual(after, { [cost.id]: first.id, [later.id]: undefined });
});

test('a new day keeps the start time it was given', (t) => {
  const store = openTripStore(':memory:');
  t.after(() => store.close());
  const trip = store.create(validInput());
  assert.equal(store.createDay(trip.id, { dayNumber: 1, notes: '', startTime: '07:30' }).startTime, '07:30');
});

test('deleting a trip deletes its places and notes, and leaves other trips able to go back', (t) => {
  const store = openTripStore(':memory:');
  t.after(() => store.close());
  const add = () => {
    const trip = store.create(validInput()), day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
    const stop = store.createStop({ name: 'Lookout', category: 'scenic_lookout', location: { label: 'Lookout', latitude: -37, longitude: 145 }, durationMinutes: 30, notes: 'Private note', origin: 'manual' });
    store.addStopToDay(day.id, stop.id, 1);
    return { trip, day, stop };
  };
  const gone = add(), kept = add();
  store.removeStopFromDay(kept.day.id, kept.stop.id);
  store.delete(gone.trip.id);
  assert.equal(store.getStop(gone.stop.id), undefined);
  store.restoreRevision(kept.trip.id, store.listRevisions(kept.trip.id)[0].id);
  assert.equal(store.listDayStops(kept.day.id)[0].stop.notes, 'Private note');
});

test('a day with an arrival time leaves early enough for its drives and visits', (t) => {
  const store = openTripStore(':memory:');
  t.after(() => store.close());
  const trip = store.create(validInput()), at = (label: string) => ({ label, latitude: -37, longitude: 145 });
  const day = store.createDay(trip.id, { dayNumber: 1, notes: '', arriveTime: '17:00' }), read = () => store.getDay(trip.id, day.id)!;
  assert.deepEqual([day.startTime, day.arriveTime], ['17:00', '17:00'], 'nothing to drive yet');
  const stop = store.createStop({ name: 'Lookout', category: 'scenic_lookout', location: at('Lookout'), durationMinutes: 30, origin: 'manual' });
  store.addStopToDay(day.id, stop.id, 1);
  const leg = (order: number, minutes: number, ends: object) => ({ order, fromLocation: at('a'), toLocation: at('b'), distanceMetres: 1, durationSeconds: minutes * 60 - 1, provider: 'test', calculatedAt: new Date().toISOString(), ...ends });
  const there = leg(1, 90, { toStopId: stop.id }), back = leg(2, 60, { fromStopId: stop.id });
  store.replaceRouteLegs(day.id, [there]);
  assert.equal(read().startTime, '15:30', 'without a drive after it, the last stop is the end');
  store.replaceRouteLegs(day.id, [there, back]);
  assert.equal(read().startTime, '14:00');
  store.updateStop({ ...store.getStop(stop.id)!, durationMinutes: 45 });
  assert.equal(read().startTime, '13:45');
  const revision = store.createRevision(trip.id);
  store.updateDay({ ...read(), arriveTime: '02:00' });
  assert.equal(read().startTime, '00:00', 'never the day before');
  store.updateDay({ ...read(), startTime: '08:00', arriveTime: undefined });
  assert.deepEqual([read().startTime, read().arriveTime], ['08:00', undefined]);
  store.restoreRevision(trip.id, revision.id);
  assert.deepEqual([read().startTime, read().arriveTime], ['13:45', '17:00']);
});

test('a version saved before the route caught up with a moved stop can still be restored and copied', (t) => {
  const store = openTripStore(':memory:');
  t.after(() => store.close());
  const trip = store.create(validInput()), day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const at = (label: string) => ({ label, latitude: -37, longitude: 145 });
  const [a, b] = ['A', 'B'].map((name, i) => {
    const stop = store.createStop({ name, category: 'attraction', location: at(name), durationMinutes: 30, origin: 'manual' });
    store.addStopToDay(day.id, stop.id, i + 1);
    return stop;
  });
  const leg = (order: number, ends: object) => ({ order, fromLocation: at('x'), toLocation: at('y'), distanceMetres: 1, durationSeconds: 60, provider: 'test', calculatedAt: new Date().toISOString(), ...ends });
  store.replaceRouteLegs(day.id, [leg(1, { toStopId: a.id }), leg(2, { fromStopId: a.id, toStopId: b.id })]);
  const old = store.createRevision(trip.id);
  store.removeStopFromDay(day.id, b.id); // its drive is still saved until the route is worked out again
  const revision = store.createRevision(trip.id);
  assert.ok(store.duplicateTrip(trip.id));
  store.replaceRouteLegs(day.id, []);
  store.restoreRevision(trip.id, revision.id);
  assert.deepEqual(store.listDayStops(day.id).map(entry => entry.stop.name), ['A']);
  assert.deepEqual(store.listRouteLegs(day.id).map(l => l.toStopId), [a.id]);
  store.restoreRevision(trip.id, old.id);
  assert.equal(store.listRouteLegs(day.id).length, 2, 'drives that fit their day come back');
});

test('versions saved with an old drive by an earlier Trip restore too', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-old-leg-')), path = join(dir, 'trips.sqlite'), store = openTripStore(path);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const trip = store.create(validInput()), day = store.createDay(trip.id, { dayNumber: 1, notes: '' }), revision = store.createRevision(trip.id);
  const at = { label: 'x', latitude: -37, longitude: 145 };
  const db = new DatabaseSync(path), snapshot = structuredClone(revision.snapshot);
  snapshot.days[0].routeLegs.push({ id: 'leg', tripDayId: day.id, order: 1, toStopId: 'gone', fromLocation: at, toLocation: at, distanceMetres: 1, durationSeconds: 1, provider: 'test', calculatedAt: new Date().toISOString() });
  db.prepare('UPDATE trip_revisions SET snapshot = ? WHERE id = ?').run(JSON.stringify(snapshot), revision.id);
  db.close();
  store.restoreRevision(trip.id, revision.id);
  assert.deepEqual(store.listRouteLegs(day.id), []);
});

test('a longer visit moves the planned times after it, on a day with a start time too', (t) => {
  const store = openTripStore(':memory:');
  t.after(() => store.close());
  const trip = store.create(validInput()), day = store.createDay(trip.id, { dayNumber: 1, notes: '', startTime: '09:00' }), at = { label: 'x', latitude: -37, longitude: 145 };
  store.applyItinerarySuggestion(trip.id, store.listRevisions(trip.id)[0]?.revisionNumber ?? 0, [{ dayNumber: 1, routeLegs: [], stops: ['p1', 'p2'].map((placeId, i) => ({
    placeId, durationMinutes: 30, plannedArrival: ['09:00', '09:30'][i], plannedDeparture: ['09:30', '10:00'][i],
    place: { id: placeId, name: placeId, category: 'attraction' as const, location: at, source: { provider: 'test' } },
  })) }]);
  const times = () => store.listDayStops(day.id).map(({ association }) => association.plannedArrival + '-' + association.plannedDeparture);
  assert.deepEqual(times(), ['09:00-09:30', '09:30-10:00']);
  const { stop } = store.listDayStops(day.id)[0];
  store.updateStop({ ...stop, durationMinutes: 90 });
  assert.deepEqual(times(), ['09:00-10:30', '10:30-11:00']);
});

test('every trip has a short id of its own, which copying, changing and restoring it leave alone', t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-')), store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const trip = store.create(validInput()), revision = store.createRevision(trip.id, 'Test')!, copy = store.duplicateTrip(trip.id)!;
  assert.match(trip.shortId, /^[a-z2-9]{8}$/);
  assert.match(copy.shortId, /^[a-z2-9]{8}$/);
  assert.notEqual(copy.shortId, trip.shortId);
  assert.equal(store.get(copy.id)?.shortId, copy.shortId);
  store.update({ ...trip, name: 'Renamed' });
  assert.equal(store.get(trip.id)?.shortId, trip.shortId);
  store.restoreRevision(trip.id, revision.id);
  assert.equal(store.get(trip.id)?.shortId, trip.shortId);
});

function openTestStore(t: { after(fn: () => void): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-')), databasePath = join(directory, 'trips.sqlite'), store = openTripStore(databasePath);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { store, databasePath };
}
const lookout = (name: string) => ({ name, category: 'attraction' as const, location: { label: name, latitude: -37, longitude: 144 }, durationMinutes: 20, notes: 'Notes on ' + name, origin: 'manual' as const });

test('keeps the newest 25 versions, and the stops removed before them', (t) => {
  const { store } = openTestStore(t);
  const trip = store.create(validInput()), other = store.create(validInput()), day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  store.createRevision(other.id);
  const [stop, staying] = ['Mill', 'Bridge'].map((name, i) => { const made = store.createStop(lookout(name)); store.addStopToDay(day.id, made.id, i + 1); return made; });
  store.removeStopFromDay(day.id, stop.id);
  for (let i = 0; i < 40; i++) store.createRevision(trip.id);
  const versions = store.listRevisions(trip.id);
  assert.equal(versions.length, 25);
  assert.equal(versions[0].revisionNumber - versions[24].revisionNumber, 24, 'the numbers go on');
  assert.equal(store.listRevisions(other.id).length, 1, 'each trip has its own');
  store.restoreRevision(trip.id, versions[24].id);
  assert.equal(store.listRevisions(trip.id).length, 25, 'restoring the oldest one works, and saves one more');
  assert.deepEqual(store.listDayStops(day.id).map(x => x.stop.id), [staying.id]);
  assert.deepEqual(store.listRemovedStops(trip.id).map(x => [x.stop, x.dayNumber]), [[stop, 1]]);
});

test('lists stops that go with their day or a restore, and puts one back on another day when its own is gone', (t) => {
  const { store } = openTestStore(t);
  const trip = store.create(validInput()), [first, second] = [1, 2].map(dayNumber => store.createDay(trip.id, { dayNumber, notes: '' }));
  const empty = store.createRevision(trip.id), stop = store.createStop(lookout('Mill'));
  store.addStopToDay(second.id, stop.id, 1);
  store.moveStopToDay(second.id, stop.id, first.id);
  assert.deepEqual(store.listRemovedStops(trip.id), [], 'moving a stop does not remove it');
  store.moveStopToDay(first.id, stop.id, second.id);
  store.deleteDay(trip.id, second.id);
  assert.deepEqual(store.listRemovedStops(trip.id).map(x => [x.stop.id, x.dayNumber]), [[stop.id, 2]]);
  assert.equal(store.putBackStop(trip.id, stop.id)?.association.tripDayId, first.id);
  assert.deepEqual(store.listRemovedStops(trip.id), []);
  store.restoreRevision(trip.id, empty.id);
  assert.deepEqual(store.listRemovedStops(trip.id).map(x => [x.stop.id, x.dayNumber]), [[stop.id, 1]]);
  // Deleting any trip clears out stops no trip uses, so this one has to come back from the list alone.
  store.delete(store.create(validInput()).id);
  assert.equal(store.getStop(stop.id), undefined);
  store.putBackStop(trip.id, stop.id);
  assert.deepEqual(store.getStop(stop.id), stop);
});

test('an update keeps the newest 25 versions and lists the stops only older ones have', (t) => {
  const { store, databasePath } = openTestStore(t);
  const trip = store.create(validInput()), day = store.createDay(trip.id, { dayNumber: 1, notes: '' });
  const [gone, staying] = ['Mill', 'Bridge'].map((name, i) => { const made = store.createStop(lookout(name)); store.addStopToDay(day.id, made.id, i + 1); return made; });
  store.updateStop({ ...gone, notes: 'Latest notes' });
  store.removeStopFromDay(day.id, gone.id);
  const newest = store.createRevision(trip.id);
  // As a version before the limit left it: 60 versions, and no list.
  const db = new DatabaseSync(databasePath);
  db.exec(`ALTER TABLE trip_revisions DROP COLUMN step; UPDATE trip_revisions SET revision_number = revision_number + 1000; UPDATE trip_revisions SET revision_number = revision_number - 1000 + 60 - ${newest.revisionNumber};
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 59) INSERT INTO trip_revisions SELECT 'extra' || i, trip_id, i, created_at, NULL, snapshot FROM n, trip_revisions r
      WHERE r.id = '${newest.id}' AND i <= 60 - ${newest.revisionNumber};
    DROP TABLE trip_removed_stops; PRAGMA user_version = 26;`);
  db.close();
  const updated = openTripStore(databasePath);
  t.after(() => updated.close());
  assert.deepEqual(updated.listRevisions(trip.id).map(x => x.revisionNumber), Array.from({ length: 25 }, (_, i) => 60 - i));
  assert.deepEqual(updated.listRemovedStops(trip.id).map(x => [x.stop, x.dayNumber]), [[{ ...gone, notes: 'Latest notes' }, 1]]);
  assert.deepEqual(updated.listDayStops(day.id).map(x => x.stop.id), [staying.id]);
});

test('undoes and redoes changes one at a time, without using up versions', (t) => {
  const { store, databasePath } = openTestStore(t), db = new DatabaseSync(databasePath);
  t.after(() => db.close());
  // As if every change so far was made 5 seconds earlier.
  const wait = () => { for (const { id, created_at } of db.prepare('SELECT id, created_at FROM trip_revisions').all() as Array<{ id: string; created_at: string }>) db.prepare('UPDATE trip_revisions SET created_at = ? WHERE id = ?').run(new Date(Date.parse(created_at) - 5000).toISOString(), id); };
  const trip = store.create(validInput()), day = store.createDay(trip.id, { dayNumber: 1, notes: '' }), names = () => store.listDayStops(day.id).map(x => x.stop.name);
  const add = (name: string) => { wait(); const stop = store.createStop(lookout(name)); store.addStopToDay(day.id, stop.id, names().length + 1); return stop; };
  const mill = add('Mill');
  add('Bridge');
  store.setStopVisited(day.id, mill.id, true);
  store.createRevision(trip.id, 'Before I forget');
  const versions = store.listRevisions(trip.id).length;

  assert.ok(store.stepChange(trip.id, 'undo'));
  assert.deepEqual(names(), ['Mill']);
  assert.ok(store.listDayStops(day.id)[0].association.visitedAt, 'the visit stays');
  assert.ok(store.stepChange(trip.id, 'undo'));
  assert.deepEqual(names(), []);
  assert.ok(store.listRevisions(trip.id).length < versions, 'undone changes are not listed');
  store.stepChange(trip.id, 'redo');
  assert.deepEqual(names(), ['Mill']);
  store.stepChange(trip.id, 'redo');
  assert.deepEqual(names(), ['Mill', 'Bridge']);
  assert.equal(store.stepChange(trip.id, 'redo'), undefined);
  assert.equal(store.listRevisions(trip.id).length, versions, 'and none are left over');

  // A new change leaves nothing to redo.
  store.stepChange(trip.id, 'undo');
  add('Tower');
  assert.equal(store.stepChange(trip.id, 'redo'), undefined);
  assert.deepEqual(names(), ['Mill', 'Tower']);

  // Saves that belong to one action go back together, and come back together.
  wait();
  store.updateStop({ ...mill, name: 'Old mill' });
  store.update({ ...store.get(trip.id)!, name: 'Renamed' });
  store.stepChange(trip.id, 'undo');
  assert.deepEqual([names(), store.get(trip.id)!.name], [['Mill', 'Tower'], trip.name]);
  store.stepChange(trip.id, 'redo');
  assert.deepEqual([names(), store.get(trip.id)!.name], [['Old mill', 'Tower'], 'Renamed']);

  // Finishing a trip is not a change to its plan, and older changes than asked for are left alone.
  store.update({ ...store.get(trip.id)!, status: 'completed' });
  wait();
  assert.equal(store.stepChange(trip.id, 'undo', 2), undefined);
  assert.ok(store.stepChange(trip.id, 'undo', 60));
  assert.deepEqual([store.get(trip.id)!.name, store.get(trip.id)!.status], [trip.name, 'completed']);
});
