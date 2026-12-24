import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface StatusIncidentUpdate {
  id?: string | number;
  status?: string;
  message: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface StatusIncident {
  id: string | number;
  title: string;
  status?: string;
  impact?: string;
  createdAt?: string;
  updatedAt?: string;
  resolvedAt?: string | null;
  updates?: StatusIncidentUpdate[];
}

export interface StatusResponse {
  indexer?: {
    lagSeconds?: number;
    lagBlocks?: number;
    lastIndexedAt?: string;
    healthy?: boolean;
  };
  api?: {
    status?: string;
    healthy?: boolean;
    uptimeSeconds?: number;
    uptimePercent?: number;
    version?: string;
  };
  incidents?: StatusIncident[];
  updatedAt?: string;
  timestamp?: string;
}

const POLL_INTERVAL_MS = 30_000;

function formatDuration(totalSeconds: number | undefined | null): string {
  if (totalSeconds === undefined || totalSeconds === null || Number.isNaN(totalSeconds)) {
    return '—';
  }
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (days === 0 && hours === 0) parts.push(`${secs}s`);
  return parts.join(' ');
}

function formatLag(lagSeconds: number | undefined | null): string {
  if (lagSeconds === undefined || lagSeconds === null || Number.isNaN(lagSeconds)) {
    return '—';
  }
  if (lagSeconds < 60) {
    return `${Math.round(lagSeconds)}s`;
  }
  return formatDuration(lagSeconds);
}

function formatTimestamp(value: string | undefined | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function normalizeHealth(value: string | undefined | null): 'healthy' | 'degraded' | 'down' | 'unknown' {
  if (!value) return 'unknown';
  const v = value.toLowerCase();
  if (v === 'ok' || v === 'healthy' || v === 'up' || v === 'operational') return 'healthy';
  if (v === 'degraded' || v === 'warning' || v === 'partial') return 'degraded';
  if (v === 'down' || v === 'error' || v === 'unhealthy' || v === 'outage') return 'down';
  return 'unknown';
}

const healthColors: Record<string, string> = {
  healthy: '#16a34a',
  degraded: '#d97706',
  down: '#dc2626',
  unknown: '#6b7280',
};

const healthLabels: Record<string, string> = {
  healthy: 'Operational',
  degraded: 'Degraded',
  down: 'Down',
  unknown: 'Unknown',
};

const Status: React.FC = () => {
  const [data, setData] = useState<StatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const mountedRef = useRef(true);

  const fetchStatus = useCallback(async () => {
    try {
      const response = await fetch('/api/status', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'omit',
      });

      if (!response.ok) {
        throw new Error(`Status endpoint returned ${response.status}`);
      }

      const json = (await response.json()) as StatusResponse;
      if (!mountedRef.current) return;

      setData(json);
      setError(null);
      setLastUpdated(new Date());
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load status');
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    fetchStatus();
    const interval = setInterval(fetchStatus, POLL_INTERVAL_MS);
    return () => {
      mountedRef.current = false;
      clearInterval(interval);
    };
  }, [fetchStatus]);

  const apiHealth = normalizeHealth(data?.api?.status ?? (data?.api?.healthy ? 'healthy' : undefined));
  const indexerHealthy =
    data?.indexer?.healthy !== undefined
      ? data.indexer.healthy
        ? 'healthy'
        : 'down'
      : data?.indexer?.lagSeconds !== undefined
        ? data.indexer.lagSeconds <= 60
          ? 'healthy'
          : 'degraded'
        : 'unknown';

  const incidents = data?.incidents ?? [];

  return (
    <div style={{ maxWidth: 960, margin: '0 auto', padding: '24px 16px', fontFamily: 'system-ui, sans-serif' }}>
      <header style={{ marginBottom: 24 }}>
        <h1 style={{ margin: 0, fontSize: 28 }}>System Status</h1>
        <p style={{ margin: '8px 0 0', color: '#6b7280' }}>
          Live indexer lag, API health, and recent incidents.
        </p>
        <p style={{ margin: '4px 0 0', color: '#9ca3af', fontSize: 13 }}>
          Last updated: {lastUpdated ? lastUpdated.toLocaleString() : '—'}
        </p>
      </header>

      {loading && !data && (
        <div role="status" style={{ padding: 16, background: '#f3f4f6', borderRadius: 8 }}>
          Loading status…
        </div>
      )}

      {error && (
        <div
          role="alert"
          style={{
            padding: 16,
            background: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#991b1b',
            borderRadius: 8,
            marginBottom: 16,
          }}
        >
          Unable to load status: {error}
          {data ? ' (showing last known data)' : ''}
        </div>
      )}

      {data && (
        <>
          <section
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: 16,
              marginBottom: 24,
            }}
          >
            <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: 16 }}>
              <h2 style={{ margin: 0, fontSize: 16, color: '#374151' }}>API Health</h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 12,
                    height: 12,
                    borderRadius: '50%',
                    background: healthColors[apiHealth],
                    display: 'inline-block',
                  }}
                />
                <span style={{ fontWeight: 600 }}>{healthLabels[apiHealth]}</span>
              </div>
              <dl style={{ margin: '12px 0 0', fontSize: 14, color: '#4b5563' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <dt>Uptime</dt>
                  <dd style={{ margin: 0 }}>
                    {data.api?.uptimePercent !== undefined
                      ? `${data.api.uptimePercent.toFixed(2)}%`
                      : formatDuration(data.api?.uptimeSeconds)}
                  </dd>
                </div>
                {data.api?.version && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                    <dt>Version</dt>
                    <dd style={{ margin: 0 }}>{data.api.version}</dd>
                  </div>
                )}
              </dl>
            </div>

            <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: 16 }}>
              <h2 style={{ margin: 0, fontSize: 16, color: '#374151' }}>Indexer Lag</h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 12,
                    height: 12,
                    borderRadius: '50%',
                    background: healthColors[indexerHealthy],
                    display: 'inline-block',
                  }}
                />
                <span style={{ fontWeight: 600 }}>{healthLabels[indexerHealthy]}</span>
              </div>
              <dl style={{ margin: '12px 0 0', fontSize: 14, color: '#4b5563' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <dt>Lag</dt>
                  <dd style={{ margin: 0 }}>{formatLag(data.indexer?.lagSeconds)}</dd>
                </div>
                {data.indexer?.lagBlocks !== undefined && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                    <dt>Blocks behind</dt>
                    <dd style={{ margin: 0 }}>{data.indexer.lagBlocks}</dd>
                  </div>
                )}
                {data.indexer?.lastIndexedAt && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                    <dt>Last indexed</dt>
                    <dd style={{ margin: 0 }}>{formatTimestamp(data.indexer.lastIndexedAt)}</dd>
                  </div>
                )}
              </dl>
            </div>
          </section>

          <section>
            <h2 style={{ fontSize: 20, marginBottom: 12 }}>Recent Incidents</h2>
            {incidents.length === 0 ? (
              <p style={{ color: '#6b7280' }}>No recent incidents.</p>
            ) : (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {incidents.map((incident) => (
                  <li
                    key={incident.id}
                    style={{
                      border: '1px solid #e5e7eb',
                      borderRadius: 8,
                      padding: 16,
                      marginBottom: 12,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                      <h3 style={{ margin: 0, fontSize: 16 }}>{incident.title}</h3>
                      <span style={{ fontSize: 13, color: '#6b7280' }}>
                        {incident.status ?? 'Update'}
                        {incident.impact ? ` · ${incident.impact}` : ''}
                      </span>
                    </div>
                    <p style={{ margin: '6px 0 0', fontSize: 13, color: '#9ca3af' }}>
                      Started: {formatTimestamp(incident.createdAt)}
                      {incident.resolvedAt ? ` · Resolved: ${formatTimestamp(incident.resolvedAt)}` : ''}
                    </p>

                    {incident.updates && incident.updates.length > 0 && (
                      <ul style={{ listStyle: 'none', padding: 0, margin: '12px 0 0' }}>
                        {incident.updates.map((update, idx) => (
                          <li
                            key={update.id ?? idx}
                            style={{
                              borderLeft: '2px solid #e5e7eb',
                              paddingLeft: 12,
                              marginBottom: 8,
                            }}
                          >
                            <div style={{ fontSize: 13, color: '#6b7280' }}>
                              {update.status ? <strong>{update.status}</strong> : null}
                              {update.status ? ' · ' : ''}
                              {formatTimestamp(update.createdAt ?? update.updatedAt)}
                            </div>
                            <p style={{ margin: '4px 0 0', fontSize: 14 }}>{update.message}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
};

export default Status;