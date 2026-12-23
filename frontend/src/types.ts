// Copyright 2024 VoteChain Contributors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

export type ProposalState = 'Active' | 'Passed' | 'Rejected' | 'Executed' | 'Cancelled';

/** Kinds of governance events surfaced on the governance calendar (#797). */
export type GovernanceEventType = 'creation' | 'voting-start' | 'voting-end' | 'activation';

/**
 * A single entry on the governance calendar, derived from indexer-backed
 * proposal data. `timestamp` is an ISO-8601 string so it can be rendered in
 * any user-selected time zone.
 */
export interface GovernanceEvent {
  /** Stable identifier, e.g. `${proposalId}:${eventType}` */
  id: string;
  /** Proposal this event belongs to; used to link to proposal details. */
  proposalId: string;
  eventType: GovernanceEventType;
  /** ISO-8601 timestamp of the event. */
  timestamp: string;
  title: string;
  /** Current state of the related proposal, used for status filtering. */
  status: ProposalState;
}

/**
 * Raw on-chain proposal struct as returned by the Stellar governance contract.
 * Used by the proposals page renderer (proposals.ts).
 */
export interface RawProposal {
  /** Numeric proposal ID from the contract */
  id: number;
  title: string;
  proposer: string;
  description: string;
  votes_yes: number;
  votes_no: number;
  votes_abstain: number;
  quorum: number;
  /** Unix timestamp (seconds) */
  start_time: number;
  /** Unix timestamp (seconds) */
  end_time: number;
  state: ProposalState;
  /** Unix timestamp (seconds); 0 if not applicable */
  execute_after: number;
}

export interface VoteRecord {
  address: string;
  type: 'For' | 'Against' | 'Abstain';
  weight: number;
  votedAt: string;
  /**
   * Optional off-chain comment reference (IPFS CID) the voter attached to
   * explain their rationale. Not validated on-chain — see issue #103.
   */
  commentHash?: string | null;
  /**
   * When this vote's weight was claimed on behalf of `address` by a delegate
   * (via `cast_vote_with_delegators`), this holds the delegate's address
   * that cast the vote. `null`/absent means `address` voted directly (#329).
   */
  viaDelegate?: string | null;
}

/**
 * Payload describing a parameter change proposal created via
 * `create_parameter_change_proposal`. Used to render a before/after diff
 * on the proposal detail page (#693).
 */
export interface ParameterChangePayload {
  /** Config key that will be updated. */
  configKey: string;
  /** Value of the config key before the proposal executes. */
  currentValue: string;
  /** Value the config key will be set to once the proposal executes. */
  proposedValue: string;
}

export interface Proposal {
  id: string;
  title: string;
  description: string;
  /** Optional proposal categories used by the frontend tag filter. */
  tags?: string[];
  /** Address of the account that created the proposal. */
  proposer: string;
  state: ProposalState;
  createdAt: string;
  /** ISO-8601 timestamp when voting opens; falls back to `createdAt` if absent. */
  votingStartAt?: string;
  /** ISO-8601 timestamp when voting closes. */
  endAt: string;
  /**
   * ISO-8601 timestamp when a passed parameter change takes effect
   * (on-chain `execute_after`); absent when not applicable.
   */
  activationAt?: string;
  /** Minimum total vote weight required for the proposal to be finalisable. */
  quorum: number;
  votesCount: number;
  totalWeight: number;
  votes: VoteRecord[];
  /**
   * Present when this proposal is a parameter change proposal; describes the
   * config key and its current vs. proposed value (#693).
   */
  parameterChange?: ParameterChangePayload | null;
}

/**
 * Quorum health classification for an active proposal (#701).
 * Derived from current votes, quorum and time remaining.
 */
export type QuorumHealthStatus = 'on-track' | 'at-risk' | 'behind';

/**
 * Cloneable proposal parameters (#700). Contains only the fields that are
 * meaningful to prefill a new draft from an existing proposal; state fields
 * (votes, timestamps, state, id, proposer) are intentionally excluded.
 */
export interface ProposalDraft {
  title: string;
  description: string;
  /** Minimum total vote weight required for the proposal to be finalisable. */
  quorum: number;
  /** Voting duration in seconds. */
  duration: number;
}

/** A single update entry on a public status incident (#705). */
export interface StatusIncidentUpdate {
  /** ISO timestamp of when this update was posted. */
  createdAt: string;
  /** Human-readable update message. */
  message: string;
  /** Optional lifecycle state at the time of the update. */
  status?: 'investigating' | 'identified' | 'monitoring' | 'resolved';
}

/** A recent incident listed on the public status page (#705). */
export interface StatusIncident {
  id: string;
  title: string;
  /** Current lifecycle state of the incident. */
  status: 'investigating' | 'identified' | 'monitoring' | 'resolved';
  /** ISO timestamp of when the incident started. */
  startedAt: string;
  /** ISO timestamp of when the incident was resolved, if applicable. */
  resolvedAt?: string | null;
  /** Chronological updates for the incident. */
  updates: StatusIncidentUpdate[];
}

/** Indexer lag metrics surfaced on the public status page (#705). */
export interface IndexerLagStatus {
  /** Lag in ledger sequence numbers between chain head and indexer. */
  lagLedgers: number;
  /** Lag in seconds between chain head and indexer. */
  lagSeconds: number;
  /** ISO timestamp of the last successfully indexed ledger. */
  lastIndexedAt: string | null;
  /** Whether the indexer is currently considered healthy. */
  healthy: boolean;
}

/** API health metrics surfaced on the public status page (#705). */
export interface ApiHealthStatus {
  /** Whether the API is currently reachable and healthy. */
  healthy: boolean;
  /** Rolling uptime percentage (0-100) over the reporting window. */
  uptimePercent: number;
  /** ISO timestamp of the most recent health check. */
  checkedAt: string;
  /** Optional latency of the last health check in milliseconds. */
  latencyMs?: number | null;
}

/** Public, unauthenticated system status payload (#705). */
export interface PublicStatus {
  /** Overall system status derived from the components below. */
  status: 'operational' | 'degraded' | 'outage';
  /** ISO timestamp of when this status payload was generated. */
  updatedAt: string;
  indexer: IndexerLagStatus;
  api: ApiHealthStatus;
  /** Recent incidents, most recent first. */
  incidents: StatusIncident[];
}
