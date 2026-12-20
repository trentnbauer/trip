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
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  t.after(() => store.close());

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
  assert.notEqual(updated?.updatedAt, created.updatedAt);

  assert.equal(store.update({ ...created, id: 'missing' }), false);
  assert.equal(store.delete(created.id), true);
  assert.equal(store.delete(created.id), false);
  assert.deepEqual(store.list(), []);
});

test('persists trips after the database is closed and reopened', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-store-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'trips.sqlite');
  const first = openTripStore(databasePath);
  const created = first.create(validInput());
  first.close();

  const second = openTripStore(databasePath);
  t.after(() => second.close());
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
