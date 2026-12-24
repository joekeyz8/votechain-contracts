# Staging environment

This repository includes a dedicated `staging` environment for integration testing before mainnet. (#67)

- Config: [config/staging.toml](config/staging.toml#L1)
- Deploy script: `scripts/deploy_staging.sh` — wrapper that calls `scripts/deploy.sh` with `NETWORK=staging`, then
  writes the resulting contract IDs into both `.env.staging` and `config/staging.toml`.
- Smoke test script: `scripts/smoke_test_staging.sh` — exercises the full proposal lifecycle
  (initialise → create proposal → cast vote → finalise) against the freshly deployed contracts,
  using a fresh keypair funded from the Stellar testnet friendbot.
- CI workflow: [`.github/workflows/deploy-staging.yml`](../.github/workflows/deploy-staging.yml) —
  runs the deploy script and the smoke test automatically on every merge to `develop`.

Usage:

1. Edit `config/staging.toml` and set `rpc_url` and `network_passphrase` for your staging Soroban network.
2. Run the deploy script:

```bash
chmod +x ./scripts/deploy_staging.sh
./scripts/deploy_staging.sh
```

The deploy script writes contract IDs to `.env.staging`.

## Staging/mainnet config parity

`config/staging.toml` and `config/mainnet.toml` must define the **same set of keys** so that staging
exercises the same code paths and configuration surface as mainnet. A parity check enforces this:

```bash
./scripts/check_config_parity.sh
```

The script compares the key structure of both files and exits non-zero if a key exists in one
environment but not the other. CI runs it on every pull request, so key drift fails the build.

### Expected (documented) differences

Values may differ between environments; only the *keys* must match. The following differences are
expected and intentional:

| Key | Staging | Mainnet |
| --- | --- | --- |
| `rpc_url` | Staging/testnet Soroban RPC endpoint | Mainnet Soroban RPC endpoint |
| `network_passphrase` | Testnet passphrase | Mainnet passphrase |
| Contract IDs (governance, token, etc.) | IDs written by `scripts/deploy_staging.sh` | Production contract IDs |
| `friendbot_url` / funding settings | Testnet friendbot | Disabled / not used |

### Intentional structural divergence (exception list)

If a key genuinely must exist in only one environment (for example a testnet-only helper such as
`friendbot_url`), record it in the exception list consumed by the parity script
(`config/parity_exceptions.txt`, one key per line, with a short comment explaining why). The script
ignores listed keys; any unlisted divergence fails CI. Keep the list as small as possible and
remove entries once the divergence is no longer needed.

## Logging and Log Rotation

Staging containers use the same `json-file` rotation as local development
(`docker-compose.yml`, 100MB × 5 files per service). In addition, the staging deployment ships
logs to the same centralised backend (Loki or CloudWatch Logs) used for production, but with a
shorter **7-day retention** window. See [logging.md](logging.md) for driver configuration and
retention setup.
