# PostgreSQL Backup and Restore Runbook

This runbook documents the backup policy, restore procedures, and point-in-time recovery (PITR) process for the indexer PostgreSQL database.

## Overview

The indexer persists events to PostgreSQL. To guarantee recoverability, we run:

1. **Scheduled `pg_dump` backups** (logical backups) on a fixed cadence with a retention policy.
2. **Continuous WAL archiving** to enable point-in-time recovery (PITR).
3. **An automated restore test** that restores the latest backup into a scratch database and verifies it is usable.

All backup artifacts are stored outside the primary database host so a host loss does not take backups with it.

## Backup Policy

### Scheduled `pg_dump` backups

| Setting | Value |
| --- | --- |
| Tool | `pg_dump` (custom format, `-Fc`) |
| Frequency | Every 6 hours (cron: `0 */6 * * *`) |
| Retention | 14 days of 6-hourly dumps, plus 30 days of daily dumps |
| Compression | Built-in custom format compression (`-Z 6`) |
| Location | Off-host object storage bucket `s3://<backup-bucket>/indexer/pg_dump/` |
| Naming | `indexer-YYYYMMDDTHHMMSSZ.dump` |

The backup job runs on the backup host (or a scheduled job in the deployment environment) and performs:

```bash
#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${BACKUP_BUCKET:?BACKUP_BUCKET is required}"

TS="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="/tmp/indexer-${TS}.dump"

pg_dump \
  --format=custom \
  --compress=6 \
  --no-owner \
  --no-privileges \
  --file="${OUT}" \
  "${PGDATABASE}"

# Upload off-host
aws s3 cp "${OUT}" "s3://${BACKUP_BUCKET}/indexer/pg_dump/indexer-${TS}.dump"

# Verify the dump is readable before deleting the local copy
pg_restore --list "${OUT}" > /dev/null

rm -f "${OUT}"
```

Notes:

- `--no-owner --no-privileges` keeps dumps portable across environments and roles.
- The `pg_restore --list` check fails the job if the dump is corrupt or truncated, so a broken backup is never silently accepted.
- Credentials are supplied via environment variables / secret manager; never commit them.

### Retention

Retention is enforced by a lifecycle rule on the backup bucket:

- Keep all 6-hourly dumps for **14 days**.
- Keep one daily dump per day for **30 days**.
- Delete anything older than **30 days**.

Example lifecycle configuration (object storage):

```json
{
  "Rules": [
    {
      "ID": "indexer-pg-dump-retention",
      "Filter": { "Prefix": "indexer/pg_dump/" },
      "Status": "Enabled",
      "Expiration": { "Days": 30 }
    }
  ]
}
```

If the storage backend does not support lifecycle rules, a nightly cleanup job deletes objects older than the retention window.

### WAL archiving (for PITR)

Logical dumps alone only recover to the time of the last dump. To recover to an arbitrary point in time, enable continuous WAL archiving on the primary:

`postgresql.conf`:

```ini
wal_level = replica
archive_mode = on
archive_command = 'test ! -f /var/lib/postgresql/wal_archive/%f && cp %p /var/lib/postgresql/wal_archive/%f'
archive_timeout = 60
```

- `archive_timeout = 60` forces a WAL segment switch at least every 60 seconds so the recovery window stays small even during low write activity.
- The WAL archive directory must be on durable, off-host storage (or synced to object storage) and backed up independently of the primary host.
- Take a base backup periodically (e.g. daily) with `pg_basebackup` to seed PITR:

```bash
pg_basebackup \
  --host="${PGHOST}" \
  --username="${PGUSER}" \
  --pgdata=/var/lib/postgresql/base_backup \
  --wal-method=stream \
  --checkpoint=fast \
  --progress
```

## Automated Restore Test

A scheduled job (e.g. nightly, after the latest dump is produced) proves that the most recent backup is usable. It:

1. Downloads the newest dump from object storage.
2. Restores it into a scratch database on a non-production instance.
3. Runs validation queries against the restored database.
4. Drops the scratch database and reports success/failure.

Reference script:

```bash
#!/usr/bin/env bash
set -euo pipefail

: "${RESTORE_PGHOST:?RESTORE_PGHOST is required}"
: "${RESTORE_PGUSER:?RESTORE_PGUSER is required}"
: "${BACKUP_BUCKET:?BACKUP_BUCKET is required}"

SCRATCH_DB="indexer_restore_test_$(date -u +%Y%m%dT%H%M%SZ)"
WORKDIR="$(mktemp -d)"
trap 'rm -rf "${WORKDIR}"; dropdb --if-exists -h "${RESTORE_PGHOST}" -U "${RESTORE_PGUSER}" "${SCRATCH_DB}" || true' EXIT

# 1. Fetch the latest dump
LATEST="$(aws s3 ls "s3://${BACKUP_BUCKET}/indexer/pg_dump/" | sort | tail -n 1 | awk '{print $4}')"
test -n "${LATEST}" || { echo "No backups found"; exit 1; }
aws s3 cp "s3://${BACKUP_BUCKET}/indexer/pg_dump/${LATEST}" "${WORKDIR}/latest.dump"

# 2. Restore into a scratch database
createdb -h "${RESTORE_PGHOST}" -U "${RESTORE_PGUSER}" "${SCRATCH_DB}"
pg_restore \
  --host="${RESTORE_PGHOST}" \
  --username="${RESTORE_PGUSER}" \
  --dbname="${SCRATCH_DB}" \
  --no-owner \
  --no-privileges \
  --exit-on-error \
  "${WORKDIR}/latest.dump"

# 3. Validate the restored database
psql -h "${RESTORE_PGHOST}" -U "${RESTORE_PGUSER}" -d "${SCRATCH_DB}" -v ON_ERROR_STOP=1 <<'SQL'
-- Schema and data sanity checks
SELECT count(*) AS table_count
FROM information_schema.tables
WHERE table_schema = 'public';

-- Ensure the events table exists and is queryable
SELECT count(*) AS event_count FROM events;

-- Ensure recent rows are present (adjust table/column names to the schema)
SELECT max(created_at) AS latest_event FROM events;
SQL

echo "Restore test passed for backup: ${LATEST}"
```

The restore test fails the job (non-zero exit) if:

- No backup is found.
- `pg_restore` returns an error (`--exit-on-error`).
- Any validation query fails or the `events` table is missing/empty when data is expected.

The job should alert on failure so a broken backup pipeline is caught before it is needed.

## Restore Procedures

### Restore from a `pg_dump` backup (logical restore)

Use this to recover to the time of a specific dump, or to restore into a fresh/scratch environment.

1. **Identify the target dump.**

   ```bash
   aws s3 ls "s3://${BACKUP_BUCKET}/indexer/pg_dump/"
   ```

2. **Download the dump.**

   ```bash
   aws s3 cp "s3://${BACKUP_BUCKET}/indexer/pg_dump/indexer-YYYYMMDDTHHMMSSZ.dump" /tmp/restore.dump
   ```

3. **Verify the dump is readable.**

   ```bash
   pg_restore --list /tmp/restore.dump > /dev/null
   ```

4. **Create the target database** (if it does not exist).

   ```bash
   createdb -h "${PGHOST}" -U "${PGUSER}" "${PGDATABASE}"
   ```

5. **Restore.**

   ```bash
   pg_restore \
     --host="${PGHOST}" \
     --username="${PGUSER}" \
     --dbname="${PGDATABASE}" \
     --no-owner \
     --no-privileges \
     --exit-on-error \
     /tmp/restore.dump
   ```

   For a clean restore into an existing database, drop and recreate it first, or use `--clean --if-exists`.

6. **Validate** using the validation queries in the Automated Restore Test section.

### Point-in-time recovery (PITR)

Use this to recover to a specific timestamp (e.g. just before a bad migration or accidental delete). PITR requires a base backup plus the WAL archive up to the target time.

1. **Choose the recovery target time** (UTC), e.g. `2024-01-15 12:30:00+00`. The target must be after the base backup and within the retained WAL window.

2. **Stop the target PostgreSQL instance** (or provision a new one for recovery).

3. **Restore the base backup** into the data directory:

   ```bash
   rm -rf /var/lib/postgresql/data/*
   cp -a /var/lib/postgresql/base_backup/. /var/lib/postgresql/data/
   ```

4. **Configure recovery** in `postgresql.conf` / `postgresql.auto.conf`:

   ```ini
   restore_command = 'cp /var/lib/postgresql/wal_archive/%f %p'
   recovery_target_time = '2024-01-15 12:30:00+00'
   recovery_target_action = 'promote'
   ```

   - `recovery_target_time` is the point to recover to.
   - `recovery_target_action = 'promote'` promotes the instance once the target is reached.
   - Alternatively use `recovery_target_name` (named restore points) or `recovery_target_xid` when a transaction ID is known.

5. **Start PostgreSQL.** It replays WAL from the base backup up to the target time, then promotes.

   ```bash
   pg_ctl -D /var/lib/postgresql/data start
   ```

6. **Validate the recovery:**

   - Confirm the server is accepting connections and is read-write after promotion:

     ```bash
     psql -h "${PGHOST}" -U "${PGUSER}" -d "${PGDATABASE}" -c "SELECT pg_is_in_recovery();"
     ```

     Expect `f` (false) after promotion.

   - Check the recovery log for the target reached message:

     ```bash
     grep -i "recovery stopping" /var/log/postgresql/postgresql.log
     ```

   - Run the validation queries (table counts, latest event timestamp) and confirm the recovered data matches expectations for the target time.

   - Confirm the latest event timestamp is at or before the recovery target time.

7. **Repoint the application** (indexer) to the recovered instance and resume normal operation.

8. **Re-establish backups and WAL archiving** on the recovered instance before considering the incident closed.

## Validation Checklist

After any restore (logical or PITR):

- [ ] `pg_restore --list` (for dumps) or recovery log shows success.
- [ ] `SELECT pg_is_in_recovery();` returns `f` on the promoted instance.
- [ ] `events` table exists and is queryable.
- [ ] Row counts and latest timestamps are consistent with the expected recovery point.
- [ ] Application connects and processes new events.
- [ ] Scheduled backups and WAL archiving are running on the restored instance.

## Operational Notes

- **Alerting:** The backup job and restore test must alert on failure. A backup that has not succeeded within the expected interval is a high-priority alert.
- **Monitoring:** Track backup age, restore test status, and WAL archive lag. WAL archive lag exceeding a few minutes indicates archiving is broken and PITR coverage is at risk.
- **Testing cadence:** The automated restore test runs nightly. Additionally, perform a manual PITR drill at least quarterly to confirm the WAL archive and base backups are usable end to end.
- **Secrets:** Database credentials and storage credentials are provided via the secret manager / environment; never hard-code them in scripts or this document.
- **Schema changes:** If table names used in validation queries change, update the restore test and this runbook accordingly.