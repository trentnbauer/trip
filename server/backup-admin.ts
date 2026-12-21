import { existsSync, readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../lib/i18n.ts';
import type { Auth } from './auth.ts';
import { runBackupCycle } from './trips/backup-scheduler.ts';

const BACKUP_FILE = /^trip-\d{8}T\d{6}Z-[0-9a-f]{8}\.sqlite$/;
type RemoteCopyState = 'success' | 'failed' | 'unknown';
export interface BackupAdminStatus {
  backups: Array<{ name: string; sizeBytes: number; createdAt: string }>;
  latestBackup: { name: string; sizeBytes: number; createdAt: string } | null;
  nextRunAt: string | null;
  intervalHours: number;
  retentionDays: number;
  remoteCopy: { state: RemoteCopyState; lastAttemptAt: string | null; lastSuccessAt: string | null };
}
export interface BackupAdminService {
  status(): BackupAdminStatus;
  runNow(): BackupAdminStatus & { createdBackup: string };
}
export interface BackupAdminConfig {
  databasePath: string;
  backupDirectory: string;
  statusDirectory: string;
  intervalHours: number;
  retentionDays: number;
}

function validDate(value: string | undefined): string | null {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}
function remoteCopyStatus(directory: string): BackupAdminStatus['remoteCopy'] {
  const path = join(directory, 'remote-copy-status');
  if (!existsSync(path)) return { state: 'unknown', lastAttemptAt: null, lastSuccessAt: null };
  try {
    const values = Object.fromEntries(readFileSync(path, 'utf8').split(/\r?\n/).map(line => {
      const index = line.indexOf('=');
      return index > 0 ? [line.slice(0, index), line.slice(index + 1)] : ['', ''];
    }).filter(([key]) => key));
    const state: RemoteCopyState = values.status === 'success' || values.status === 'failed' ? values.status : 'unknown';
    return { state, lastAttemptAt: validDate(values.lastAttemptAt), lastSuccessAt: validDate(values.lastSuccessAt) };
  } catch {
    return { state: 'unknown', lastAttemptAt: null, lastSuccessAt: null };
  }
}

export function createBackupAdminService(config: BackupAdminConfig): BackupAdminService {
  if (!Number.isInteger(config.intervalHours) || config.intervalHours < 1 || config.intervalHours > 8760) throw new RangeError('Backup interval must be between 1 and 8760 hours.');
  if (!Number.isInteger(config.retentionDays) || config.retentionDays < 1 || config.retentionDays > 3650) throw new RangeError('Backup retention must be between 1 and 3650 days.');
  const status = (): BackupAdminStatus => {
    const backups: BackupAdminStatus['backups'] = [];
    if (existsSync(config.backupDirectory)) {
      for (const name of readdirSync(config.backupDirectory)) {
        if (!BACKUP_FILE.test(name)) continue;
        try {
          const file = lstatSync(join(config.backupDirectory, name));
          if (file.isFile()) backups.push({ name, sizeBytes: file.size, createdAt: file.mtime.toISOString() });
        } catch { /* A backup may be pruned while the list is being read. */ }
      }
    }
    backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const latestBackup = backups[0] ?? null;
    return {
      backups, latestBackup,
      nextRunAt: latestBackup ? new Date(Date.parse(latestBackup.createdAt) + config.intervalHours * 60 * 60 * 1000).toISOString() : null,
      intervalHours: config.intervalHours, retentionDays: config.retentionDays,
      remoteCopy: remoteCopyStatus(config.statusDirectory),
    };
  };
  return {
    status,
    runNow() {
      const result = runBackupCycle(config);
      return { ...status(), createdBackup: result.backupPath.split(/[\\/]/).at(-1) ?? result.backupPath };
    },
  };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

/** Admin-only status and manual backup routes. */
export function handleBackupAdminApi(req: IncomingMessage, res: ServerResponse, service?: BackupAdminService, auth?: Auth, onBackup?: (req: IncomingMessage, backupName: string) => void): boolean {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (path !== '/api/admin/backups' && path !== '/api/admin/backups/run') return false;
  const user = auth?.userFor(req);
  if (!auth || !user || user.role !== 'admin') {
    send(res, 403, { error: tl('Administrator access is required.') });
    return true;
  }
  if (!service) { send(res, 503, { error: tl('Backup management is unavailable.') }); return true; }
  if (path === '/api/admin/backups' && req.method === 'GET') { send(res, 200, service.status()); return true; }
  if (path === '/api/admin/backups/run' && req.method === 'POST') {
    try {
      const result = service.runNow();
      try { onBackup?.(req, result.createdBackup); } catch (error) { console.warn('Could not write backup activity event:', error); }
      send(res, 201, result);
    } catch (error) { send(res, 500, { error: error instanceof Error ? error.message : tl('Backup could not be created.') }); }
    return true;
  }
  send(res, 405, { error: tl('Method not allowed.') });
  return true;
}
