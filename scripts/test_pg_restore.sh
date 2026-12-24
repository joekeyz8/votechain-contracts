#!/usr/bin/env bash
#
# Automated PostgreSQL restore test for the indexer database.
#
# This script proves that a pg_dump backup produced by the scheduled backup
# job is actually usable:
#   1. Starts a fresh, throwaway PostgreSQL instance via Docker Compose.
#   2. Loads the backup dump into it.
#   3. Runs the indexer migrations against the restored database.
#   4. Verifies the expected schema and sample data are present.
#
# It exits non-zero on any failure so CI can use it as a gate.
#
# Usage:
#   scripts/test_pg_restore.sh [path/to/backup.dump]
#
# Environment variables:
#   BACKUP_FILE          Path to the pg_dump backup (default: latest in BACKUP_DIR)
#   BACKUP_DIR           Directory containing backups (default: ./backups)
#   COMPOSE_FILE         Docker Compose file to use (default: docker-compose.yml)
#   PG_SERVICE           Compose service name for PostgreSQL (default: postgres)
#   PG_USER              PostgreSQL user (default: indexer)
#   PG_PASSWORD          PostgreSQL password (default: indexer)
#   PG_DB                PostgreSQL database name (default: indexer)
#   MIGRATIONS_DIR       Directory containing indexer migrations (default: ./migrations)
#   KEEP_CONTAINERS      Set to 1 to leave containers running for debugging
#   RESTORE_TIMEOUT      Seconds to wait for PostgreSQL readiness (default: 60)
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

BACKUP_DIR="${BACKUP_DIR:-${REPO_ROOT}/backups}"
COMPOSE_FILE="${COMPOSE_FILE:-${REPO_ROOT}/docker-compose.yml}"
PG_SERVICE="${PG_SERVICE:-postgres}"
PG_USER="${PG_USER:-indexer}"
PG_PASSWORD="${PG_PASSWORD:-indexer}"
PG_DB="${PG_DB:-indexer}"
MIGRATIONS_DIR="${MIGRATIONS_DIR:-${REPO_ROOT}/migrations}"
KEEP_CONTAINERS="${KEEP_CONTAINERS:-0}"
RESTORE_TIMEOUT="${RESTORE_TIMEOUT:-60}"

# Compose project name is scoped so the test never collides with a running dev stack.
COMPOSE_PROJECT="${COMPOSE_PROJECT:-pg-restore-test-$$}"

log()  { printf '[test_pg_restore] %s\n' "$*" >&2; }
fail() { printf '[test_pg_restore] ERROR: %s\n' "$*" >&2; exit 1; }

cleanup() {
  local status=$?
  if [[ "${KEEP_CONTAINERS}" == "1" ]]; then
    log "KEEP_CONTAINERS=1 set; leaving compose project '${COMPOSE_PROJECT}' running."
    return
  fi
  log "Tearing down compose project '${COMPOSE_PROJECT}'..."
  docker compose -p "${COMPOSE_PROJECT}" -f "${COMPOSE_FILE}" down -v --remove-orphans >/dev/null 2>&1 || true
  exit "${status}"
}
trap cleanup EXIT

compose() {
  docker compose -p "${COMPOSE_PROJECT}" -f "${COMPOSE_FILE}" "$@"
}

psql_exec() {
  # Run psql inside the postgres container against the restored database.
  compose exec -T -e PGPASSWORD="${PG_PASSWORD}" "${PG_SERVICE}" \
    psql -v ON_ERROR_STOP=1 -U "${PG_USER}" -d "${PG_DB}" "$@"
}

# ---------------------------------------------------------------------------
# 1. Resolve the backup file to restore.
# ---------------------------------------------------------------------------
if [[ $# -ge 1 && -n "${1:-}" ]]; then
  BACKUP_FILE="$1"
elif [[ -n "${BACKUP_FILE:-}" ]]; then
  BACKUP_FILE="${BACKUP_FILE}"
else
  BACKUP_FILE="$(find "${BACKUP_DIR}" -maxdepth 1 -type f \( -name '*.dump' -o -name '*.sql' -o -name '*.sql.gz' \) 2>/dev/null | sort | tail -n 1 || true)"
fi

[[ -n "${BACKUP_FILE:-}" ]] || fail "No backup file found. Pass one as an argument or set BACKUP_FILE/BACKUP_DIR."
[[ -f "${BACKUP_FILE}" ]] || fail "Backup file does not exist: ${BACKUP_FILE}"
[[ -s "${BACKUP_FILE}" ]] || fail "Backup file is empty: ${BACKUP_FILE}"
log "Using backup file: ${BACKUP_FILE}"

# ---------------------------------------------------------------------------
# 2. Start a fresh PostgreSQL instance.
# ---------------------------------------------------------------------------
command -v docker >/dev/null 2>&1 || fail "docker is required but not installed."
docker compose version >/dev/null 2>&1 || fail "docker compose is required but not available."
[[ -f "${COMPOSE_FILE}" ]] || fail "Compose file not found: ${COMPOSE_FILE}"

log "Starting fresh PostgreSQL instance (project: ${COMPOSE_PROJECT})..."
compose up -d --wait "${PG_SERVICE}" || fail "Failed to start PostgreSQL service '${PG_SERVICE}'."

log "Waiting for PostgreSQL to accept connections (timeout: ${RESTORE_TIMEOUT}s)..."
deadline=$(( $(date +%s) + RESTORE_TIMEOUT ))
until compose exec -T "${PG_SERVICE}" pg_isready -U "${PG_USER}" -d "${PG_DB}" >/dev/null 2>&1; do
  if [[ $(date +%s) -ge ${deadline} ]]; then
    fail "PostgreSQL did not become ready within ${RESTORE_TIMEOUT}s."
  fi
  sleep 1
done
log "PostgreSQL is ready."

# ---------------------------------------------------------------------------
# 3. Load the backup into the fresh instance.
# ---------------------------------------------------------------------------
log "Loading backup into database '${PG_DB}'..."
case "${BACKUP_FILE}" in
  *.sql.gz)
    gunzip -c "${BACKUP_FILE}" | compose exec -T -e PGPASSWORD="${PG_PASSWORD}" "${PG_SERVICE}" \
      psql -v ON_ERROR_STOP=1 -U "${PG_USER}" -d "${PG_DB}" >/dev/null
    ;;
  *.sql)
    compose exec -T -e PGPASSWORD="${PG_PASSWORD}" "${PG_SERVICE}" \
      psql -v ON_ERROR_STOP=1 -U "${PG_USER}" -d "${PG_DB}" < "${BACKUP_FILE}" >/dev/null
    ;;
  *.dump|*.backup|*.pgdump)
    compose exec -T -e PGPASSWORD="${PG_PASSWORD}" "${PG_SERVICE}" \
      pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error \
      -U "${PG_USER}" -d "${PG_DB}" < "${BACKUP_FILE}" >/dev/null
    ;;
  *)
    # Fall back to pg_restore; if that fails, try plain SQL.
    if ! compose exec -T -e PGPASSWORD="${PG_PASSWORD}" "${PG_SERVICE}" \
      pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error \
      -U "${PG_USER}" -d "${PG_DB}" < "${BACKUP_FILE}" >/dev/null 2>&1; then
      compose exec -T -e PGPASSWORD="${PG_PASSWORD}" "${PG_SERVICE}" \
        psql -v ON_ERROR_STOP=1 -U "${PG_USER}" -d "${PG_DB}" < "${BACKUP_FILE}" >/dev/null
    fi
    ;;
esac
log "Backup loaded successfully."

# ---------------------------------------------------------------------------
# 4. Run the indexer migrations against the restored database.
# ---------------------------------------------------------------------------
if [[ -d "${MIGRATIONS_DIR}" ]]; then
  shopt -s nullglob
  migration_files=("${MIGRATIONS_DIR}"/*.sql)
  shopt -u nullglob
  if [[ ${#migration_files[@]} -gt 0 ]]; then
    log "Running ${#migration_files[@]} migration file(s) from ${MIGRATIONS_DIR}..."
    for migration in "${migration_files[@]}"; do
      log "  applying $(basename "${migration}")"
      compose exec -T -e PGPASSWORD="${PG_PASSWORD}" "${PG_SERVICE}" \
        psql -v ON_ERROR_STOP=1 -U "${PG_USER}" -d "${PG_DB}" < "${migration}" >/dev/null \
        || fail "Migration failed: ${migration}"
    done
    log "Migrations applied successfully."
  else
    log "No .sql migration files found in ${MIGRATIONS_DIR}; skipping migration step."
  fi
else
  log "Migrations directory not found (${MIGRATIONS_DIR}); skipping migration step."
fi

# ---------------------------------------------------------------------------
# 5. Verify schema and sample data are present.
# ---------------------------------------------------------------------------
log "Verifying restored schema and data..."

# 5a. The database must contain at least one user table.
table_count="$(psql_exec -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE';")"
table_count="${table_count//[[:space:]]/}"
[[ "${table_count}" =~ ^[0-9]+$ ]] || fail "Could not determine table count (got '${table_count}')."
if [[ "${table_count}" -lt 1 ]]; then
  fail "Restored database has no user tables in schema 'public'."
fi
log "Found ${table_count} table(s) in schema 'public'."

# 5b. The indexer events table must exist (core schema check).
events_exists="$(psql_exec -tAc "SELECT to_regclass('public.events') IS NOT NULL;")"
events_exists="${events_exists//[[:space:]]/}"
[[ "${events_exists}" == "t" ]] || fail "Expected table 'public.events' to exist after restore."

# 5c. The events table must have the expected core columns.
missing_cols="$(psql_exec -tAc "
  SELECT string_agg(col, ', ')
  FROM (VALUES ('id'), ('contract_id'), ('event_type'), ('ledger'), ('created_at')) AS expected(col)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'events' AND column_name = expected.col
  );
")"
missing_cols="${missing_cols//[[:space:]]/}"
if [[ -n "${missing_cols}" ]]; then
  fail "Table 'events' is missing expected columns: ${missing_cols}"
fi
log "Schema check passed: 'events' table and core columns present."

# 5d. Sample data check: the backup must contain at least one row in events.
row_count="$(psql_exec -tAc "SELECT count(*) FROM public.events;")"
row_count="${row_count//[[:space:]]/}"
[[ "${row_count}" =~ ^[0-9]+$ ]] || fail "Could not count rows in 'events' (got '${row_count}')."
if [[ "${row_count}" -lt 1 ]]; then
  fail "Restored 'events' table is empty; backup appears to contain no sample data."
fi
log "Data check passed: 'events' contains ${row_count} row(s)."

# 5e. Basic integrity: every event row must have a non-null id and contract_id.
bad_rows="$(psql_exec -tAc "SELECT count(*) FROM public.events WHERE id IS NULL OR contract_id IS NULL;")"
bad_rows="${bad_rows//[[:space:]]/}"
[[ "${bad_rows}" =~ ^[0-9]+$ ]] || fail "Could not validate row integrity (got '${bad_rows}')."
if [[ "${bad_rows}" -ne 0 ]]; then
  fail "Found ${bad_rows} event row(s) with NULL id or contract_id."
fi
log "Integrity check passed."

log "SUCCESS: backup '${BACKUP_FILE}' restored and verified."
exit 0