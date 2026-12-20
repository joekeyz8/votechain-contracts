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
  endAt: string;
  /** Minimum total vote weight required for the proposal to be finalisable. */
  quorum: number;
  votesCount: number;
  totalWeight: number;
  votes: VoteRecord[];
}

/**
 * A single aggregated rationale entry in a proposal's voter's guide (#702).
 * Rationale comments are grouped by `commentHash` and weighted by the voting
 * power of the voters who attached them.
 */
export interface VoterGuideEntry {
  /** Off-chain comment reference (IPFS CID) shared by the grouped votes. */
  commentHash: string;
  /** Sum of voting power of all votes that attached this rationale. */
  totalWeight: number;
  /** Fraction of the proposal's total vote weight this rationale represents (0..1). */
  share: number;
  /** Number of votes that attached this rationale. */
  voterCount: number;
  /** Breakdown of the aggregated weight by vote type. */
  weightByType: Record<VoteRecord['type'], number>;
}

/**
 * Aggregated voter's guide for a proposal, as returned by the backend
 * rationale aggregation endpoint (#702).
 */
export interface VoterGuide {
  proposalId: string;
  /** Total voting power across all votes considered for the guide. */
  totalWeight: number;
  /** Rationale entries ordered by descending `totalWeight`. */
  entries: VoterGuideEntry[];
  /** Number of votes that did not attach a rationale. */
  votesWithoutRationale: number;
  /** ISO timestamp of when the guide was last aggregated. */
  updatedAt: string;
}
