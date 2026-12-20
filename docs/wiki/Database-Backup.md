# Database backup and restore

The backend provides a verified SQLite backup utility and CLI. Backups are separate files; no automatic schedule or retention policy is configured.

## Create a backup

`VACUUM INTO` creates a consistent SQLite snapshot that includes committed WAL data, so the application can generally remain running. A conflicting write transaction can delay or fail the backup; the utility uses a five-second SQLite busy timeout. Run routine backups during lower write activity where practical.

```sh
npm run db:backup -- /path/to/trips.sqlite /path/to/backups/trips-2027-01-01.sqlite
```

The destination must not already exist. The backup is checked with SQLite's integrity check before the command succeeds.

## Restore a backup

**Stop the Trip application before restoring.** The restore command refuses to proceed when SQLite WAL/SHM sidecar files are present.

```sh
npm run db:restore -- /path/to/backups/trips-2027-01-01.sqlite /path/to/trips.sqlite
```

The backup is verified before replacement. If a target database already exists, it is retained as a separate `.before-restore-...` file. The replacement is staged and moved into place atomically.

## Operational notes

- Keep backups outside the live database directory where practical.
- Store backup files on a separate volume or remote backup target for disaster recovery.
- Test restores periodically; a backup file existing is not proof that an application-level recovery will succeed.
- The utility does not encrypt, schedule, upload, prune or rotate backups. Those are deployment responsibilities and follow-up work.
