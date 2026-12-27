import { existsSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tl } from '../lib/i18n.ts';
import type { Auth } from './auth.ts';
import { runBackupInBackground } from './trips/backup-scheduler.ts';

const BACKUP_FILE = /^trip-\d{8}T\d{6}Z-[0-9a-f]{8}\.sqlite$/;
export interface BackupAdminStatus {
  backups: Array<{ name: string; sizeBytes: number; createdAt: string }>;
  latestBackup: { name: string; sizeBytes: number; createdAt: string } | null;
  /** Whether scheduled backups are switched on. */
  enabled: boolean;
  nextRunAt: string | null;
  intervalHours: number;
  retentionDays: number;
}
export interface BackupAdminService {
  status(): BackupAdminStatus;
  runNow(): Promise<BackupAdminStatus & { createdBackup: string }>;
}
export interface BackupAdminConfig {
  databasePath: string;
  backupDirectory: string;
  intervalHours: number;
  retentionDays: number;
  enabled?: () => boolean;
  nextRunAt?: number;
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
    const enabled = config.enabled?.() ?? true;
    return {
      backups, latestBackup, enabled,
      nextRunAt: enabled && config.nextRunAt ? new Date(config.nextRunAt).toISOString() : null,
      intervalHours: config.intervalHours, retentionDays: config.retentionDays,
    };
  };
  return {
    status,
    async runNow() {
      const result = await runBackupInBackground(config);
      return { ...status(), createdBackup: result.backupPath.split(/[\\/]/).at(-1) ?? result.backupPath };
    },
  };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

/** Admin-only status and manual backup routes. */
export async function handleBackupAdminApi(req: IncomingMessage, res: ServerResponse, service?: BackupAdminService, auth?: Auth, onBackup?: (req: IncomingMessage, backupName: string) => void): Promise<boolean> {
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
      const result = await service.runNow();
      try { onBackup?.(req, result.createdBackup); } catch (error) { console.warn('Could not write backup activity event:', error); }
      send(res, 201, result);
    } catch (error) { send(res, 500, { error: error instanceof Error ? error.message : tl('Backup could not be created.') }); }
    return true;
  }
  send(res, 405, { error: tl('Method not allowed.') });
  return true;
}
