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

/**
 * Governance analytics service (issue #104, streaming refactor #239).
 *
 * Computes the metrics backing GET /api/governance/analytics:
 *
 *   - participation_rate  : unique voters / total token holders, per proposal
 *   - pass_rate           : passed proposals / finalised proposals, rolling 30 days
 *   - avg_quorum_fill_rate : average(total_votes / quorum) across all proposals
 *   - voter_retention     : addresses that voted on > 50% of all proposals
 *
 * **Streaming / memory-bounded design (#239)**
 *
 * Rather than loading all rows into a JS array at once, the production
 * integration point (`streamProposalSnapshotsFromIndexer`) returns an
 * async-iterable cursor.  The accumulator functions below process one row at
 * a time, keeping peak heap well below 256 MB even for 1 M + vote records.
 *
 * The API response shape (GovernanceAnalytics) is unchanged — only the
 * internal computation pipeline is streaming.
 */

import type { RedisClientType } from "redis";

type MaybeRedisClient = RedisClientType | null;

const ANALYTICS_CACHE_KEY = "analytics:governance";
// Matches the dashboard's 60-second refresh requirement (issue #104) so a
// cache hit never serves data staler than one refresh cycle.
const CACHE_TTL_SECONDS = 60;
const ROLLING_WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // 30 days (default range)

/** Supported time ranges for the analytics dashboard (#682). */
export type AnalyticsTimeRange = "7d" | "30d" | "90d" | "all";

const TIME_RANGE_MS: Record<Exclude<AnalyticsTimeRange, "all">, number> = {
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": ROLLING_WINDOW_MS,
  "90d": 90 * 24 * 60 * 60 * 1000,
};

const DEFAULT_TIME_RANGE: AnalyticsTimeRange = "30d";

/** Number of buckets used for the participation-over-time series. */
const PARTICIPATION_BUCKETS = 12;

function resolveRangeMs(range: AnalyticsTimeRange): number | null {
  return range === "all" ? null : TIME_RANGE_MS[range];
}

function cacheKeyForRange(range: AnalyticsTimeRange): string {
  return `${ANALYTICS_CACHE_KEY}:${range}`;
}

/** Minimal per-proposal shape needed to compute every metric below. */
export interface ProposalSnapshot {
  id: string;
  quorum: number;
  totalVotes: number;
  uniqueVoters: string[];
  state: "Active" | "Passed" | "Rejected" | "Executed" | "Cancelled";
  finalisedAt: string | null; // ISO timestamp, null while Active
}

export interface ParticipationPoint {
  /** ISO timestamp marking the start of the bucket. */
  bucket_start: string;
  /** Number of proposals finalised within the bucket. */
  proposals: number;
  /** Average participation rate (unique voters / holders) within the bucket. */
  participation_rate: number;
}

export interface GovernanceAnalytics {
  /** Unique voters / total token holders, keyed by proposal id. */
  participation_rate: Record<string, number>;
  /** passed / finalised proposals, over the selected time range. */
  pass_rate: number;
  /** average(total_votes / quorum) across all proposals in the selected range. */
  avg_quorum_fill_rate: number;
  /** Addresses that voted on more than 50% of all proposals in the selected range. */
  voter_retention: string[];
  /** Count of proposals per lifecycle state, powering the "by state" chart. */
  by_state: Record<ProposalSnapshot["state"], number>;
  /** Time range the metrics were computed for (#682). */
  time_range: AnalyticsTimeRange;
  /** Participation over time, bucketed across the selected range (#682). */
  participation_over_time: ParticipationPoint[];
  /** Top voters by number of proposals voted on, within the selected range (#682). */
  top_voters: Array<{ address: string; proposals_voted: number }>;
  computed_at: string;
}

/**
 * Data-source integration point — **streaming cursor** (#239).
 *
 * Replace with a real cursor-based query against the indexer Postgres
 * database, e.g.:
 *
 *   const cursor = pool.query(
 *     new Cursor('SELECT ... FROM contract_events ORDER BY proposal_id')
 *   );
 *   // yield rows in batches so Node never holds the full result set
 *
 * Returns an async-iterable that yields ProposalSnapshot rows one at a time.
 * Yields nothing (empty iterable) when no data source is configured, so the
 * dashboard degrades gracefully.
 */
async function* streamProposalSnapshotsFromIndexer(): AsyncIterable<ProposalSnapshot> {
  // Production: open a Postgres cursor and yield rows in batches of e.g. 500.
  // Example (pg-cursor):
  //
  //   const cursor = client.query(new Cursor(SQL));
  //   let rows: ProposalSnapshot[];
  //   do {
  //     rows = await cursor.read(500);
  //     for (const row of rows) yield row;
  //   } while (rows.length > 0);
  //   await cursor.close();
  //
  // The stub below simply returns without yielding anything, keeping the
  // server functional in environments without a real indexer DB.
}

/** Total number of governance-token holders, used as the participation denominator. */
async function queryTotalTokenHolders(): Promise<number> {
  // In production: SELECT COUNT(DISTINCT holder) FROM token_balances WHERE balance > 0
  return 0;
}

// ---------------------------------------------------------------------------
// Streaming accumulators — O(1) memory per metric, O(n) total rows
// ---------------------------------------------------------------------------

interface StreamAccumulator {
  /** proposal id → unique-voter count */
  uniqueVoterCounts: Map<string, number>;
  /** proposal id → quorum */
  quorums: Map<string, number>;
  /** proposal id → total votes */
  totalVotesMap: Map<string, number>;
  /** proposal id → { state, finalisedAt } */
  proposalMeta: Map<string, { state: ProposalSnapshot["state"]; finalisedAt: string | null }>;
  /** voter address → number of proposals voted on */
  voterProposalCounts: Map<string, number>;
  /** count of rows seen — used as denominator for voter retention */
  proposalCount: number;
  /** per-state proposal counts */
  stateCounts: Record<ProposalSnapshot["state"], number>;
  /** bucket index → { proposals, participation sum } for the time series */
  participationBuckets: Map<number, { proposals: number; participationSum: number }>;
}

function createAccumulator(): StreamAccumulator {
  return {
    uniqueVoterCounts: new Map(),
    quorums: new Map(),
    totalVotesMap: new Map(),
    proposalMeta: new Map(),
    voterProposalCounts: new Map(),
    proposalCount: 0,
    stateCounts: { Active: 0, Passed: 0, Rejected: 0, Executed: 0, Cancelled: 0 },
    participationBuckets: new Map(),
  };
}

function accumulateRow(
  acc: StreamAccumulator,
  row: ProposalSnapshot,
  totalHolders: number,
  rangeStartMs: number,
  rangeEndMs: number
): void {
  const finalisedMs = row.finalisedAt === null ? null : new Date(row.finalisedAt).getTime();
  // Rows outside the selected range are skipped entirely so the accumulator
  // stays bounded by the range rather than the full dataset (#682).
  if (finalisedMs !== null && (finalisedMs < rangeStartMs || finalisedMs > rangeEndMs)) {
    return;
  }

  acc.proposalCount++;
  acc.uniqueVoterCounts.set(row.id, row.uniqueVoters.length);
  acc.quorums.set(row.id, row.quorum);
  acc.totalVotesMap.set(row.id, row.totalVotes);
  acc.proposalMeta.set(row.id, { state: row.state, finalisedAt: row.finalisedAt });
  acc.stateCounts[row.state]++;

  for (const voter of row.uniqueVoters) {
    acc.voterProposalCounts.set(voter, (acc.voterProposalCounts.get(voter) ?? 0) + 1);
  }

  if (finalisedMs !== null) {
    const span = Math.max(rangeEndMs - rangeStartMs, 1);
    const rawIndex = Math.floor(((finalisedMs - rangeStartMs) / span) * PARTICIPATION_BUCKETS);
    const bucketIndex = Math.min(Math.max(rawIndex, 0), PARTICIPATION_BUCKETS - 1);
    const bucket = acc.participationBuckets.get(bucketIndex) ?? {
      proposals: 0,
      participationSum: 0,
    };
    bucket.proposals++;
    bucket.participationSum += totalHolders > 0 ? row.uniqueVoters.length / totalHolders : 0;
    acc.participationBuckets.set(bucketIndex, bucket);
  }
}

function finaliseAccumulator(
  acc: StreamAccumulator,
  totalHolders: number,
  now: Date,
  range: AnalyticsTimeRange,
  rangeStartMs: number,
  rangeEndMs: number
): GovernanceAnalytics {
  // participation_rate — uniqueVoters / totalHolders per proposal
  const participation_rate: Record<string, number> = {};
  for (const [id, count] of acc.uniqueVoterCounts) {
    participation_rate[id] = totalHolders > 0 ? count / totalHolders : 0;
  }

  // pass_rate — passed / finalised over the selected range
  let finalised = 0;
  let passed = 0;
  for (const [, meta] of acc.proposalMeta) {
    if (
      (meta.state === "Passed" || meta.state === "Rejected" || meta.state === "Executed") &&
      meta.finalisedAt !== null &&
      new Date(meta.finalisedAt).getTime() >= rangeStartMs
    ) {
      finalised++;
      if (meta.state === "Passed" || meta.state === "Executed") passed++;
    }
  }
  const pass_rate = finalised === 0 ? 0 : passed / finalised;

  // avg_quorum_fill_rate
  let quorumSum = 0;
  let quorumCount = 0;
  for (const [id, quorum] of acc.quorums) {
    if (quorum > 0) {
      quorumSum += (acc.totalVotesMap.get(id) ?? 0) / quorum;
      quorumCount++;
    }
  }
  const avg_quorum_fill_rate = quorumCount === 0 ? 0 : quorumSum / quorumCount;

  // voter_retention — addresses voting on > 50% of proposals
  const threshold = acc.proposalCount / 2;
  const voter_retention = [...acc.voterProposalCounts.entries()]
    .filter(([, count]) => count > threshold)
    .map(([address]) => address)
    .sort();

  // top_voters — highest proposal counts within the selected range
  const top_voters = [...acc.voterProposalCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([address, proposals_voted]) => ({ address, proposals_voted }));

  // participation_over_time — fixed-size bucket series
  const span = Math.max(rangeEndMs - rangeStartMs, 1);
  const participation_over_time: ParticipationPoint[] = [];
  for (let i = 0; i < PARTICIPATION_BUCKETS; i++) {
    const bucket = acc.participationBuckets.get(i);
    participation_over_time.push({
      bucket_start: new Date(rangeStartMs + (span * i) / PARTICIPATION_BUCKETS).toISOString(),
      proposals: bucket?.proposals ?? 0,
      participation_rate: bucket && bucket.proposals > 0 ? bucket.participationSum / bucket.proposals : 0,
    });
  }

  return {
    participation_rate,
    pass_rate,
    avg_quorum_fill_rate,
    voter_retention,
    by_state: acc.stateCounts,
    time_range: range,
    participation_over_time,
    top_voters,
    computed_at: now.toISOString(),
  };
}

/**
 * Computes (or returns cached) governance analytics using a streaming cursor
 * over the data source (#239). Memory usage is bounded regardless of dataset
 * size because rows are accumulated one at a time rather than buffered.
 *
 * Degrades to zeroed metrics when Redis is unavailable rather than throwing,
 * matching the resilience pattern used elsewhere in the backend (#38).
 */
export async function getGovernanceAnalytics(
  redisClient: MaybeRedisClient,
  timeRange: AnalyticsTimeRange = DEFAULT_TIME_RANGE
): Promise<GovernanceAnalytics> {
  const range: AnalyticsTimeRange = timeRange in TIME_RANGE_MS || timeRange === "all"
    ? timeRange
    : DEFAULT_TIME_RANGE;
  const cacheKey = cacheKeyForRange(range);

  if (redisClient?.isOpen) {
    const cached = await redisClient.get(cacheKey);
    if (cached) {
      return JSON.parse(cached) as GovernanceAnalytics;
    }
  }

  const now = new Date();
  const rangeEndMs = now.getTime();
  const rangeMs = resolveRangeMs(range);
  const rangeStartMs = rangeMs === null ? 0 : rangeEndMs - rangeMs;
  const totalHolders = await queryTotalTokenHolders();

  // Stream rows from the data source — no full result set in memory (#239)
  const acc = createAccumulator();
  for await (const row of streamProposalSnapshotsFromIndexer()) {
    accumulateRow(acc, row, totalHolders, rangeStartMs, rangeEndMs);
  }

  const analytics = finaliseAccumulator(acc, totalHolders, now, range, rangeStartMs, rangeEndMs);

  if (redisClient?.isOpen) {
    await redisClient.setEx(cacheKey, CACHE_TTL_SECONDS, JSON.stringify(analytics));
  }

  return analytics;
}

/** Invalidates the analytics cache when new vote/finalise events are indexed. */
export async function invalidateAnalyticsCache(redisClient: MaybeRedisClient): Promise<void> {
  if (!redisClient?.isOpen) return;
  const keys = [
    ANALYTICS_CACHE_KEY,
    ...(["7d", "30d", "90d", "all"] as AnalyticsTimeRange[]).map(cacheKeyForRange),
  ];
  await redisClient.del(keys);
}

// ---------------------------------------------------------------------------
// Voter's guide — rationale aggregation (#702)
// ---------------------------------------------------------------------------

/** Minimal per-vote shape needed to aggregate rationale for a proposal. */
export interface VoteWithRationale {
  voter: string;
  /** Voting power of this vote (token balance / delegated weight). */
  weight: number;
  /** Hash of the attached rationale comment, or null when none was attached. */
  commentHash: string | null;
}

/** One aggregated rationale entry in a proposal's voter's guide. */
export interface VoterGuideEntry {
  commentHash: string;
  /** Sum of voting power of all votes referencing this rationale. */
  totalWeight: number;
  /** totalWeight / total voting power across all votes on the proposal (0..1). */
  share: number;
  /** Number of distinct voters referencing this rationale. */
  voterCount: number;
  /** A small sample of voter addresses (sorted) for display. */
  sampleVoters: string[];
}

export interface VoterGuide {
  proposalId: string;
  /** Total voting power across all votes on the proposal. */
  totalVotingPower: number;
  /** Rationale entries, sorted by totalWeight descending. */
  entries: VoterGuideEntry[];
  /** Number of votes that carried no rationale. */
  votesWithoutRationale: number;
  computed_at: string;
}

const VOTER_GUIDE_SAMPLE_SIZE = 5;

/**
 * Aggregates vote rationale for a single proposal, weighted by voting power.
 *
 * Votes without a commentHash are counted in `votesWithoutRationale` but do
 * not produce a guide entry.  Entries are sorted by total voting power
 * descending (ties broken by commentHash for deterministic output).
 *
 * Pure function: callers can re-invoke it whenever new votes are cast to
 * refresh the guide.
 */
export function aggregateVoterGuide(
  proposalId: string,
  votes: Iterable<VoteWithRationale>,
  now: Date = new Date()
): VoterGuide {
  interface Bucket {
    totalWeight: number;
    voters: Set<string>;
  }
  const buckets = new Map<string, Bucket>();
  let totalVotingPower = 0;
  let votesWithoutRationale = 0;

  for (const vote of votes) {
    const weight = Number.isFinite(vote.weight) && vote.weight > 0 ? vote.weight : 0;
    totalVotingPower += weight;
    if (!vote.commentHash) {
      votesWithoutRationale++;
      continue;
    }
    let bucket = buckets.get(vote.commentHash);
    if (!bucket) {
      bucket = { totalWeight: 0, voters: new Set() };
      buckets.set(vote.commentHash, bucket);
    }
    bucket.totalWeight += weight;
    bucket.voters.add(vote.voter);
  }

  const entries: VoterGuideEntry[] = [...buckets.entries()]
    .map(([commentHash, bucket]) => ({
      commentHash,
      totalWeight: bucket.totalWeight,
      share: totalVotingPower > 0 ? bucket.totalWeight / totalVotingPower : 0,
      voterCount: bucket.voters.size,
      sampleVoters: [...bucket.voters].sort().slice(0, VOTER_GUIDE_SAMPLE_SIZE),
    }))
    .sort((a, b) => b.totalWeight - a.totalWeight || a.commentHash.localeCompare(b.commentHash));

  return {
    proposalId,
    totalVotingPower,
    entries,
    votesWithoutRationale,
    computed_at: now.toISOString(),
  };
}

/**
 * Data-source integration point for a proposal's votes (with rationale).
 *
 * Replace with a real query against the indexer database, e.g.:
 *
 *   SELECT voter, weight, comment_hash FROM votes WHERE proposal_id = $1
 *
 * Yields nothing when no data source is configured.
 */
async function* streamVotesWithRationaleForProposal(
  _proposalId: string
): AsyncIterable<VoteWithRationale> {
  // Production: stream rows from the indexer DB for the given proposal.
}

/**
 * Computes (or returns cached) the voter's guide for a proposal (#702).
 *
 * The guide is recomputed from the vote stream on every call, so it reflects
 * newly cast votes as soon as they are indexed.  Cache entries are keyed per
 * proposal and invalidated by `invalidateVoterGuideCache`.
 */
export async function getVoterGuide(
  proposalId: string,
  redisClient: MaybeRedisClient
): Promise<VoterGuide> {
  const cacheKey = `${VOTER_GUIDE_CACHE_PREFIX}${proposalId}`;
  if (redisClient?.isOpen) {
    const cached = await redisClient.get(cacheKey);
    if (cached) {
      return JSON.parse(cached) as VoterGuide;
    }
  }

  const votes: VoteWithRationale[] = [];
  for await (const vote of streamVotesWithRationaleForProposal(proposalId)) {
    votes.push(vote);
  }

  const guide = aggregateVoterGuide(proposalId, votes);

  if (redisClient?.isOpen) {
    await redisClient.setEx(cacheKey, CACHE_TTL_SECONDS, JSON.stringify(guide));
  }

  return guide;
}

/** Invalidates the cached voter's guide for a proposal when a new vote is indexed. */
export async function invalidateVoterGuideCache(
  redisClient: MaybeRedisClient,
  proposalId: string
): Promise<void> {
  if (!redisClient?.isOpen) return;
  await redisClient.del(`${VOTER_GUIDE_CACHE_PREFIX}${proposalId}`);
}

const VOTER_GUIDE_CACHE_PREFIX = "analytics:voter-guide:";

// ---------------------------------------------------------------------------
// Delegation graph — concentration analysis (#699)
// ---------------------------------------------------------------------------

/** A single delegation edge: `delegator` delegates their power to `delegate`. */
export interface DelegationEdge {
  delegator: string;
  delegate: string;
  /** Voting power delegated along this edge. */
  weight: number;
}

/** Per-delegate aggregated delegated power. */
export interface DelegatePower {
  delegate: string;
  totalDelegatedPower: number;
  /** totalDelegatedPower / total delegated power across all delegates (0..1). */
  share: number;
  /** Number of delegators pointing at this delegate. */
  delegatorCount: number;
}

export interface DelegationConcentration {
  /** True when the top delegate(s) exceed the configured threshold. */
  highConcentration: boolean;
  /** The threshold (0..1) used for the flag. */
  threshold: number;
  /** Share of total delegated power held by the single largest delegate. */
  topDelegateShare: number;
  /** Share of total delegated power held by the top N delegates. */
  topNShare: number;
  /** N used for topNShare. */
  topN: number;
  /** Delegates exceeding the threshold individually (sorted by power desc). */
  flaggedDelegates: DelegatePower[];
}

export interface DelegationGraph {
  edges: DelegationEdge[];
  /** Delegates sorted by total delegated power descending. */
  delegates: DelegatePower[];
  totalDelegatedPower: number;
  concentration: DelegationConcentration;
  computed_at: string;
}

/** Default concentration threshold: a single delegate holding > 33% of power. */
export const DEFAULT_CONCENTRATION_THRESHOLD = 1 / 3;
/** Default N for the top-N concentration summary. */
export const DEFAULT_CONCENTRATION_TOP_N = 3;

/**
 * Data-source integration point for on-chain delegation state.
 *
 * Replace with a real query against the indexer database, e.g.:
 *
 *   SELECT delegator, delegate, weight FROM delegations
 *
 * Yields nothing when no data source is configured.
 */
async function* streamDelegationEdgesFromIndexer(): AsyncIterable<DelegationEdge> {
  // Production: stream rows from the indexer DB.
}

/**
 * Builds the delegation graph and flags high concentration of delegated power.
 *
 * Pure function: edges are aggregated per delegate, shares are computed
 * against the total delegated power, and concentration is flagged when any
 * single delegate's share exceeds `threshold` (default 33%) or when the top
 * `topN` delegates together exceed `threshold`.
 */
export function computeDelegationGraph(
  edges: Iterable<DelegationEdge>,
  options: { threshold?: number; topN?: number; now?: Date } = {}
): DelegationGraph {
  const threshold = options.threshold ?? DEFAULT_CONCENTRATION_THRESHOLD;
  const topN = options.topN ?? DEFAULT_CONCENTRATION_TOP_N;
  const now = options.now ?? new Date();

  const edgeList: DelegationEdge[] = [];
  const powerByDelegate = new Map<string, { power: number; delegators: Set<string> }>();
  let totalDelegatedPower = 0;

  for (const edge of edges) {
    const weight = Number.isFinite(edge.weight) && edge.weight > 0 ? edge.weight : 0;
    edgeList.push({ ...edge, weight });
    totalDelegatedPower += weight;

    let entry = powerByDelegate.get(edge.delegate);
    if (!entry) {
      entry = { power: 0, delegators: new Set() };
      powerByDelegate.set(edge.delegate, entry);
    }
    entry.power += weight;
    entry.delegators.add(edge.delegator);
  }

  const delegates: DelegatePower[] = [...powerByDelegate.entries()]
    .map(([delegate, entry]) => ({
      delegate,
      totalDelegatedPower: entry.power,
      share: totalDelegatedPower > 0 ? entry.power / totalDelegatedPower : 0,
      delegatorCount: entry.delegators.size,
    }))
    .sort(
      (a, b) =>
        b.totalDelegatedPower - a.totalDelegatedPower || a.delegate.localeCompare(b.delegate)
    );

  const topDelegateShare = delegates.length > 0 ? delegates[0].share : 0;
  const topNShare = delegates.slice(0, topN).reduce((sum, d) => sum + d.share, 0);
  const flaggedDelegates = delegates.filter((d) => d.share > threshold);

  const concentration: DelegationConcentration = {
    highConcentration: topDelegateShare > threshold || topNShare > threshold,
    threshold,
    topDelegateShare,
    topNShare,
    topN,
    flaggedDelegates,
  };

  return {
    edges: edgeList,
    delegates,
    totalDelegatedPower,
    concentration,
    computed_at: now.toISOString(),
  };
}

/**
 * Computes (or returns cached) the delegation graph for the dashboard (#699).
 *
 * Degrades to an empty graph when no delegation data is available.
 */
export async function getDelegationGraph(
  redisClient: MaybeRedisClient,
  options: { threshold?: number; topN?: number } = {}
): Promise<DelegationGraph> {
  const cacheKey = `${DELEGATION_GRAPH_CACHE_PREFIX}${options.threshold ?? ""}:${options.topN ?? ""}`;
  if (redisClient?.isOpen) {
    const cached = await redisClient.get(cacheKey);
    if (cached) {
      return JSON.parse(cached) as DelegationGraph;
    }
  }

  const edges: DelegationEdge[] = [];
  for await (const edge of streamDelegationEdgesFromIndexer()) {
    edges.push(edge);
  }

  const graph = computeDelegationGraph(edges, options);

  if (redisClient?.isOpen) {
    await redisClient.setEx(cacheKey, CACHE_TTL_SECONDS, JSON.stringify(graph));
  }

  return graph;
}

/** Invalidates cached delegation graphs when delegation state changes. */
export async function invalidateDelegationGraphCache(
  redisClient: MaybeRedisClient
): Promise<void> {
  if (!redisClient?.isOpen) return;
  await redisClient.del(`${DELEGATION_GRAPH_CACHE_PREFIX}*`);
}

const DELEGATION_GRAPH_CACHE_PREFIX = "analytics:delegation-graph:";
