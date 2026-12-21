# Database backup and restore

The backend provides a verified SQLite backup utility and CLI. Docker Compose runs a separate backup sidecar for scheduled local backups and retention. An optional rclone profile can copy completed backup files to an off-host remote.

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
- The standalone CLI does not schedule backups. Docker Compose handles the local schedule and retention; the optional rclone profile handles off-host copies.
- The app does not encrypt backup files itself. Configure an encrypted rclone remote (such as an rclone crypt remote) if encryption at the remote destination is required.


## Automatic backups with Docker Compose

The `backup` service runs the same application image as a separate, unprivileged container. It waits for the app health check, mounts the SQLite data volume and the backup volume, and has no network access. It creates a backup when it starts (by default), then repeats at the configured interval.

Set the schedule in the `backup` service's `command` in `compose.yaml`:

| Option | Default | Meaning |
| --- | ---: | --- |
| `--interval-hours` | `24` | Hours between backup runs (1–8760). |
| `--retention-days` | `30` | Remove Trip-managed backup files older than this many days (1–3650). |
| `--run-on-start` | `true` | Create a backup immediately when the sidecar starts. |

Backups are written to the Compose `backups` volume as timestamped `trip-*.sqlite` files. Retention only deletes regular files matching that naming convention; unrelated files and directories are left alone. A new backup is integrity-checked before old backups are pruned.

Check the sidecar with:

```sh
docker compose logs backup
docker compose ps backup
```

The backup volume is separate from the live database volume, but it is still on the same Docker host. It is not a substitute for off-host replication. Keep an independent copy of important backups until remote replication is configured.


## Off-host replication with rclone

An optional `remote-backup` Compose profile copies completed backup files to a remote supported by rclone. The remote service is disabled unless the profile is explicitly enabled. It mounts the local backup volume read-only and uses a separate, writable rclone configuration directory so rclone can refresh OAuth tokens. The host directory is not part of the backup volume.

1. Create the configuration directory and make it readable/writable by UID 1000 (the sidecar user):

   ```sh
   mkdir -p rclone-config
   sudo chown 1000:1000 rclone-config
   chmod 700 rclone-config
   ```

2. Create an rclone remote named `trip-remote` using the pinned rclone image:

   ```sh
   docker run --rm -it --user 1000:1000 -v "$PWD/rclone-config:/config/rclone" rclone/rclone:1.76.1 config
   ```

   Configure the remote for your storage provider and protect the resulting `rclone-config/rclone.conf` file (for example, `chmod 600 rclone-config/rclone.conf`). It contains access credentials and is excluded from Git.

3. Enable replication:

   ```sh
   docker compose --profile remote-backup up -d
   docker compose logs -f backup-replication
   ```

The service copies files every hour to `trip-remote:trip-backups`. Change that destination in the Compose command if needed. It uses `rclone copy`, not `sync`, so it does not delete remote objects when local retention prunes old backups. Only final `trip-*.sqlite` files are copied; the local scheduler publishes each backup with an atomic rename after its integrity check succeeds.

The remote profile has outbound network access. It runs as UID 1000 with a read-only root filesystem, drops Linux capabilities, mounts local backups read-only and mounts only the dedicated rclone configuration directory read-write so provider tokens can be refreshed. Remote credentials and provider-specific setup are user-managed. No live remote provider has been tested by this project.
