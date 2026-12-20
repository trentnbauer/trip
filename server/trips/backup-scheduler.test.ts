import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseBackupSchedulerConfig, pruneOldTripBackups } from './backup-scheduler.ts';

test('uses conservative defaults for scheduled backups', () => {
  assert.deepEqual(parseBackupSchedulerConfig([], {}), {
    databasePath: '/data/trips.sqlite',
    backupDirectory: '/backups',
    intervalHours: 24,
    retentionDays: 30,
    runOnStart: true,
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
