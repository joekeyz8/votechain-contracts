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

export type QuorumHealth = 'on-track' | 'at-risk' | 'behind';

interface QuorumProgressBarProps {
  /** Total vote weight cast so far. Maps to Proposal.totalWeight. */
  totalVotes: number;
  /** Minimum total vote weight required for the proposal to be finalisable. */
  quorum: number;
  /** When true, also renders exact "totalVotes / quorum votes" figures. */
  showExactNumbers?: boolean;
  /** Optional deadline of the voting period (used to derive time remaining). */
  endTime?: Date | string | number;
  /** Optional remaining time in seconds; takes precedence over `endTime`. */
  remainingSeconds?: number;
}

const HEALTH_LABELS: Record<QuorumHealth, string> = {
  'on-track': 'On track',
  'at-risk': 'At risk',
  behind: 'Behind',
};

const HEALTH_COLORS: Record<QuorumHealth, string> = {
  'on-track': '#16a34a',
  'at-risk': '#d97706',
  behind: '#dc2626',
};

const HEALTH_ICONS: Record<QuorumHealth, string> = {
  'on-track': '✓',
  'at-risk': '!',
  behind: '✕',
};

/**
 * Computes quorum health from current votes, quorum and time remaining.
 *
 * Returns `null` when no time information is available, since health cannot
 * be assessed without a deadline.
 */
export function getQuorumHealth(
  totalVotes: number,
  quorum: number,
  remainingSeconds: number | null,
): QuorumHealth | null {
  if (remainingSeconds === null || Number.isNaN(remainingSeconds)) {
    return null;
  }
  if (quorum <= 0 || totalVotes >= quorum) {
    return 'on-track';
  }
  if (remainingSeconds <= 0) {
    return 'behind';
  }

  // Fraction of the remaining time needed to close the gap, assuming a
  // steady vote pace. A ratio of 1 means votes must arrive at exactly the
  // pace required to hit quorum right at the deadline.
  const deficit = quorum - totalVotes;
  const requiredPace = deficit / remainingSeconds;
  const currentPace = totalVotes > 0 ? totalVotes / Math.max(1, remainingSeconds) : 0;

  // Compare the required pace against the pace achieved so far.
  if (currentPace <= 0) {
    // No votes yet: only on track if there is ample time left.
    return remainingSeconds > 24 * 60 * 60 ? 'at-risk' : 'behind';
  }

  const paceRatio = requiredPace / currentPace;
  if (paceRatio <= 1) {
    return 'on-track';
  }
  if (paceRatio <= 2) {
    return 'at-risk';
  }
  return 'behind';
}

/**
 * Displays a progress bar indicating how close a proposal is to meeting its
 * quorum threshold.
 *
 * Colour coding:
 *   - orange  (#f97316) — less than 50 % of quorum reached
 *   - green   (#22c55e) — 50 %–99 % of quorum reached
 *   - brighter green (#16a34a) — quorum fully met (≥ 100 %)
 *
 * Accessible via ARIA progressbar role with valuenow / valuemin / valuemax.
 */
export default function QuorumProgressBar({
  totalVotes,
  quorum,
  showExactNumbers = false,
  endTime,
  remainingSeconds,
}: QuorumProgressBarProps) {
  const pct = Math.min(100, quorum > 0 ? (totalVotes / quorum) * 100 : 0);
  const pctRounded = Math.round(pct);

  const fillColor =
    pct >= 100 ? '#16a34a' : pct >= 50 ? '#22c55e' : '#f97316';

  const label = pct >= 100 ? 'Quorum met!' : `Quorum: ${pctRounded}% reached`;

  const resolvedRemainingSeconds =
    remainingSeconds !== undefined
      ? remainingSeconds
      : endTime !== undefined
        ? Math.max(0, Math.floor((new Date(endTime).getTime() - Date.now()) / 1000))
        : null;

  const health = getQuorumHealth(totalVotes, quorum, resolvedRemainingSeconds);

  return (
    <div style={{ width: '100%' }}>
      {/* Track */}
      <div
        role="progressbar"
        aria-valuenow={pctRounded}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Quorum progress"
        style={{
          width: '100%',
          height: '8px',
          backgroundColor: '#e5e7eb',
          borderRadius: '4px',
          overflow: 'hidden',
        }}
      >
        {/* Fill */}
        <div
          style={{
            width: `${pct}%`,
            height: '100%',
            backgroundColor: fillColor,
            borderRadius: '4px',
            transition: 'width 0.3s ease, background-color 0.3s ease',
          }}
        />
      </div>

      {/* Text label */}
      <p
        style={{
          margin: '4px 0 0',
          fontSize: '0.75rem',
          color: fillColor,
          fontWeight: 500,
        }}
      >
        {label}
      </p>

      {/* Quorum health indicator (text + icon, not colour-only) */}
      {health !== null && (
        <p
          role="status"
          aria-label={`Quorum health: ${HEALTH_LABELS[health]}`}
          style={{
            margin: '4px 0 0',
            fontSize: '0.75rem',
            color: HEALTH_COLORS[health],
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
          }}
        >
          <span aria-hidden="true">{HEALTH_ICONS[health]}</span>
          <span>{HEALTH_LABELS[health]}</span>
        </p>
      )}

      {/* Exact numbers (optional) */}
      {showExactNumbers && (
        <p
          style={{
            margin: '2px 0 0',
            fontSize: '0.75rem',
            color: '#6b7280',
          }}
        >
          {totalVotes.toLocaleString()} / {quorum.toLocaleString()} votes
        </p>
      )}
    </div>
  );
}
