import { basename } from 'node:path';
import { openActivityLogStore } from '../server/activity-log.ts';
import { parseBackupSchedulerConfig, runBackupScheduler } from '../server/trips/backup-scheduler.ts';

try {
  const config = parseBackupSchedulerConfig();
  console.log('Scheduled backups enabled: every ' + config.intervalHours + ' hour(s), retaining ' + config.retentionDays + ' day(s).');
  const activityLog = openActivityLogStore(config.databasePath);
  await runBackupScheduler(config, backupPath => activityLog.record({ type: 'scheduled_backup_created', actorName: 'System',
    summary: 'Scheduled backup created', metadata: { name: basename(backupPath), source: 'scheduled' } }));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Backup scheduler could not start.');
  process.exitCode = 1;
}
