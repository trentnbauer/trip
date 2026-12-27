import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { delay, parseBackupSchedulerConfig, pruneOldTripBackups, runBackupCycle, runBackupScheduler, type BackupSchedulerConfig } from './backup-scheduler.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

test('uses conservative defaults for scheduled backups', () => {
  assert.deepEqual(parseBackupSchedulerConfig([], {}), {
    databasePath: '/data/trips.sqlite',
    backupDirectory: '/backups',
    intervalHours: 24,
    retentionDays: 30,
    runOnStart: true,
  });
});

test('reads backup interval, retention and startup mode from the environment', () => {
  assert.deepEqual(parseBackupSchedulerConfig([], {
    DATA_DIR: '/srv/trip-data', BACKUP_DIR: '/srv/trip-backups',
    BACKUP_INTERVAL_HOURS: '12', BACKUP_RETENTION_DAYS: '14', BACKUP_RUN_ON_START: 'false',
  }), {
    databasePath: '/srv/trip-data/trips.sqlite', backupDirectory: '/srv/trip-backups',
    intervalHours: 12, retentionDays: 14, runOnStart: false,
  });
});

test('validates backup interval, retention and startup configuration', () => {
  assert.equal(parseBackupSchedulerConfig(['--interval-hours=12', '--retention-days=14', '--run-on-start=false'], { DATA_DIR: '/srv/trip-data', BACKUP_DIR: '/srv/trip-backups' }).intervalHours, 12);
  assert.throws(() => parseBackupSchedulerConfig(['--interval-hours=0'], {}), /between 1 and 8760/);
  assert.throws(() => parseBackupSchedulerConfig(['--retention-days=many'], {}), /whole number/);
  assert.throws(() => parseBackupSchedulerConfig(['--run-on-start=sometimes'], {}), /true or false/);
});

test('prunes only expired regular Trip backups and leaves unrelated files untouched', t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-backup-retention-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const oldTripBackup = join(directory, 'trip-20260101T000000Z-12345678.sqlite');
  const recentTripBackup = join(directory, 'trip-20261220T000000Z-12345678.sqlite');
  const unrelated = join(directory, 'manual-export.sqlite');
  const now = Date.parse('2026-12-21T00:00:00.000Z');
  for (const path of [oldTripBackup, recentTripBackup, unrelated]) writeFileSync(path, 'test');
  utimesSync(oldTripBackup, new Date(now - 31 * 86400000), new Date(now - 31 * 86400000));
  utimesSync(recentTripBackup, new Date(now - 86400000), new Date(now - 86400000));
  utimesSync(unrelated, new Date(now - 31 * 86400000), new Date(now - 31 * 86400000));

  assert.deepEqual(pruneOldTripBackups(directory, 30, now), [oldTripBackup]);
  assert.equal(existsSync(oldTripBackup), false);
  assert.equal(existsSync(recentTripBackup), true);
  assert.equal(existsSync(unrelated), true);
});

test('does not fail when the backup directory has not been created yet', () => {
  const directory = join(tmpdir(), 'missing-trip-backup-directory-' + Date.now());
  assert.deepEqual(pruneOldTripBackups(directory, 30), []);
});

test('publishes only a verified final backup file after the snapshot is complete', t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-backup-atomic-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'trips.sqlite');
  const backupDirectory = join(directory, 'backups');
  const store = openTripStore(databasePath);
  const parsed = parseTripCreate({ name: 'Atomic backup', startLocation: { label: 'Start', latitude: -37.8, longitude: 144.9 } });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = store.create(parsed.value);
  store.close();

  const result = runBackupCycle({ databasePath, backupDirectory, retentionDays: 30 }, new Date('2026-12-21T08:00:00.000Z'));
  assert.match(result.backupPath, /trip-20261221T080000Z-[0-9a-f]{8}\.sqlite$/);
  assert.deepEqual(readdirSync(backupDirectory), [result.backupPath.split('/').at(-1)]);
  const backupStore = openTripStore(result.backupPath);
  assert.equal(backupStore.get(trip.id)?.name, 'Atomic backup');
  backupStore.close();
});

test('removes what a backup cut short by a restart left behind, but not one still being made', t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-backup-partial-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'trips.sqlite'), backupDirectory = join(directory, 'backups'), now = new Date();
  openTripStore(databasePath).close();
  mkdirSync(backupDirectory);
  const [dead, making] = ['.trip-20261220T080000Z-aaaaaaaa.sqlite.partial', '.trip-20261221T080000Z-bbbbbbbb.sqlite.partial'].map(name => join(backupDirectory, name));
  for (const path of [dead, making]) writeFileSync(path, 'x');
  utimesSync(dead, new Date(now.getTime() - 2 * 3_600_000), new Date(now.getTime() - 2 * 3_600_000));
  runBackupCycle({ databasePath, backupDirectory, retentionDays: 30 }, now);
  assert.deepEqual([existsSync(dead), existsSync(making)], [false, true]);
});

test('waits out an interval longer than one Node timer can hold', async t => {
  const real = setTimeout, slept: number[] = [];
  t.mock.method(globalThis, 'setTimeout', ((run: () => void, ms: number) => { slept.push(ms); return real(run, 0); }) as typeof setTimeout);
  await delay(8760 * 3_600_000);
  assert.ok(slept.every(ms => ms <= 2 ** 31 - 1), 'a longer timer fires at once, making backups without end');
  assert.equal(slept.reduce((a, b) => a + b, 0), 8760 * 3_600_000);
});

test('makes scheduled backups only while they are switched on', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-backup-switch-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'trips.sqlite'), backupDirectory = join(directory, 'backups');
  openTripStore(databasePath).close();
  const ticks: Array<() => void> = [];
  t.mock.method(globalThis, 'setTimeout', ((run: () => void) => { ticks.push(run); return 0; }) as unknown as typeof setTimeout);
  t.mock.method(console, 'log', () => {});
  const tick = async () => { ticks.shift()!(); for (let i = 0; i < 5; i++) await Promise.resolve(); };
  let on = false;
  const config: BackupSchedulerConfig = { databasePath, backupDirectory, intervalHours: 24, retentionDays: 30, runOnStart: true, enabled: () => on };
  let done = () => {};
  void runBackupScheduler(config, () => done());
  assert.equal(existsSync(backupDirectory), false, 'none at start');
  assert.ok(config.nextRunAt! > Date.now());
  await tick();
  assert.equal(existsSync(backupDirectory), false, 'none while off');
  on = true;
  const made = new Promise<void>(resolve => { done = resolve; });
  await tick();
  assert.ok(!existsSync(backupDirectory) || !readdirSync(backupDirectory).some(name => name.startsWith('trip-')), 'Trip goes on answering while it is made');
  await made;
  assert.equal(readdirSync(backupDirectory).length, 1, 'back on without a restart');
});
