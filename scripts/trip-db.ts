import { backupTripDatabase, restoreTripDatabase } from '../server/trips/backup.ts';

const [operation, sourcePath, targetPath] = process.argv.slice(2);

function usage(): void {
  console.error([
    'Usage:',
    '  npm run db:backup -- <database.sqlite> <backup.sqlite>',
    '  npm run db:restore -- <backup.sqlite> <database.sqlite>',
    '',
    'Stop the application before restoring a database.',
  ].join('\n'));
  process.exitCode = 2;
}

try {
  if (!sourcePath || !targetPath || (operation !== 'backup' && operation !== 'restore')) {
    usage();
  } else if (operation === 'backup') {
    console.log(`Backup created: ${backupTripDatabase(sourcePath, targetPath)}`);
  } else {
    const result = restoreTripDatabase(sourcePath, targetPath);
    console.log(`Database restored: ${result.databasePath}`);
    if (result.previousDatabaseBackupPath) {
      console.log(`Previous database retained: ${result.previousDatabaseBackupPath}`);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Database operation failed.');
  process.exitCode = 1;
}
