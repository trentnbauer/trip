import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Auth } from './auth.ts';
import { createHandler } from './app.ts';
import { createBackupAdminService } from './backup-admin.ts';
import { openActivityLogStore } from './activity-log.ts';
import { openTripStore } from './trips/store.ts';

test('reports backups and off-host copy state, and creates a manual backup', t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-backup-admin-'));
  const databasePath = join(directory, 'trips.sqlite');
  const backupDirectory = join(directory, 'backups');
  const statusDirectory = join(directory, 'status');
  mkdirSync(statusDirectory);
  const trips = openTripStore(databasePath);
  t.after(() => { trips.close(); rmSync(directory, { recursive: true, force: true }); });
  const service = createBackupAdminService({ databasePath, backupDirectory, statusDirectory, intervalHours: 24, retentionDays: 30 });

  assert.deepEqual(service.status().backups, []);
  assert.equal(service.status().remoteCopy.state, 'unknown');

  const created = service.runNow();
  assert.match(created.createdBackup, /^trip-\d{8}T\d{6}Z-[0-9a-f]{8}\.sqlite$/);
  assert.equal(created.latestBackup?.name, created.createdBackup);
  assert.ok((created.latestBackup?.sizeBytes ?? 0) > 0);
  assert.ok(created.nextRunAt);
  assert.equal(service.status().backups.length, 1);

  writeFileSync(join(statusDirectory, 'remote-copy-status'),
    'status=success\nlastAttemptAt=2026-12-21T08:00:00.000Z\nlastSuccessAt=2026-12-21T08:00:00.000Z\n');
  assert.deepEqual(service.status().remoteCopy, {
    state: 'success', lastAttemptAt: '2026-12-21T08:00:00.000Z', lastSuccessAt: '2026-12-21T08:00:00.000Z',
  });
});

test('backup admin routes require a signed-in administrator', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-backup-api-'));
  const databasePath = join(directory, 'trips.sqlite');
  const trips = openTripStore(databasePath), activityLog = openActivityLogStore(databasePath);
  t.after(() => { activityLog.close(); trips.close(); rmSync(directory, { recursive: true, force: true }); });
  const service = createBackupAdminService({
    databasePath, backupDirectory: join(directory, 'backups'), statusDirectory: join(directory, 'status'),
    intervalHours: 24, retentionDays: 30,
  });
  let role: 'admin' | 'member' = 'member';
  const auth = {
    disabled: false,
    handle: async () => false,
    clientAddress: () => '127.0.0.1',
    userFor: () => ({ id: 'test-user', name: 'Test user', role }),
  } as unknown as Auth;
  const server = createServer(createHandler({ auth, backupAdmin: service, activityLog }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const base = 'http://127.0.0.1:' + address.port;

  const denied = await fetch(base + '/api/admin/backups');
  assert.equal(denied.status, 403);

  role = 'admin';
  const status = await fetch(base + '/api/admin/backups');
  assert.equal(status.status, 200);
  assert.deepEqual((await status.json() as { backups: unknown[] }).backups, []);

  const run = await fetch(base + '/api/admin/backups/run', { method: 'POST' });
  assert.equal(run.status, 201);
  const result = await run.json() as { createdBackup: string };
  assert.match(result.createdBackup, /^trip-\d{8}T\d{6}Z-[0-9a-f]{8}\.sqlite$/);
  assert.equal(activityLog.list()[0].type, 'backup_created');
  assert.equal(activityLog.list()[0].actorName, 'Test user');
});
