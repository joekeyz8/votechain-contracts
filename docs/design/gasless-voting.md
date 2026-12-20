# Gasless Voting via Meta-Transactions (Exploration)

**Issue:** #697 — [Product] Add a gasless voting meta-transaction path (exploration)
**Status:** Draft / Exploration
**Dependencies:** #456 (voting contract + SDK)

## 1. Summary

Voting on-chain currently requires the voter to hold and spend gas (XLM on Stellar) to submit a `vote` transaction. This creates friction for delegates, sponsored voters, and users onboarding from custodial or fiat-only flows. This document scopes a **gasless voting path** in which a **relayer** (or sponsor) submits a vote transaction on the voter's behalf and pays the network fee, while the voter remains the only party able to authorize the vote content.

Two implementation options are evaluated:

1. **Meta-transaction relayer** — the voter signs an off-chain vote payload; a relayer wraps it in a transaction and submits it to the voting contract, which validates the voter's signature.
2. **Stellar fee-bump transaction** — the voter builds and signs the vote transaction; a sponsor wraps it in a fee-bump transaction and pays the fee.

Both options preserve the core security property: **the relayer pays fees but cannot alter, redirect, or forge the vote.**

## 2. Goals and Non-Goals

### Goals

- Allow a voter with zero XLM balance to cast a vote.
- Keep vote authorization exclusively with the voter's key.
- Prevent replay, double-voting, and relayer griefing.
- Reuse the contract-side signature validation and SDK helper introduced alongside this exploration (see §7).
- Document the trust model and security implications for reviewers and integrators.

### Non-Goals

- Changing vote weighting, quorum, or tally semantics.
- Supporting arbitrary contract calls (this path is scoped to `vote` only).
- Building a production relayer service or fee market in this issue.
- Privacy/anonymity of the voter (votes remain public on-chain).

## 3. Background

The voting contract exposes a `vote` entry point that records a voter's choice for a proposal. Today the voter must:

1. Hold XLM to cover the transaction fee (and, depending on the contract, resource fees).
2. Sign and submit the transaction from their own account.

For delegates voting on behalf of many users, or for sponsored onboarding, requiring each voter to fund an account is a significant barrier. Issue #456 introduced the primitives needed to decouple **authorization** (who approves the vote) from **submission** (who pays the fee).

## 4. Option A — Meta-Transaction Relayer

### 4.1 Flow

1. **Voter builds a vote payload** off-chain:
   - `proposal_id`
   - `choice` (e.g. `for` / `against` / `abstain`)
   - `voter` address
   - `nonce` (per-voter, monotonically increasing)
   - `deadline` (ledger sequence or timestamp after which the payload is invalid)
   - `chain_id` / contract address (domain separation)
2. **Voter signs the payload** with their account key. The signature covers the canonical encoding of all fields above.
3. **Voter sends the signed payload to the relayer** (out-of-band: API, QR, wallet integration).
4. **Relayer wraps the payload** in a transaction calling the contract's meta-vote entry point (e.g. `vote_with_signature(payload, signature)`), paying the fee from the relayer's account.
5. **Contract validates**:
   - Signature recovers/verifies against `payload.voter`.
   - `nonce` matches the voter's expected next nonce (or is unused).
   - `deadline` has not passed.
   - Domain separator matches this contract/chain.
   - Voter has not already voted on `proposal_id` (double-vote prevention).
6. **Contract records the vote** and increments the voter's nonce.

### 4.2 Trust Model

| Party | Can do | Cannot do |
| --- | --- | --- |
| Voter | Authorize a specific vote; choose relayer; revoke by not signing | — |
| Relayer | Pay fees; choose *when* to submit; censor (drop) a payload | Alter `proposal_id`, `choice`, `voter`, `nonce`, or `deadline`; forge a signature; vote twice |
| Contract | Enforce signature, nonce, deadline, double-vote rules | — |

The relayer is **untrusted for integrity** but **trusted for liveness**: it can refuse to submit, but it cannot change what is submitted. A voter can always submit the same signed payload directly (paying their own fee) or hand it to a different relayer, so censorship is not permanent as long as an alternative submission path exists.

### 4.3 Replay and Nonce Protection

- **Per-voter nonce**: stored in contract state; incremented on each successful vote. A replayed payload fails because the nonce is consumed.
- **Deadline**: bounds the window in which a signed payload is valid, limiting the value of a leaked payload.
- **Domain separation**: the signed message includes the contract address and network/chain identifier, preventing cross-contract or cross-network replay.
- **Canonical encoding**: deterministic serialization of the payload prevents signature malleability and ambiguity.

### 4.4 Double-Vote Prevention

The contract enforces one vote per `(voter, proposal_id)` regardless of submission path. The meta-vote entry point checks the same storage key as the direct `vote` entry point, so a voter cannot vote directly and then via relayer (or vice versa).

### 4.5 Relayer Griefing and Spam

- **Invalid payloads**: relayer validates signature/nonce/deadline before submitting to avoid wasting fees; contract rejects invalid payloads cheaply.
- **Spam from voters**: a voter could flood a relayer with signed payloads. Mitigations: relayer-side rate limiting per voter address, minimum reputation, or a small deposit refunded on successful submission.
- **Relayer spam against the contract**: each submission costs the relayer a fee, so spam is economically bounded; the contract's nonce check rejects duplicates.
- **Front-running**: a third party observing a signed payload could submit it first. This does not change the vote (the payload is fixed), but it can steal the relayer's role. Mitigation: relayer submits promptly, or the payload includes a relayer address (optional, at the cost of restricting who can submit).
- **Fee griefing**: a relayer could submit a payload just before its deadline to force the voter to re-sign. Mitigation: voters set generous deadlines and monitor submission.

## 5. Option B — Stellar Fee-Bump Transaction

### 5.1 Flow

1. **Voter builds and signs** a normal `vote` transaction (inner transaction) from their account. The voter's account does not need XLM for the fee.
2. **Sponsor wraps** the inner transaction in a **fee-bump transaction** (`FeeBumpTransaction`) and signs it with the sponsor's account, which pays the fee.
3. **Network executes** the inner transaction, with the fee charged to the sponsor.

### 5.2 Trust Model

- The inner transaction is fully signed by the voter; the sponsor cannot modify it (any modification invalidates the voter's signature).
- The sponsor pays the fee and can choose not to submit (liveness), but cannot alter the vote.
- The voter's account must exist on-chain (fee-bump does not create accounts) and must satisfy any sequence-number requirements.

### 5.3 Trade-offs vs. Option A

| Aspect | Meta-transaction (A) | Fee-bump (B) |
| --- | --- | --- |
| Voter needs an on-chain account | No (signature-only) | Yes |
| Contract changes required | Yes (meta-vote entry point) | No |
| Replay protection | Contract nonce + deadline | Stellar sequence number |
| Relayer flexibility | Any relayer, any time before deadline | Sponsor must wrap the exact inner tx |
| Complexity | Higher (contract + SDK) | Lower (protocol-native) |
| Cross-chain portability | Contract-level | Stellar-specific |

### 5.4 Recommendation

Prototype **Option A** first because it removes the requirement for the voter to have an on-chain account and gives the contract explicit control over nonce/deadline semantics. Keep **Option B** as a fallback for wallets that already manage Stellar accounts and prefer a protocol-native path. Both can coexist: the contract's direct `vote` entry point remains, and fee-bump works with it unchanged.

## 6. Prototype Scope

The prototype (tracked in the implementation steps for #697) includes:

- **Contract**: a `vote_with_signature` entry point that validates the voter's signature over the canonical payload, enforces nonce/deadline/domain separation, and reuses the double-vote check from `vote`.
- **SDK helper**: a function that builds and signs the canonical vote payload off-chain, and a helper that submits it via a relayer endpoint.
- **Relayer**: a minimal service that accepts a signed payload, validates it, and submits the meta-vote transaction, paying the fee.

## 7. References to Related Work

- **Contract-side signature validation**: the meta-vote entry point added in the companion implementation step validates the voter's signature against the canonical payload encoding described in §4.1 and enforces the nonce/deadline rules in §4.3–§4.4.
- **SDK helper**: the companion SDK step provides `signVotePayload(...)` (builds and signs the canonical payload) and `submitGaslessVote(...)` (sends the signed payload to a relayer). Integrators should use these helpers rather than hand-rolling the encoding to avoid signature mismatches.

## 8. Security Implications

1. **Signature replay**: mitigated by per-voter nonce, deadline, and domain separation (§4.3). Reviewers must confirm the canonical encoding is unambiguous and includes all fields.
2. **Signature malleability**: use a canonical signature scheme and reject non-canonical encodings.
3. **Cross-contract / cross-network replay**: domain separator must include contract address and network identifier.
4. **Relayer censorship**: relayer can drop payloads; voters must be able to submit directly or via another relayer. Document this in wallet UX.
5. **Front-running / relayer theft**: a third party can submit a signed payload first; the vote is unchanged, but the original relayer loses the fee. Optional relayer binding trades flexibility for protection.
6. **Double voting**: enforced by the contract for both direct and meta paths; must be tested for race conditions between the two paths.
7. **Nonce desynchronization**: if a voter submits directly and via relayer concurrently, the nonce may advance unexpectedly; the SDK should surface the current nonce and retry logic.
8. **Deadline abuse**: short deadlines can be used to grief voters into re-signing; recommend minimum deadline guidance in the SDK.
9. **Relayer key compromise**: the relayer's key only pays fees; compromise cannot forge votes but can drain the relayer's fee balance. Relayers should use dedicated, low-balance accounts.
10. **Denial of service via invalid payloads**: relayer should validate before submitting; contract should fail fast on invalid signatures.
11. **Privacy**: votes are public on-chain regardless of submission path; gasless voting does not add privacy and may link voter and relayer addresses. Document this.
12. **Fee-bump specifics (Option B)**: sponsor cannot alter the inner transaction; ensure the inner transaction's sequence number and fee are correct, and that the sponsor account is funded. Fee-bump does not bypass the voter's account existence requirement.
13. **Upgrade/compatibility**: adding a meta-vote entry point must not change existing `vote` semantics; both paths must share the same double-vote storage.
14. **Audit scope**: the signature validation and nonce logic are security-critical and should be included in the next contract audit.

## 9. Open Questions

- Should the payload optionally bind a specific relayer address?
- What is the recommended nonce storage layout (per-voter counter vs. bitmap)?
- Should the relayer API be standardized (request/response schema) for wallet interoperability?
- Do we need a fee-reimbursement mechanism for relayers, or is sponsorship sufficient?

## 10. Acceptance Criteria Mapping

- **Design doc scopes the gasless-voting path and trust model** — §1–§5.
- **Prototype relayer submits a vote on a voter's behalf** — §6 (implementation steps).
- **Security implications documented** — §8.