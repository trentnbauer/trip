import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { backupTripDatabase, resolveBackupPath } from './backup.ts';

export interface BackupSchedulerConfig {
  databasePath: string;
  backupDirectory: string;
  intervalHours: number;
  retentionDays: number;
  runOnStart: boolean;
  /** Asked before each scheduled backup, so the switch in Admin applies at once. */
  enabled?: () => boolean;
  /** When the next scheduled backup is due, kept up to date by the scheduler. */
  nextRunAt?: number;
}

function positiveInteger(value: string | undefined, fallback: number, name: string, maximum: number): number {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(value)) throw new TypeError(name + ' must be a whole number.');
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new RangeError(name + ' must be between 1 and ' + maximum + '.');
  }
  return parsed;
}

export function parseBackupSchedulerConfig(args: string[] = process.argv.slice(2), env: Record<string, string | undefined> = process.env): BackupSchedulerConfig {
  const values = new Map<string, string>();
  for (const arg of args) {
    const match = arg.match(/^--(interval-hours|retention-days|run-on-start)=(.+)$/);
    if (!match) throw new TypeError('Unknown backup scheduler option: ' + arg);
    if (values.has(match[1])) throw new TypeError('Backup scheduler options must not be repeated.');
    values.set(match[1], match[2]);
  }
  const runOnStartValue = (values.get('run-on-start') ?? env.BACKUP_RUN_ON_START ?? 'true').toLowerCase();
  if (runOnStartValue !== 'true' && runOnStartValue !== 'false') {
    throw new TypeError('--run-on-start must be true or false.');
  }
  return {
    databasePath: join(env.DATA_DIR || '/data', 'trips.sqlite'),
    backupDirectory: env.BACKUP_DIR || '/backups',
    intervalHours: positiveInteger(values.get('interval-hours') ?? env.BACKUP_INTERVAL_HOURS, 24, '--interval-hours', 8760),
    retentionDays: positiveInteger(values.get('retention-days') ?? env.BACKUP_RETENTION_DAYS, 30, '--retention-days', 3650),
    runOnStart: runOnStartValue === 'true',
  };
}

function backupFilename(now: Date): string {
  const timestamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return 'trip-' + timestamp + '-' + randomUUID().slice(0, 8) + '.sqlite';
}

/** Delete only regular Trip-managed backup files older than the configured retention window. */
export function pruneOldTripBackups(directory: string, retentionDays: number, now = Date.now()): string[] {
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new RangeError('Backup retention must be between 1 and 3650 days.');
  }
  if (!existsSync(directory)) return [];
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
  const removed: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !/^trip-\d{8}T\d{6}Z-[0-9a-f]{8}\.sqlite$/.test(entry.name)) continue;
    const path = join(directory, entry.name);
    if (statSync(path).mtimeMs >= cutoff) continue;
    unlinkSync(path);
    removed.push(path);
  }
  return removed;
}

export interface BackupCycleResult {
  backupPath: string;
  removedBackups: string[];
}

/** Create and verify a fresh SQLite snapshot, then prune expired Trip-managed backups. */
export function runBackupCycle(config: Pick<BackupSchedulerConfig, 'databasePath' | 'backupDirectory' | 'retentionDays'>, now = new Date()): BackupCycleResult {
  mkdirSync(config.backupDirectory, { recursive: true, mode: 0o700 });
  const filename = backupFilename(now);
  const backupPath = resolveBackupPath(config.backupDirectory, filename);
  const partialPath = resolveBackupPath(config.backupDirectory, '.' + filename + '.partial');
  backupTripDatabase(config.databasePath, partialPath);
  try {
    if (existsSync(backupPath)) throw new RangeError('Backup destination already exists.');
    renameSync(partialPath, backupPath);
  } catch (error) {
    if (existsSync(partialPath)) unlinkSync(partialPath);
    throw error;
  }
  // What a backup cut short by a restart left behind. One still being made was written to a moment ago.
  for (const name of readdirSync(config.backupDirectory)) {
    if (!/^\.trip-.*\.sqlite\.partial/.test(name)) continue;
    const path = resolveBackupPath(config.backupDirectory, name), touched = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
    if (now.getTime() - touched > 3_600_000) rmSync(path, { force: true });
  }
  const removedBackups = pruneOldTripBackups(config.backupDirectory, config.retentionDays, now.getTime());
  return { backupPath, removedBackups };
}

/** The same on a thread of its own: copying and checking a database full of photos takes many seconds, in which Trip would answer nobody. */
export function runBackupInBackground({ databasePath, backupDirectory, retentionDays }: Parameters<typeof runBackupCycle>[0]): Promise<BackupCycleResult> {
  return new Promise((resolve, reject) => {
    new Worker(new URL('./backup-worker.ts', import.meta.url), { workerData: { databasePath, backupDirectory, retentionDays } })
      .once('message', resolve).once('error', reject).once('exit', () => reject(new Error('The backup stopped early.')));
  });
}

/** Node fires a timer longer than about 24.8 days straight away, so a long wait is slept in parts. */
export async function delay(milliseconds: number): Promise<void> {
  const longest = 2 ** 31 - 1;
  for (let left = milliseconds; left > 0; left -= longest) await new Promise(resolve => setTimeout(resolve, Math.min(left, longest)));
}

/** Runs an initial backup (by default), then repeats at the configured interval. */
export async function runBackupScheduler(config = parseBackupSchedulerConfig(), onBackup?: (backupPath: string) => void): Promise<never> {
  const run = async () => {
    if (config.enabled && !config.enabled()) return;
    try {
      const result = await runBackupInBackground(config);
      console.log('Backup created: ' + result.backupPath);
      try { onBackup?.(result.backupPath); } catch (error) { console.warn('Could not write scheduled backup activity event:', error); }
      if (result.removedBackups.length) console.log('Expired backups removed: ' + result.removedBackups.length);
    } catch (error) {
      console.error('Scheduled backup failed: ' + (error instanceof Error ? error.message : 'Unknown error'));
    }
  };
  if (config.runOnStart) void run();
  while (true) {
    const wait = config.intervalHours * 60 * 60 * 1000;
    config.nextRunAt = Date.now() + wait;
    await delay(wait);
    void run();
  }
}
