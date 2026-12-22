#!/usr/bin/env bash
# check-config-parity.sh
#
# Verifies that config/staging.toml and config/mainnet.toml share the same
# configuration structure (same key set, including nested tables). Values are
# expected to differ (e.g. RPC URLs, network passphrases, contract IDs) and are
# reported as documented diffs. Any key that exists in one environment but not
# the other causes a non-zero exit unless it is listed in the allowlist below.
#
# Usage: scripts/check-config-parity.sh [staging.toml] [mainnet.toml]
#
# Issue: #589

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

STAGING_CONFIG="${1:-${REPO_ROOT}/config/staging.toml}"
MAINNET_CONFIG="${2:-${REPO_ROOT}/config/mainnet.toml}"

# Documented, expected structural differences between staging and mainnet.
# Keys listed here may exist in only one environment without failing the check.
# Format: one dotted key path per line (e.g. "network.rpc_url").
# Keep this list in sync with docs/config-parity.md.
ALLOWLIST_KEYS=(
  # Environment-specific endpoints and identifiers
  "network.rpc_url"
  "network.network_passphrase"
  "network.horizon_url"
  "contracts.registry_id"
  "contracts.token_id"
  "contracts.escrow_id"
  # Environment-specific operational settings
  "app.environment"
  "app.debug"
  "logging.level"
  "telemetry.endpoint"
)

if [[ ! -f "${STAGING_CONFIG}" ]]; then
  echo "ERROR: staging config not found: ${STAGING_CONFIG}" >&2
  exit 2
fi

if [[ ! -f "${MAINNET_CONFIG}" ]]; then
  echo "ERROR: mainnet config not found: ${MAINNET_CONFIG}" >&2
  exit 2
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 is required to run the config parity check" >&2
  exit 2
fi

export STAGING_CONFIG MAINNET_CONFIG
export ALLOWLIST_KEYS_JOINED
ALLOWLIST_KEYS_JOINED="$(printf '%s\n' "${ALLOWLIST_KEYS[@]}")"

python3 - <<'PY'
import os
import sys
import tomllib

staging_path = os.environ["STAGING_CONFIG"]
mainnet_path = os.environ["MAINNET_CONFIG"]
allowlist = {
    line.strip()
    for line in os.environ.get("ALLOWLIST_KEYS_JOINED", "").splitlines()
    if line.strip()
}


def load_toml(path):
    try:
        with open(path, "rb") as fh:
            return tomllib.load(fh)
    except tomllib.TOMLDecodeError as exc:
        print(f"ERROR: failed to parse {path}: {exc}", file=sys.stderr)
        sys.exit(2)


def flatten(data, prefix=""):
    """Flatten nested tables into dotted key paths -> leaf values."""
    result = {}
    for key, value in data.items():
        dotted = f"{prefix}.{key}" if prefix else key
        if isinstance(value, dict):
            result.update(flatten(value, dotted))
        else:
            result[dotted] = value
    return result


staging = flatten(load_toml(staging_path))
mainnet = flatten(load_toml(mainnet_path))

staging_keys = set(staging)
mainnet_keys = set(mainnet)

only_staging = sorted(staging_keys - mainnet_keys)
only_mainnet = sorted(mainnet_keys - staging_keys)

undocumented = []
documented = []

for key in only_staging:
    entry = (key, "staging only")
    (documented if key in allowlist else undocumented).append(entry)

for key in only_mainnet:
    entry = (key, "mainnet only")
    (documented if key in allowlist else undocumented).append(entry)

# Report value differences for keys present in both environments.
value_diffs = []
for key in sorted(staging_keys & mainnet_keys):
    if staging[key] != mainnet[key]:
        value_diffs.append((key, staging[key], mainnet[key]))

print("Config parity check: staging vs mainnet")
print(f"  staging: {staging_path}")
print(f"  mainnet: {mainnet_path}")
print(f"  shared keys: {len(staging_keys & mainnet_keys)}")

if documented:
    print("\nDocumented structural diffs (allowed):")
    for key, kind in documented:
        print(f"  - {key} ({kind})")

if value_diffs:
    print("\nExpected value diffs (environment-specific values):")
    for key, s_val, m_val in value_diffs:
        print(f"  - {key}: staging={s_val!r} mainnet={m_val!r}")

if undocumented:
    print("\nERROR: undocumented key divergence detected:", file=sys.stderr)
    for key, kind in undocumented:
        print(f"  - {key} ({kind})", file=sys.stderr)
    print(
        "\nAdd the key to ALLOWLIST_KEYS in scripts/check-config-parity.sh "
        "with a documented rationale, or align the configs.",
        file=sys.stderr,
    )
    sys.exit(1)

print("\nOK: staging and mainnet config structures are in parity.")
PY
</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>