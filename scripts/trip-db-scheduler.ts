import { parseBackupSchedulerConfig, runBackupScheduler } from '../server/trips/backup-scheduler.ts';

try {
  const config = parseBackupSchedulerConfig();
  console.log('Scheduled backups enabled: every ' + config.intervalHours + ' hour(s), retaining ' + config.retentionDays + ' day(s).');
  await runBackupScheduler(config);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Backup scheduler could not start.');
  process.exitCode = 1;
}
