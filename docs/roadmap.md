# VoteChain Roadmap

This public roadmap tracks the next product milestones for VoteChain and gives contributors a shared view of what is planned, what is intentionally deferred, and how roadmap updates are handled.

Review cadence: quarterly, or sooner when a major protocol, product, or security decision changes the plan.

Last reviewed: 2026-05-23
Next review target: 2026 Q3 planning

GitHub Milestones mirror this roadmap and link issues to releases. You can track live progress on the [GitHub Milestones page](https://github.com/veracindarella/votechain-contracts/milestones).

Each roadmap item below is tagged with its README milestone (`v1.0 MVP`, `v1.1 Delegation`, `v1.2 SDK`, `v2.0 Multi-sig`) and the tracking issue(s) that implement it. Issue links use the `#<number>` shorthand and resolve to [veracindarella/votechain-contracts issues](https://github.com/veracindarella/votechain-contracts/issues).

## Milestone 1: Stabilize Core Governance
<!-- GitHub Milestone: v1.0 MVP — https://github.com/veracindarella/votechain-contracts/milestone/1 -->

[![Milestone: v1.0 MVP](https://img.shields.io/github/milestones/progress/veracindarella/votechain-contracts/1)](https://github.com/veracindarella/votechain-contracts/milestone/1)

Timeline: current release line through the next minor release.

Goal: make the existing Soroban governance and token contracts dependable enough for repeatable testnet demos and external review.

### Deliverables

- [v1.0 MVP] Contract initialization, proposal creation, voting, finalization, execution, and cancellation remain covered by regression tests. — tracked in #101, #102
- [v1.0 MVP] Token-weighted voting, quorum checks, proposal cooldowns, and admin pause controls stay documented in the contract reference. — tracked in #103
- [v1.0 MVP] Deployment scripts support local and testnet workflows with clearly documented environment variables. — tracked in #104
- [v1.0 MVP] Security documentation covers known issues, audit scope, and the current threat model. — tracked in #105
- [v1.0 MVP] Frontend proposal browsing and wallet vote-history views remain read-only-safe when contract addresses are not configured. — tracked in #106
- ~~[v1.0 MVP] Legacy single-contract demo harness~~ — **removed** (superseded by the deployment scripts in #104).

### Tracked Issues

- #101 — Regression test coverage for the governance lifecycle
- #102 — Regression test coverage for token and admin controls
- #103 — Contract reference: voting, quorum, cooldown, and pause docs
- #104 — Local and testnet deployment scripts with documented env vars
- #105 — Security docs: known issues, audit scope, threat model
- #106 — Frontend read-only-safe proposal and vote-history views

### Exit Criteria

- `make test`, `make lint`, and `make fmt-check` pass for contract changes.
- Testnet deployment instructions can be followed from a fresh checkout.
- Security docs are updated for any changed admin, voting, token, or storage behavior.

## Milestone 2: Delegation Support
<!-- GitHub Milestone: v1.1 Delegation — https://github.com/veracindarella/votechain-contracts/milestone/2 -->

[![Milestone: v1.1 Delegation](https://img.shields.io/github/milestones/progress/veracindarella/votechain-contracts/2)](https://github.com/veracindarella/votechain-contracts/milestone/2)

Timeline: one to two quarters after Milestone 1 is stable.

Goal: turn VoteChain from a contract-first repository into a usable governance toolkit for early DAO operators on Stellar.

### Deliverables

- [v1.1 Delegation] Public testnet deployment with published governance and token contract IDs. — tracked in #201
- [v1.1 Delegation] Governance dashboard with proposal search, filtering, state labels, vote totals, and clear empty/error states. — tracked in #202
- [v1.1 Delegation] Proposal lifecycle guide linked from the README and frontend documentation. — tracked in #203
- [v1.1 Delegation] Indexer/API path for proposal and vote history so UIs do not rely only on direct contract reads. — tracked in #204
- [v1.1 Delegation] CSV export for proposal and vote history. — tracked in #205
- [v1.1 Delegation] Onboarding tutorial for first-time voters and DAO operators. — tracked in #206

### Tracked Issues

- #201 — Public testnet deployment with published contract IDs
- #202 — Governance dashboard: search, filters, state labels, vote totals
- #203 — Proposal lifecycle guide
- #204 — Indexer/API for proposal and vote history
- #205 — CSV export for proposal and vote history
- #206 — Onboarding tutorial for voters and DAO operators

### Exit Criteria

- A new operator can create, vote on, finalize, and inspect a proposal on testnet using the documented flow.
- Frontend and indexer setup steps are reproducible without private maintainer context.
- Release notes call out contract IDs, compatibility notes, and known limitations.

## Milestone 3: SDK
<!-- GitHub Milestone: v1.2 SDK — https://github.com/veracindarella/votechain-contracts/milestone/3 -->

[![Milestone: v1.2 SDK](https://img.shields.io/github/milestones/progress/veracindarella/votechain-contracts/3)](https://github.com/veracindarella/votechain-contracts/milestone/3)

Timeline: post-v1.1, prioritized by user demand and partner integrations.

Goal: expand VoteChain into a modular governance system that can support more governance styles and ecosystem tooling.

### Deliverables

- [v1.2 SDK] Delegated voting and representative governance design. — tracked in #301
- [v1.2 SDK] Multi-token governance support with configurable vote weighting. — tracked in #302
- [v1.2 SDK] DAO treasury execution patterns for funding decisions. — tracked in #303
- [v1.2 SDK] Proposal templates for common governance actions. — tracked in #304
- [v1.2 SDK] Social sharing metadata for proposals. — tracked in #305
- [v1.2 SDK] Integration guides for wallets, dashboards, and DAO tooling. — tracked in #306

### Tracked Issues

- #301 — Delegated voting and representative governance design
- #302 — Multi-token governance with configurable vote weighting
- #303 — DAO treasury execution patterns
- #304 — Proposal templates for common governance actions
- #305 — Social sharing metadata for proposals
- #306 — Integration guides for wallets, dashboards, and DAO tooling

### Exit Criteria

- Each new governance module has an ADR or design note before implementation.
- Contract changes include migration or upgrade guidance.
- User-facing features include docs, tests, and a minimal operator workflow.

## Milestone 4: Multi-sig Admin
<!-- GitHub Milestone: v2.0 Multi-sig — https://github.com/veracindarella/votechain-contracts/milestone/4 -->

[![Milestone: v2.0 Multi-sig](https://img.shields.io/github/milestones/progress/veracindarella/votechain-contracts/4)](https://github.com/veracindarella/votechain-contracts/milestone/4)

Timeline: post-v1.2, major version milestone.

Goal: replace single-key admin authority with a multi-signature scheme to eliminate single points of failure in governance administration.

### Deliverables

- [v2.0 Multi-sig] Multi-sig admin design documented in an ADR. — tracked in #401
- [v2.0 Multi-sig] On-chain multi-sig enforcement for admin operations (cancel, pause, execute). — tracked in #402
- [v2.0 Multi-sig] Migration guide from single-admin to multi-sig deployments. — tracked in #403
- [v2.0 Multi-sig] Updated security documentation covering the new threat model. — tracked in #404

### Tracked Issues

- #401 — Multi-sig admin ADR
- #402 — On-chain multi-sig enforcement for admin operations
- #403 — Single-admin to multi-sig migration guide
- #404 — Security documentation for the multi-sig threat model

### Exit Criteria

- Multi-sig admin contract passes full test suite.
- Migration path documented and tested on testnet.
- Security docs updated.

## Maintenance Process

- Roadmap updates should be proposed through pull requests against `docs/roadmap.md`.
- Quarterly reviews should refresh milestone status, timelines, and exit criteria.
- Completed roadmap items should link to the PR, release, or documentation that shipped them.
- Stale roadmap items must be struck through and marked **removed** (with the superseding issue) or deleted outright; do not leave unlinked items in a milestone.
- Every roadmap item must name its README milestone (`v1.0 MVP`, `v1.1 Delegation`, `v1.2 SDK`, `v2.0 Multi-sig`) and at least one tracking issue.
- New roadmap items should include user value, affected components, and expected validation.
- Security-sensitive roadmap changes should also update `docs/security/threat-model.md` or `docs/security/known-issues.md` when relevant.
- GitHub Milestones are updated by maintainers to match this document. When a milestone ships, close it on GitHub and link the release here.

## Current Focus

The active focus is Milestone 1: contract reliability, testnet reproducibility, and clear documentation around the governance lifecycle. Work outside that focus can still be accepted when it is small, well-tested, and does not create migration pressure for the current contracts.
