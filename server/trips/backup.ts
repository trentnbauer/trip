import { SECRET_SETTING_KEYS } from '../settings.ts';
import { DatabaseSync } from 'node:sqlite';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface RestoreResult {
  databasePath: string;
  /** The pre-restore database is retained here when a target database existed. */
  previousDatabaseBackupPath?: string;
}

function verifyDatabase(path: string): void {
  const db = new DatabaseSync(path);
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string };
    if (integrity.integrity_check !== 'ok') {
      throw new Error('Database integrity check failed.');
    }
    const version = db.prepare('PRAGMA user_version').get() as { user_version?: number };
    if (!Number.isInteger(version.user_version) || (version.user_version as number) < 1) {
      throw new Error('File is not a versioned trip database.');
    }
  } finally {
    db.close();
  }
}

/**
 * Creates a consistent SQLite backup using VACUUM INTO, including committed WAL data.
 * The destination must not already exist.
 */
export function backupTripDatabase(sourcePath: string, destinationPath: string): string {
  const source = resolve(sourcePath);
  const destination = resolve(destinationPath);
  if (source === destination) throw new TypeError('Backup destination must differ from the source database.');
  if (!existsSync(source)) throw new RangeError('Source trip database does not exist.');
  if (existsSync(destination)) throw new RangeError('Backup destination already exists.');
  if (destination.includes('\0')) throw new TypeError('Backup destination path is invalid.');

  mkdirSync(dirname(destination), { recursive: true });
  try {
    const db = new DatabaseSync(source);
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      const escapedDestination = destination.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escapedDestination}'`);
      // Trip backups contain private travel and account data; do not rely on the host umask.
      chmodSync(destination, 0o600);
    } finally {
      db.close();
    }
    // Secrets are left out of backups (TEMPLATE.md §3): they are entered again after a restore.
    const copy = new DatabaseSync(destination);
    try {
      const hasSettings = copy.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'app_settings'").get();
      if (hasSettings) {
        copy.prepare(`DELETE FROM app_settings WHERE key IN (${SECRET_SETTING_KEYS.map(() => '?').join(', ')})`).run(...SECRET_SETTING_KEYS);
      }
      // Sign-in sessions are not restored either: everyone signs in again after a restore.
      if (copy.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get()) copy.exec('DELETE FROM sessions');
      // A trip's links still open after a restore, but their addresses can't be shown again until new ones are made.
      for (const column of ['share_link_sealed', 'codriver_link_sealed']) {
        if (copy.prepare("SELECT 1 FROM pragma_table_info('trips') WHERE name = ?").get(column)) copy.exec(`UPDATE trips SET ${column} = NULL`);
      }
      copy.exec('VACUUM');
    } finally {
      copy.close();
    }
    verifyDatabase(destination);
    return destination;
  } catch (error) {
    // Also when VACUUM INTO itself failed: it leaves the file it started, and nothing else ever removes it.
    rmSync(destination, { force: true });
    throw error;
  }
}

/**
 * Restores a verified backup into a stopped application's database path.
 * WAL/SHM sidecars cause a refusal because they indicate an open or uncheckpointed database.
 * The previous database is retained as a separate file before the atomic replacement.
 */
export function restoreTripDatabase(backupPath: string, targetPath: string): RestoreResult {
  const backup = resolve(backupPath);
  const target = resolve(targetPath);
  if (backup === target) throw new TypeError('Restore source and target paths must differ.');
  if (!existsSync(backup)) throw new RangeError('Trip database backup does not exist.');
  if (existsSync(`${target}-wal`) || existsSync(`${target}-shm`)) {
    throw new Error('Stop the application and close the database before restoring; SQLite sidecar files are present.');
  }
  verifyDatabase(backup);

  mkdirSync(dirname(target), { recursive: true });
  const temporary = resolve(dirname(target), `.${basename(target)}.restore-${randomUUID()}`);
  copyFileSync(backup, temporary);
  let previousDatabaseBackupPath: string | undefined;

  try {
    verifyDatabase(temporary);
    if (existsSync(target)) {
      previousDatabaseBackupPath = `${target}.before-restore-${Date.now()}-${randomUUID().slice(0, 8)}`;
      renameSync(target, previousDatabaseBackupPath);
    }
    try {
      renameSync(temporary, target);
    } catch (error) {
      if (previousDatabaseBackupPath && existsSync(previousDatabaseBackupPath)) {
        renameSync(previousDatabaseBackupPath, target);
        previousDatabaseBackupPath = undefined;
      }
      throw error;
    }
    return { databasePath: target, ...(previousDatabaseBackupPath ? { previousDatabaseBackupPath } : {}) };
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

/** Resolve a database path while ensuring it stays within a designated backup directory. */
export function resolveBackupPath(directory: string, filename: string): string {
  if (!filename || filename.includes('\0') || filename.includes('/') || filename.includes('\\')) {
    throw new TypeError('Backup filename must be a simple filename.');
  }
  const root = resolve(directory);
  const path = resolve(root, filename);
  if (!path.startsWith(`${root}${sep}`)) throw new TypeError('Backup path must remain inside the backup directory.');
  return path;
}
