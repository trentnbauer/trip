# Database backup and restore

Trip backs up its database on a schedule by itself, and keeps a set number of days of backups. There is also a backup and restore command line.

## Create a backup

`VACUUM INTO` creates a consistent SQLite snapshot that includes committed WAL data, so the application can generally remain running. A conflicting write transaction can delay or fail the backup; the utility uses a five-second SQLite busy timeout. Run routine backups during lower write activity where practical.

```sh
npm run db:backup -- /path/to/trips.sqlite /path/to/backups/trips-2027-01-01.sqlite
```

The destination must not already exist. The backup is checked with SQLite's integrity check before the command succeeds. Backup files are explicitly created with owner-only (`0600`) permissions, independent of the host's default umask.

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
- The app does not encrypt backup files itself.


## Automatic backups

The app creates a backup when it starts (by default), then repeats at the configured interval. Set the schedule in `.env`:

| Variable | Default | Meaning |
| --- | ---: | --- |
| `BACKUP_DISABLE` | `false` | `true` turns scheduled backups off, including the one at start. |
| `BACKUP_INTERVAL_HOURS` | `24` | Hours between backups (1–8760). |
| `BACKUP_RETENTION_DAYS` | `30` | Remove Trip's backup files older than this many days (1–3650). |
| `BACKUP_RUN_ON_START` | `true` | Create a backup when the app starts. |

Backups are written to the `backups` volume as timestamped `trip-*.sqlite` files. Retention only deletes regular files matching that naming; other files are left alone. A new backup is integrity-checked before old backups are removed. *Admin settings › Backups* lists them, can make one now, and has a switch that turns the schedule off or on at once. While it is off, no old backups are removed either, unless you make one by hand.

To keep backups in a folder on the host (for example one your own backup tool copies off the machine), replace `backups:/backups` in the compose file with a path such as `./backups:/backups`. The folder must be writable by the container's `node` user (UID 1000).
