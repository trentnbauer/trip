import { parentPort, workerData } from 'node:worker_threads';
import { runBackupCycle } from './backup-scheduler.ts';

// Started by runBackupInBackground. An error thrown here reaches it too.
parentPort!.postMessage(runBackupCycle(workerData));
