# @votechain/sdk

Typed TypeScript SDK for the VoteChain governance Soroban contract. Wraps
manual XDR construction and Soroban RPC calls behind typed methods so
integrators do not need to hand-build contract invocations.

## Install

```bash
npm install @votechain/sdk
```

## Quickstart (runnable against testnet)

A complete, runnable example that creates a proposal and casts a vote against
testnet lives in [`docs/examples/sdk-quickstart.md`](../docs/examples/sdk-quickstart.md).

Setup:

```bash
# Funded testnet account secret key (server-side signing only)
export VOTECHAIN_SECRET_KEY="S..."
# Contract id from config/testnet.toml
export VOTECHAIN_CONTRACT_ID="C..."
# Optional overrides
export VOTECHAIN_RPC_URL="https://soroban-testnet.stellar.org"
export VOTECHAIN_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
```

Run it:

```bash
npm run example:quickstart
```

Expected output (ids and hashes vary per run):

```text
Connected to testnet as G...
Created proposal #1: "Quickstart proposal" (state: Open)
Cast Yes vote on proposal #1
Proposal #1 state: Passed
hasVoted: true
```

The example is executed in the SDK CI against testnet, so it doubles as a
smoke test for the published client.

## Usage

```ts
import { VoteChainClient, RawKeySigner, Networks } from "@votechain/sdk";

const client = new VoteChainClient({
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: Networks.TESTNET,
  contractId: "C...", // from config/testnet.toml
});

// Raw secret key signing (server-side scripts, tests):
const signer = new RawKeySigner("S...");

// Or Freighter wallet signing in a browser:
// import * as freighterApi from "@stellar/freighter-api";
// const signer = new FreighterSigner(freighterApi);

const voter = await signer.publicKey();
await client.castVote(signer, { voter, proposalId: 1n, vote: "Yes" });

const proposal = await client.getProposal(voter, 1n);
console.log(proposal.title, proposal.state);
```

## API

- `initialize(signer, params)`
- `createProposal(signer, params) -> { hash, value: proposalId }`
- `castVote(signer, params)` — `params.commentHash` is optional (issue #103)
- `finalise(signer, proposalId)`
- `getProposal(readAs, proposalId) -> Proposal`
- `listProposals(readAs, offset, limit) -> Proposal[]`
- `hasVoted(readAs, proposalId, voter) -> boolean`
- `getVote(readAs, proposalId, voter) -> VoteRecord | null`

All returned objects are fully typed (no `any`); `i128`/`u64` contract
fields are returned as `bigint`.

See `docs/examples/sdk-quickstart.md` for the runnable testnet quickstart and
`docs/examples/javascript.md` for a full walkthrough, including how the raw XDR
pattern this SDK wraps looks without it.

## Versioning policy

The SDK follows [Semantic Versioning](https://semver.org/) and is versioned
independently of the contracts and the rest of the repository.

- **MAJOR** — breaking changes to exported types, method signatures, or the
  shape of returned objects (for example renaming a `Proposal` field or
  changing a method's parameters).
- **MINOR** — backwards-compatible additions, such as new client methods,
  new optional parameters, or new exported helpers.
- **PATCH** — backwards-compatible fixes, documentation updates, and
  dependency bumps that do not change the public API.

The version lives in `sdk/package.json`. Bump it in the same pull request
that changes the SDK, and keep `CHANGELOG.md` (if present) in sync. The
version in `package.json` must match the release tag used to publish.

## Publishing to npm

Publishing is automated from the release workflow and runs only when a
release tag matching `sdk-v*` (for example `sdk-v0.3.0`) is pushed. The
workflow:

1. Checks out the tagged commit and installs dependencies with a locked
   install (`npm ci`).
2. Runs the SDK test suite and type check; a failure aborts the publish.
3. Verifies that the tag version matches `sdk/package.json`.
4. Publishes with `npm publish --provenance --access public` using the
   `NPM_TOKEN` repository secret (a granular npm automation token scoped to
   the `@votechain` package).

`NPM_TOKEN` is stored as an encrypted GitHub Actions secret and is never
committed. Rotate it in the npm account settings and update the secret if it
is ever exposed.

### Provenance

Provenance is enabled on every published package. The workflow grants
`id-token: write` so npm can attest, via OIDC, that the tarball was built by
this repository's release workflow from the tagged commit.

To verify a published version:

```bash
npm view @votechain/sdk@<version> dist.attestations
```

or inspect the "Provenance" badge on the package page at
`https://www.npmjs.com/package/@votechain/sdk`. A package published without
provenance indicates the release workflow was bypassed and should be
investigated.
