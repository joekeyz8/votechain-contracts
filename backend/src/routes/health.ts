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

import { Pool } from "pg";
import { Router, Request, Response } from "express";
import { getConfig } from "../config";
import { getRedis } from "../middleware/redisCache";
import { log } from "../middleware/requestTracing";

const { version } = require("../../package.json") as { version?: string };
const router = Router();
const timeoutMs = getConfig().healthCheckTimeoutMs;

let dbPool: Pool | undefined;

type ComponentStatus = "healthy" | "degraded";

async function checkComponent(
  name: string,
  check: () => Promise<void>,
): Promise<ComponentStatus> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("health check timed out")),
          timeoutMs,
        );
      }),
    ]);
    return "healthy";
  } catch {
    log("warn", "health dependency check failed", { component: name });
    return "degraded";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function checkDatabase(): Promise<void> {
  const connectionString = getConfig().databaseUrl;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured.");
  }

  dbPool ??= new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
    statement_timeout: timeoutMs,
  });
  await dbPool.query("SELECT 1");
}

async function checkRedis(): Promise<void> {
  const redis = getRedis();
  if (!redis?.isOpen) {
    throw new Error("Redis is not connected.");
  }
  await redis.ping();
}

async function checkStellarRpc(): Promise<void> {
  const rpcUrl = getConfig().stellarRpcUrl;
  if (!rpcUrl) {
    throw new Error("STELLAR_RPC_URL is not configured.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getHealth",
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Stellar RPC returned HTTP ${response.status}.`);
    }

    const payload = (await response.json()) as {
      result?: { status?: string };
    };
    if (payload.result?.status !== "healthy") {
      throw new Error("Stellar RPC reported an unhealthy status.");
    }
  } finally {
    clearTimeout(timer);
  }
}

async function getComponentStatuses(includeStellarRpc = true) {
  const [db, redis, stellar_rpc] = await Promise.all([
    checkComponent("db", checkDatabase),
    checkComponent("redis", checkRedis),
    includeStellarRpc
      ? checkComponent("stellar_rpc", checkStellarRpc)
      : Promise.resolve<ComponentStatus>("healthy"),
  ]);
  return includeStellarRpc ? { db, redis, stellar_rpc } : { db, redis };
}

async function sendReadiness(
  res: Response,
  includeStellarRpc = true,
): Promise<void> {
  const components = await getComponentStatuses(includeStellarRpc);
  const healthy = Object.values(components).every(
    (status) => status === "healthy",
  );

  res.status(healthy ? 200 : 503).json({
    status: healthy ? "healthy" : "degraded",
    uptime: process.uptime(),
    version: version ?? "1.0.0",
    components,
  });
}

type IncidentUpdate = {
  message: string;
  status: string;
  createdAt: string;
};

type Incident = {
  id: string;
  title: string;
  status: string;
  impact: string;
  createdAt: string;
  resolvedAt?: string | null;
  updates: IncidentUpdate[];
};

type IndexerLag = {
  latestLedger: number | null;
  indexerLedger: number | null;
  lagLedgers: number | null;
  lagSeconds: number | null;
  lastIndexedAt: string | null;
  status: ComponentStatus;
};

const INCIDENT_COLUMNS = `
  id, title, status, impact, created_at, resolved_at,
  COALESCE(
    (
      SELECT json_agg(
        json_build_object(
          'message', iu.message,
          'status', iu.status,
          'createdAt', iu.created_at
        ) ORDER BY iu.created_at ASC
      )
      FROM incident_updates iu
      WHERE iu.incident_id = i.id
    ),
    '[]'::json
  ) AS updates
`;

function mapIncidentRow(row: Record<string, unknown>): Incident {
  const updates = Array.isArray(row.updates)
    ? (row.updates as IncidentUpdate[])
    : [];
  return {
    id: String(row.id),
    title: String(row.title),
    status: String(row.status),
    impact: String(row.impact ?? "none"),
    createdAt: new Date(row.created_at as string).toISOString(),
    resolvedAt: row.resolved_at
      ? new Date(row.resolved_at as string).toISOString()
      : null,
    updates,
  };
}

async function getRecentIncidents(limit = 10): Promise<Incident[]> {
  const connectionString = getConfig().databaseUrl;
  if (!connectionString) {
    return [];
  }

  dbPool ??= new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
    statement_timeout: timeoutMs,
  });

  const result = await dbPool.query(
    `SELECT ${INCIDENT_COLUMNS}
     FROM incidents i
     ORDER BY i.created_at DESC
     LIMIT $1`,
    [limit],
  );
  return result.rows.map(mapIncidentRow);
}

async function getIndexerLag(): Promise<IndexerLag> {
  const connectionString = getConfig().databaseUrl;
  if (!connectionString) {
    return {
      latestLedger: null,
      indexerLedger: null,
      lagLedgers: null,
      lagSeconds: null,
      lastIndexedAt: null,
      status: "degraded",
    };
  }

  dbPool ??= new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
    statement_timeout: timeoutMs,
  });

  const result = await dbPool.query(
    `SELECT
       latest_ledger,
       indexer_ledger,
       lag_ledgers,
       lag_seconds,
       last_indexed_at
     FROM indexer_metrics
     ORDER BY recorded_at DESC
     LIMIT 1`,
  );

  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    return {
      latestLedger: null,
      indexerLedger: null,
      lagLedgers: null,
      lagSeconds: null,
      lastIndexedAt: null,
      status: "degraded",
    };
  }

  const lagLedgers =
    row.lag_ledgers === null || row.lag_ledgers === undefined
      ? null
      : Number(row.lag_ledgers);
  const lagSeconds =
    row.lag_seconds === null || row.lag_seconds === undefined
      ? null
      : Number(row.lag_seconds);
  const lastIndexedAt = row.last_indexed_at
    ? new Date(row.last_indexed_at as string).toISOString()
    : null;

  const maxLagLedgers = getConfig().indexerMaxLagLedgers ?? 50;
  const maxLagSeconds = getConfig().indexerMaxLagSeconds ?? 300;
  const isDegraded =
    (lagLedgers !== null && lagLedgers > maxLagLedgers) ||
    (lagSeconds !== null && lagSeconds > maxLagSeconds) ||
    lastIndexedAt === null;

  return {
    latestLedger:
      row.latest_ledger === null || row.latest_ledger === undefined
        ? null
        : Number(row.latest_ledger),
    indexerLedger:
      row.indexer_ledger === null || row.indexer_ledger === undefined
        ? null
        : Number(row.indexer_ledger),
    lagLedgers,
    lagSeconds,
    lastIndexedAt,
    status: isDegraded ? "degraded" : "healthy",
  };
}

async function sendStatus(res: Response): Promise<void> {
  const [components, indexerLagResult, incidentsResult] = await Promise.all([
    getComponentStatuses(true),
    getIndexerLag().catch((err) => {
      log("warn", "status indexer lag check failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        latestLedger: null,
        indexerLedger: null,
        lagLedgers: null,
        lagSeconds: null,
        lastIndexedAt: null,
        status: "degraded" as ComponentStatus,
      };
    }),
    getRecentIncidents().catch((err) => {
      log("warn", "status incidents query failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      return [] as Incident[];
    }),
  ]);

  const apiHealthy = Object.values(components).every(
    (status) => status === "healthy",
  );
  const overallHealthy = apiHealthy && indexerLagResult.status === "healthy";

  res.status(200).json({
    status: overallHealthy ? "healthy" : "degraded",
    generatedAt: new Date().toISOString(),
    uptime: process.uptime(),
    version: version ?? "1.0.0",
    api: {
      status: apiHealthy ? "healthy" : "degraded",
      components,
    },
    indexer: indexerLagResult,
    incidents: incidentsResult,
  });
}

router.get("/health", (_req: Request, res: Response) => {
  void sendReadiness(res);
});

router.get("/ready", (_req: Request, res: Response) => {
  void sendReadiness(res);
});

router.get("/live", (_req: Request, res: Response) => {
  res.status(200).json({
    status: "ok",
    uptime: process.uptime(),
    version: version ?? "1.0.0",
  });
});

router.get("/healthz", (_req: Request, res: Response) => {
  res.status(200).json({
    status: "ok",
    uptime: process.uptime(),
    version: version ?? "1.0.0",
  });
});

router.get("/readyz", (_req: Request, res: Response) => {
  void sendReadiness(res, false);
});

router.get("/status", (_req: Request, res: Response) => {
  void sendStatus(res);
});

export default router;
