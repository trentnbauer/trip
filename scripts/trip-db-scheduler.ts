import { runBackupScheduler } from '../server/trips/backup-scheduler.ts';

try {
  const config = (await import('../server/trips/backup-scheduler.ts')).parseBackupSchedulerConfig();
  console.log('Scheduled backups enabled: every ' + config.intervalHours + ' hour(s), retaining ' + config.retentionDays + ' day(s).');
  await runBackupScheduler(config);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Backup scheduler could not start.');
  process.exitCode = 1;
}
