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
 * Tests for GovernanceDashboard component (issues #11, #104).
 * Covers: loading state, renders chart sections after real API data loads,
 * renders pie chart, line chart, quorum stat, top-voters table, and the
 * new #104 participation/pass-rate/retention stat tiles.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { GovernanceDashboard } from '../pages/GovernanceDashboard';

// Mock response shape matching GET /api/governance/analytics
// (backend/src/routes/analytics.ts).
const MOCK_ANALYTICS = {
  participation_rate: { '1': 0.5, '2': 0.75 },
  pass_rate: 0.6,
  avg_quorum_fill_rate: 0.8,
  voter_retention: ['GABC...1234'],
  by_state: { Active: 3, Passed: 12, Rejected: 5, Executed: 10, Cancelled: 2 },
  computed_at: '2026-01-01T00:00:00.000Z',
};

// Range-aware response used when the time-range selector changes.
const MOCK_ANALYTICS_90D = {
  ...MOCK_ANALYTICS,
  participation_rate: { '1': 0.4, '2': 0.65, '3': 0.9 },
  pass_rate: 0.75,
  avg_quorum_fill_rate: 0.9,
  voter_retention: ['GABC...1234', 'GDEF...5678'],
  computed_at: '2026-01-02T00:00:00.000Z',
};

// Mock response shape matching GET /api/governance/delegation-graph (#699).
const MOCK_DELEGATION_GRAPH = {
  nodes: [
    { id: 'GDELEGATOR1', label: 'GDELE...TOR1', delegated_power: 10 },
    { id: 'GDELEGATOR2', label: 'GDELE...TOR2', delegated_power: 5 },
    { id: 'GDELEGATEE1', label: 'GDELE...TEE1', delegated_power: 15 },
  ],
  edges: [
    { from: 'GDELEGATOR1', to: 'GDELEGATEE1', weight: 10 },
    { from: 'GDELEGATOR2', to: 'GDELEGATEE1', weight: 5 },
  ],
  high_concentration: true,
  concentration_threshold: 0.5,
  computed_at: '2026-01-01T00:00:00.000Z',
};

const MOCK_DELEGATION_GRAPH_LOW_CONCENTRATION = {
  ...MOCK_DELEGATION_GRAPH,
  high_concentration: false,
};

function mockFetchWithDelegationGraph(graph = MOCK_DELEGATION_GRAPH) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((url: string) => {
      if (String(url).includes('delegation-graph')) {
        return Promise.resolve({ ok: true, json: async () => graph });
      }
      return Promise.resolve({ ok: true, json: async () => MOCK_ANALYTICS });
    })
  );
}

// ── Tests ─────────────────────────────────────────────────────

describe('GovernanceDashboard', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => MOCK_ANALYTICS,
      })
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it('shows a loading message on initial render', () => {
    render(<GovernanceDashboard />);
    expect(screen.getByText(/loading governance statistics/i)).toBeInTheDocument();
  });

  it('fetches from the governance analytics API endpoint', async () => {
    render(<GovernanceDashboard />);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/governance/analytics'));
  });

  it('renders "Proposals by State" section after data loads', async () => {
    render(<GovernanceDashboard />);
    await waitFor(() =>
      expect(screen.getByText(/proposals by state/i)).toBeInTheDocument()
    );
  });

  it('renders "Participation Rate Over Time" section after data loads', async () => {
    render(<GovernanceDashboard />);
    await waitFor(() =>
      expect(screen.getByText(/participation rate over time/i)).toBeInTheDocument()
    );
  });

  it('renders "Avg Quorum Achievement" section using the real avg_quorum_fill_rate', async () => {
    render(<GovernanceDashboard />);
    await waitFor(() =>
      expect(screen.getByText(/avg quorum achievement/i)).toBeInTheDocument()
    );
    // MOCK_ANALYTICS.avg_quorum_fill_rate = 0.8 → 80%
    expect(screen.getByText('80%')).toBeInTheDocument();
  });

  it('renders the 30-day pass rate stat tile from real API data', async () => {
    render(<GovernanceDashboard />);
    await waitFor(() => expect(screen.getByText(/30-day pass rate/i)).toBeInTheDocument());
    // MOCK_ANALYTICS.pass_rate = 0.6 → 60%
    expect(screen.getByText('60%')).toBeInTheDocument();
  });

  it('renders the voter retention stat tile with the retained voter count', async () => {
    render(<GovernanceDashboard />);
    const label = await screen.findByText(/retained voters/i);
    // The count is rendered as a sibling above the label within the same tile.
    const tile = label.parentElement;
    expect(tile?.textContent).toContain('1');
  });

  it('renders "Top Voters" table with voter rows from voter_retention', async () => {
    render(<GovernanceDashboard />);
    await waitFor(() =>
      expect(screen.getByText(/top 10 voters/i)).toBeInTheDocument()
    );
    expect(screen.getByText('GABC...1234')).toBeInTheDocument();
  });

  it('renders the pie chart SVG with an accessible label', async () => {
    render(<GovernanceDashboard />);
    await waitFor(() =>
      expect(
        screen.getByRole('img', { name: /proposals by state pie chart/i })
      ).toBeInTheDocument()
    );
  });

  it('renders the line chart SVG with an accessible label', async () => {
    render(<GovernanceDashboard />);
    await waitFor(() =>
      expect(
        screen.getByRole('img', { name: /voter participation rate over time/i })
      ).toBeInTheDocument()
    );
  });

  it('shows "Last updated" timestamp after data loads, noting the 60s refresh', async () => {
    render(<GovernanceDashboard />);
    await waitFor(() =>
      expect(screen.getByText(/last updated/i)).toBeInTheDocument()
    );
    expect(screen.getByText(/refreshes every 60s/i)).toBeInTheDocument();
  });

  it('renders a time-range selector with the default range selected', async () => {
    render(<GovernanceDashboard />);
    const selector = await screen.findByRole('combobox', { name: /time range/i });
    expect(selector).toBeInTheDocument();
    expect((selector as HTMLSelectElement).value).toBe('30d');
  });

  it('refetches analytics with the range query parameter when the range changes', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => ({
      ok: true,
      json: async () => (url.includes('range=90d') ? MOCK_ANALYTICS_90D : MOCK_ANALYTICS),
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(<GovernanceDashboard />);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/governance/analytics?range=30d')
    );

    const selector = await screen.findByRole('combobox', { name: /time range/i });
    fireEvent.change(selector, { target: { value: '90d' } });

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/governance/analytics?range=90d')
    );
  });

  it('updates the displayed metrics after the time range changes', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => ({
      ok: true,
      json: async () => (url.includes('range=90d') ? MOCK_ANALYTICS_90D : MOCK_ANALYTICS),
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(<GovernanceDashboard />);
    await waitFor(() => expect(screen.getByText('80%')).toBeInTheDocument());

    const selector = await screen.findByRole('combobox', { name: /time range/i });
    fireEvent.change(selector, { target: { value: '90d' } });

    // MOCK_ANALYTICS_90D.avg_quorum_fill_rate = 0.9 → 90%
    await waitFor(() => expect(screen.getByText('90%')).toBeInTheDocument());
    // MOCK_ANALYTICS_90D.pass_rate = 0.75 → 75%
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(screen.getByText('GDEF...5678')).toBeInTheDocument();
  });

  it('renders participation-over-time, average quorum, pass rate, and top voters together', async () => {
    render(<GovernanceDashboard />);
    await waitFor(() =>
      expect(screen.getByText(/participation rate over time/i)).toBeInTheDocument()
    );
    expect(screen.getByText(/avg quorum achievement/i)).toBeInTheDocument();
    expect(screen.getByText(/30-day pass rate/i)).toBeInTheDocument();
    expect(screen.getByText(/top 10 voters/i)).toBeInTheDocument();
    expect(screen.getByText('GABC...1234')).toBeInTheDocument();
  });

  describe('delegation graph (#699)', () => {
    it('fetches the delegation graph endpoint', async () => {
      mockFetchWithDelegationGraph();
      render(<GovernanceDashboard />);
      await waitFor(() =>
        expect(fetch).toHaveBeenCalledWith('/api/governance/delegation-graph')
      );
    });

    it('renders the delegation graph section with its edges', async () => {
      mockFetchWithDelegationGraph();
      render(<GovernanceDashboard />);
      const graph = await screen.findByRole('group', {
        name: /voter delegation graph/i,
      });
      expect(graph).toBeInTheDocument();
      // Both delegation edges are rendered as labelled items.
      expect(
        screen.getByText(/GDELE\.\.\.TOR1\s*→\s*GDELE\.\.\.TEE1/)
      ).toBeInTheDocument();
      expect(
        screen.getByText(/GDELE\.\.\.TOR2\s*→\s*GDELE\.\.\.TEE1/)
      ).toBeInTheDocument();
    });

    it('flags high concentration of delegated power when the API reports it', async () => {
      mockFetchWithDelegationGraph();
      render(<GovernanceDashboard />);
      expect(
        await screen.findByRole('alert', { name: /high concentration/i })
      ).toBeInTheDocument();
      expect(
        screen.getByText(/high concentration of delegated power/i)
      ).toBeInTheDocument();
    });

    it('does not show the concentration warning when concentration is low', async () => {
      mockFetchWithDelegationGraph(MOCK_DELEGATION_GRAPH_LOW_CONCENTRATION);
      render(<GovernanceDashboard />);
      await screen.findByRole('group', { name: /voter delegation graph/i });
      expect(
        screen.queryByText(/high concentration of delegated power/i)
      ).not.toBeInTheDocument();
    });

    it('supports keyboard navigation across graph nodes with arrow keys', async () => {
      mockFetchWithDelegationGraph();
      render(<GovernanceDashboard />);
      const graph = await screen.findByRole('group', {
        name: /voter delegation graph/i,
      });
      const nodes = screen.getAllByRole('button', { name: /GDELE\.\.\./ });
      expect(nodes.length).toBeGreaterThan(1);

      // First node is focusable and receives focus on Tab.
      nodes[0].focus();
      expect(nodes[0]).toHaveFocus();

      // ArrowRight moves focus to the next node.
      fireEvent.keyDown(graph, { key: 'ArrowRight' });
      expect(nodes[1]).toHaveFocus();

      // ArrowLeft moves focus back to the previous node.
      fireEvent.keyDown(graph, { key: 'ArrowLeft' });
      expect(nodes[0]).toHaveFocus();

      // ArrowLeft from the first node wraps to the last node.
      fireEvent.keyDown(graph, { key: 'ArrowLeft' });
      expect(nodes[nodes.length - 1]).toHaveFocus();
    });
  });
});
