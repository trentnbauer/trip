import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { backupTripDatabase, resolveBackupPath, restoreTripDatabase } from './backup.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

function createTrip(databasePath: string, name: string) {
  const store = openTripStore(databasePath);
  const parsed = parseTripCreate({
    name,
    startLocation: { label: 'Example start', latitude: -37.8, longitude: 144.9 },
  });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = store.create(parsed.value);
  store.close();
  return trip;
}

test('creates a verified backup containing the committed trip database state', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-db-backup-'));
  const databasePath = join(directory, 'trips.sqlite');
  const backupPath = join(directory, 'backups', 'trips-1.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  const trip = createTrip(databasePath, 'Original trip');
  assert.equal(backupTripDatabase(databasePath, backupPath), backupPath);
  assert.equal(existsSync(backupPath), true);
  const backupStore = openTripStore(backupPath);
  assert.equal(backupStore.get(trip.id)?.name, 'Original trip');
  backupStore.close();
});

test('restores a verified backup and retains the pre-restore database', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-db-restore-'));
  const databasePath = join(directory, 'trips.sqlite');
  const backupPath = join(directory, 'backups', 'trips.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  const trip = createTrip(databasePath, 'Original trip');
  backupTripDatabase(databasePath, backupPath);

  const changedStore = openTripStore(databasePath);
  changedStore.update({ ...trip, name: 'Changed trip' });
  changedStore.close();

  const result = restoreTripDatabase(backupPath, databasePath);
  assert.equal(result.databasePath, databasePath);
  assert.ok(result.previousDatabaseBackupPath);
  assert.equal(existsSync(result.previousDatabaseBackupPath!), true);

  const restoredStore = openTripStore(databasePath);
  assert.equal(restoredStore.get(trip.id)?.name, 'Original trip');
  restoredStore.close();

  const previousStore = openTripStore(result.previousDatabaseBackupPath!);
  assert.equal(previousStore.get(trip.id)?.name, 'Changed trip');
  previousStore.close();
});

test('refuses unsafe restore conditions and invalid backup paths', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-db-restore-guard-'));
  const databasePath = join(directory, 'trips.sqlite');
  const backupPath = join(directory, 'backup.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  createTrip(databasePath, 'Example trip');
  backupTripDatabase(databasePath, backupPath);
  assert.throws(() => backupTripDatabase(databasePath, databasePath), /must differ/i);
  assert.throws(() => backupTripDatabase(databasePath, backupPath), /already exists/i);
  assert.throws(() => restoreTripDatabase(join(directory, 'missing.sqlite'), databasePath), /does not exist/i);
  assert.throws(() => restoreTripDatabase(backupPath, backupPath), /must differ/i);

  writeFileSync(`${databasePath}-wal`, '');
  assert.throws(() => restoreTripDatabase(backupPath, databasePath), /Stop the application/i);
  rmSync(`${databasePath}-wal`);

  assert.equal(resolveBackupPath(join(directory, 'backups'), 'daily.sqlite'), join(directory, 'backups', 'daily.sqlite'));
  assert.throws(() => resolveBackupPath(directory, '../outside.sqlite'), /simple filename/i);
  assert.throws(() => resolveBackupPath(directory, 'folder/file.sqlite'), /simple filename/i);
});
