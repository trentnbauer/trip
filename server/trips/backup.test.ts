import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdtempSync, openSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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


test('backs up a live WAL database, omits secrets and sessions, and restricts file permissions', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-db-backup-private-'));
  const databasePath = join(directory, 'trips.sqlite');
  const backupPath = join(directory, 'backups', 'private.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  const store = openTripStore(databasePath);
  const parsed = parseTripCreate({
    name: 'WAL trip',
    startLocation: { label: 'Example start', latitude: -37.8, longitude: 144.9 },
  });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = store.create(parsed.value);
  store.saveAppSettings({ AI_API_KEY: 'must-not-be-backed-up', AI_MODEL: 'test-model' });
  const user = store.createUser({ name: 'Backup admin', role: 'admin', passwordHash: 'test-password-hash' });
  store.createSession('test-session-token-hash', user.id, new Date(Date.now() + 60_000).toISOString());

  // Keep the source connection open: committed changes may still be in its WAL file.
  backupTripDatabase(databasePath, backupPath);
  const backupStore = openTripStore(backupPath);
  assert.equal(backupStore.get(trip.id)?.name, 'WAL trip');
  assert.deepEqual(backupStore.listAppSettings(), { AI_MODEL: 'test-model' });
  assert.equal(backupStore.getSessionUser('test-session-token-hash', new Date().toISOString()), undefined);
  assert.equal(backupStore.listUsers().some(item => item.id === user.id), true);
  backupStore.close();
  store.close();

  assert.equal(statSync(backupPath).mode & 0o777, 0o600);
});

test('rejects a corrupt backup without changing the existing database', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-db-restore-corrupt-'));
  const databasePath = join(directory, 'trips.sqlite');
  const backupPath = join(directory, 'corrupt.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  const trip = createTrip(databasePath, 'Keep this trip');
  writeFileSync(backupPath, 'not a SQLite database');

  assert.throws(() => restoreTripDatabase(backupPath, databasePath), /database|integrity/i);
  const store = openTripStore(databasePath);
  assert.equal(store.get(trip.id)?.name, 'Keep this trip');
  store.close();
});

test('a backup that fails part-way leaves no file behind', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-db-partial-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'trips.sqlite'), backupPath = join(directory, 'copy.sqlite');
  createTrip(databasePath, 'Original trip');
  // One table is damaged, so the copy has been started by the time it fails.
  const db = new DatabaseSync(databasePath);
  const { page } = db.prepare("SELECT rootpage AS page FROM sqlite_master WHERE name = 'trips'").get() as { page: number };
  const { page_size: size } = db.prepare('PRAGMA page_size').get() as { page_size: number };
  db.close();
  const file = openSync(databasePath, 'r+');
  writeSync(file, Buffer.alloc(size, 0xff), 0, size, (page - 1) * size);
  closeSync(file);
  assert.throws(() => backupTripDatabase(databasePath, backupPath));
  assert.equal(existsSync(backupPath), false);
});
