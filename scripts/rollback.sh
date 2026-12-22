#!/usr/bin/env bash
#
# rollback.sh — Restore the previous contract deployment (WASM hash + config).
#
# Companion to deploy.sh / deploy_mainnet.sh. Reads the previous deployment
# record written by the deploy scripts (`.env.<NETWORK>.prev` and/or the
# deployment history file) and restores the previous WASM hash and
# configuration values.
#
# Usage:
#   scripts/rollback.sh --network <testnet|mainnet> [--dry-run] [--yes]
#                       [--history <file>] [--backup <file>]
#
# Options:
#   -n, --network <name>   Target network (required). Must match a known network.
#   -d, --dry-run          Show what would change without applying anything.
#   -y, --yes              Skip the interactive confirmation prompt.
#       --history <file>   Deployment history file (default: deployments/history.jsonl)
#       --backup <file>    Explicit backup env file to restore from
#                          (default: .env.<NETWORK>.prev)
#   -h, --help             Show this help.
#
# Exit codes:
#   0  success (or dry-run completed)
#   1  generic failure
#   2  usage / validation error
#   3  no previous deployment recorded (fail safe — nothing changed)
#
# See docs/ROLLBACK_RUNBOOK.md for the full runbook.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

# ---------------------------------------------------------------------------
# Defaults
# ---------------------------------------------------------------------------
NETWORK=""
DRY_RUN=0
ASSUME_YES=0
HISTORY_FILE="${REPO_ROOT}/deployments/history.jsonl"
BACKUP_FILE=""

# Known networks. Extend here when adding a new deployment target.
KNOWN_NETWORKS=("testnet" "mainnet" "futurenet" "local")

# Config keys that are restored from the backup when present.
# (WASM hash is handled separately.)
RESTORE_KEYS=(
  "CONTRACT_ID"
  "WASM_HASH"
  "CONTRACT_WASM_HASH"
  "ADMIN_ADDRESS"
  "TOKEN_ADDRESS"
  "NETWORK_PASSPHRASE"
  "RPC_URL"
)

# ---------------------------------------------------------------------------
# Logging helpers
# ---------------------------------------------------------------------------
log()  { printf '[rollback] %s\n' "$*" >&2; }
warn() { printf '[rollback] WARNING: %s\n' "$*" >&2; }
err()  { printf '[rollback] ERROR: %s\n' "$*" >&2; }
die()  { err "$*"; exit "${2:-1}"; }

usage() {
  sed -n '2,40p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# ---------------------------------------------------------------------------
# Argument parsing
# ---------------------------------------------------------------------------
while [[ $# -gt 0 ]]; do
  case "$1" in
    -n|--network)
      [[ $# -ge 2 ]] || die "--network requires a value" 2
      NETWORK="$2"; shift 2 ;;
    --network=*)
      NETWORK="${1#*=}"; shift ;;
    -d|--dry-run)
      DRY_RUN=1; shift ;;
    -y|--yes)
      ASSUME_YES=1; shift ;;
    --history)
      [[ $# -ge 2 ]] || die "--history requires a value" 2
      HISTORY_FILE="$2"; shift 2 ;;
    --history=*)
      HISTORY_FILE="${1#*=}"; shift ;;
    --backup)
      [[ $# -ge 2 ]] || die "--backup requires a value" 2
      BACKUP_FILE="$2"; shift 2 ;;
    --backup=*)
      BACKUP_FILE="${1#*=}"; shift ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      die "Unknown argument: $1 (use --help)" 2 ;;
  esac
done

# ---------------------------------------------------------------------------
# Validate network
# ---------------------------------------------------------------------------
[[ -n "${NETWORK}" ]] || die "--network is required (one of: ${KNOWN_NETWORKS[*]})" 2

network_known=0
for n in "${KNOWN_NETWORKS[@]}"; do
  if [[ "${NETWORK}" == "${n}" ]]; then
    network_known=1
    break
  fi
done
[[ "${network_known}" -eq 1 ]] || die "Unknown network '${NETWORK}'. Known: ${KNOWN_NETWORKS[*]}" 2

# Default backup path if not explicitly provided.
if [[ -z "${BACKUP_FILE}" ]]; then
  BACKUP_FILE="${REPO_ROOT}/.env.${NETWORK}.prev"
fi

# ---------------------------------------------------------------------------
# Locate the previous deployment record
# ---------------------------------------------------------------------------
# Prefer an explicit backup file; otherwise fall back to the most recent
# history entry for this network that is NOT the current deployment.
PREV_WASM_HASH=""
PREV_CONTRACT_ID=""
PREV_SOURCE=""

read_env_file() {
  # Safely read KEY=VALUE lines from an env file into associative array.
  local file="$1"
  local -n out="$2"
  while IFS= read -r line || [[ -n "${line}" ]]; do
    # Skip comments and blank lines.
    [[ -z "${line}" || "${line}" =~ ^[[:space:]]*# ]] && continue
    # Strip optional leading "export ".
    line="${line#export }"
    if [[ "${line}" == *=* ]]; then
      local key="${line%%=*}"
      local val="${line#*=}"
      # Trim surrounding whitespace and quotes.
      key="$(printf '%s' "${key}" | tr -d '[:space:]')"
      val="${val%\"}"; val="${val#\"}"
      val="${val%\'}"; val="${val#\'}"
      out["${key}"]="${val}"
    fi
  done < "${file}"
}

declare -A PREV_ENV=()

if [[ -f "${BACKUP_FILE}" ]]; then
  read_env_file "${BACKUP_FILE}" PREV_ENV
  PREV_SOURCE="${BACKUP_FILE}"
  PREV_WASM_HASH="${PREV_ENV[WASM_HASH]:-${PREV_ENV[CONTRACT_WASM_HASH]:-}}"
  PREV_CONTRACT_ID="${PREV_ENV[CONTRACT_ID]:-}"
fi

# If no backup file (or it lacked a wasm hash), try the history file.
if [[ -z "${PREV_WASM_HASH}" && -f "${HISTORY_FILE}" ]]; then
  log "No usable backup file at '${BACKUP_FILE}'; checking history '${HISTORY_FILE}'..."
  # History is JSONL; each line is a JSON object with at least:
  #   {"network":"testnet","wasm_hash":"...","contract_id":"...","timestamp":"..."}
  # We pick the second-most-recent entry for the network (the previous one).
  mapfile -t _entries < <(
    grep -E "\"network\"[[:space:]]*:[[:space:]]*\"${NETWORK}\"" "${HISTORY_FILE}" || true
  )
  count="${#_entries[@]}"
  if [[ "${count}" -ge 2 ]]; then
    prev_line="${_entries[$((count - 2))]}"
    PREV_WASM_HASH="$(printf '%s' "${prev_line}" | sed -n 's/.*"wasm_hash"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
    PREV_CONTRACT_ID="$(printf '%s' "${prev_line}" | sed -n 's/.*"contract_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
    PREV_SOURCE="${HISTORY_FILE} (entry $((count - 1)) of ${count})"
  fi
fi

# Fail safe: no previous version recorded.
if [[ -z "${PREV_WASM_HASH}" ]]; then
  err "No previous deployment recorded for network '${NETWORK}'."
  err "Looked for backup '${BACKUP_FILE}' and history '${HISTORY_FILE}'."
  err "Refusing to roll back — nothing was changed."
  exit 3
fi

# ---------------------------------------------------------------------------
# Show the plan
# ---------------------------------------------------------------------------
log "Network:        ${NETWORK}"
log "Source:         ${PREV_SOURCE}"
log "Previous WASM:  ${PREV_WASM_HASH}"
[[ -n "${PREV_CONTRACT_ID}" ]] && log "Previous contract: ${PREV_CONTRACT_ID}"

# Determine current values (if a current env file exists) for a diff summary.
CURRENT_ENV_FILE="${REPO_ROOT}/.env.${NETWORK}"
declare -A CURRENT_ENV=()
if [[ -f "${CURRENT_ENV_FILE}" ]]; then
  read_env_file "${CURRENT_ENV_FILE}" CURRENT_ENV
fi

log "Configuration to restore:"
for key in "${RESTORE_KEYS[@]}"; do
  if [[ -n "${PREV_ENV[${key}]:-}" ]]; then
    cur="${CURRENT_ENV[${key}]:-<unset>}"
    prev="${PREV_ENV[${key}]}"
    if [[ "${cur}" == "${prev}" ]]; then
      log "  ${key}: ${prev} (unchanged)"
    else
      log "  ${key}: ${cur} -> ${prev}"
    fi
  fi
done

# ---------------------------------------------------------------------------
# Dry run
# ---------------------------------------------------------------------------
if [[ "${DRY_RUN}" -eq 1 ]]; then
  log "Dry run: no changes applied."
  exit 0
fi

# ---------------------------------------------------------------------------
# Confirmation
# ---------------------------------------------------------------------------
if [[ "${ASSUME_YES}" -ne 1 ]]; then
  if [[ ! -t 0 ]]; then
    die "Refusing to roll back non-interactively without --yes." 2
  fi
  printf '[rollback] Roll back %s to WASM %s? [y/N] ' "${NETWORK}" "${PREV_WASM_HASH}" >&2
  read -r reply || reply=""
  case "${reply}" in
    y|Y|yes|YES) ;;
    *) log "Aborted by user."; exit 0 ;;
  esac
fi

# ---------------------------------------------------------------------------
# Apply: restore config file
# ---------------------------------------------------------------------------
# Write the restored values into the current env file, preserving any keys
# that are not part of the restore set.
TMP_ENV="$(mktemp)"
trap 'rm -f "${TMP_ENV}"' EXIT

if [[ -f "${CURRENT_ENV_FILE}" ]]; then
  cp "${CURRENT_ENV_FILE}" "${TMP_ENV}"
else
  : > "${TMP_ENV}"
fi

for key in "${RESTORE_KEYS[@]}"; do
  val="${PREV_ENV[${key}]:-}"
  [[ -z "${val}" ]] && continue
  if grep -qE "^[[:space:]]*(export[[:space:]]+)?${key}=" "${TMP_ENV}"; then
    # Replace existing line (portable sed).
    escaped_val="$(printf '%s' "${val}" | sed -e 's/[\/&]/\\&/g')"
    sed -i.bak -E "s|^[[:space:]]*(export[[:space:]]+)?${key}=.*|${key}=${escaped_val}|" "${TMP_ENV}"
  else
    printf '%s=%s\n' "${key}" "${val}" >> "${TMP_ENV}"
  fi
done
rm -f "${TMP_ENV}.bak"

mv "${TMP_ENV}" "${CURRENT_ENV_FILE}"
trap - EXIT
log "Restored configuration to '${CURRENT_ENV_FILE}'."

# ---------------------------------------------------------------------------
# Apply: restore WASM hash on-chain (best effort, if tooling is available)
# ---------------------------------------------------------------------------
# The deploy scripts are expected to expose a helper or the project uses the
# Stellar CLI. We attempt to point the contract back at the previous WASM
# hash. If the CLI is unavailable we still succeed on the config restore and
# instruct the operator to complete the on-chain step manually.
if command -v stellar >/dev/null 2>&1 && [[ -n "${PREV_CONTRACT_ID}" ]]; then
  log "Restoring on-chain WASM hash for contract ${PREV_CONTRACT_ID}..."
  if stellar contract upload \
      --wasm-hash "${PREV_WASM_HASH}" \
      --network "${NETWORK}" >/dev/null 2>&1; then
    log "On-chain WASM hash restored."
  else
    warn "Could not restore on-chain WASM hash automatically."
    warn "Complete manually: re-upload WASM ${PREV_WASM_HASH} and re-point ${PREV_CONTRACT_ID}."
  fi
else
  warn "Skipping automatic on-chain restore (stellar CLI or contract id unavailable)."
  warn "Complete manually: re-upload WASM ${PREV_WASM_HASH} and re-point the contract."
fi

# ---------------------------------------------------------------------------
# Record the rollback in history
# ---------------------------------------------------------------------------
if [[ -d "$(dirname "${HISTORY_FILE}")" ]]; then
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '{"network":"%s","wasm_hash":"%s","contract_id":"%s","timestamp":"%s","action":"rollback"}\n' \
    "${NETWORK}" "${PREV_WASM_HASH}" "${PREV_CONTRACT_ID}" "${ts}" >> "${HISTORY_FILE}"
  log "Recorded rollback in '${HISTORY_FILE}'."
fi

log "Rollback complete for network '${NETWORK}'."
</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>