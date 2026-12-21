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
 * VoteChain governance alerts bot.
 *
 * Polls the backend API for proposals and posts notifications to Discord
 * (via an incoming webhook) and/or Telegram (via the Bot API) when a
 * proposal is created, finalised, or executed.
 *
 * Environment:
 *   DISCORD_WEBHOOK_URL   (optional) Discord webhook URL — store as a secret
 *   TELEGRAM_BOT_TOKEN    (optional) Telegram Bot API token from @BotFather
 *   TELEGRAM_CHAT_ID      (optional) Telegram chat/channel ID to send alerts to
 *   API_URL               Backend base URL (default http://localhost:3001)
 *   FRONTEND_URL          Frontend base URL for deep links (default http://localhost:3000)
 *   POLL_INTERVAL_MS      Poll interval in ms (default 30000)
 *   DIGEST_INTERVAL_MS    Weekly digest interval in ms (default 7 days)
 *   DIGEST_FROM_EMAIL     Sender address for digest emails (optional)
 *   DIGEST_STORE_PATH     JSON file used to persist digest subscriptions (optional)
 *
 * At least one notification channel (Discord or Telegram) must be configured.
 */

import { createHash, randomBytes } from "crypto";
import { promises as fs } from "fs";

interface Proposal {
  id: number | string;
  title?: string;
  state?: string;
  status?: string;
  executed?: boolean;
}

interface Vote {
  id?: number | string;
  proposalId: number | string;
  voter?: string;
  support?: string | boolean;
  weight?: string | number;
  timestamp?: string | number;
}

interface DigestSubscriber {
  email: string;
  token: string;
  subscribedAt: string;
  unsubscribedAt?: string;
}

interface DigestEvent {
  kind: EventKind | "VoteCast";
  proposalId: string;
  title?: string;
  detail?: string;
  at: string;
}

// ── Channel configuration ───────────────────────────────────────────────────

const DISCORD_WEBHOOK = process.env.DISCORD_WEBHOOK_URL;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const API_URL = (process.env.API_URL ?? "http://localhost:3001").replace(/\/$/, "");
const FRONTEND_URL = (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/$/, "");
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 30000);
const DIGEST_INTERVAL_MS = Number(
  process.env.DIGEST_INTERVAL_MS ?? 7 * 24 * 60 * 60 * 1000,
);
const DIGEST_FROM_EMAIL = process.env.DIGEST_FROM_EMAIL ?? "governance@votechain.local";
const DIGEST_STORE_PATH = process.env.DIGEST_STORE_PATH ?? "";

const FINAL_STATES = new Set([
  "passed",
  "rejected",
  "failed",
  "defeated",
  "succeeded",
  "cancelled",
  "expired",
]);

type EventKind = "ProposalCreated" | "ProposalFinalised" | "ProposalExecuted";

const seen = new Map<string, string>();
let initialised = false;

// ── Digest subscription storage ─────────────────────────────────────────────

const subscribers = new Map<string, DigestSubscriber>();
let subscribersLoaded = false;

/** Deterministic, non-reversible token derived from the subscriber email. */
function tokenForEmail(email: string): string {
  const salt = process.env.DIGEST_TOKEN_SALT ?? "votechain-digest";
  return createHash("sha256")
    .update(`${salt}:${email.toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
}

function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

async function loadSubscribers(): Promise<void> {
  if (subscribersLoaded) return;
  subscribersLoaded = true;
  if (!DIGEST_STORE_PATH) return;
  try {
    const raw = await fs.readFile(DIGEST_STORE_PATH, "utf8");
    const parsed = JSON.parse(raw) as DigestSubscriber[];
    for (const sub of parsed) {
      if (sub?.email) subscribers.set(normaliseEmail(sub.email), sub);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") console.error("Failed to load digest subscribers:", err);
  }
}

async function persistSubscribers(): Promise<void> {
  if (!DIGEST_STORE_PATH) return;
  const data = JSON.stringify([...subscribers.values()], null, 2);
  await fs.writeFile(DIGEST_STORE_PATH, data, "utf8");
}

/** Subscribes an email address to the weekly governance digest. */
export async function subscribe(email: string): Promise<DigestSubscriber> {
  await loadSubscribers();
  const key = normaliseEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key)) {
    throw new Error(`Invalid email address: ${email}`);
  }
  const existing = subscribers.get(key);
  if (existing && !existing.unsubscribedAt) return existing;
  const sub: DigestSubscriber = {
    email: key,
    token: existing?.token ?? tokenForEmail(key),
    subscribedAt: new Date().toISOString(),
  };
  subscribers.set(key, sub);
  await persistSubscribers();
  return sub;
}

/**
 * Unsubscribes immediately using the per-user token.  The subscriber is
 * removed from the active set before any further digest can be sent.
 */
export async function unsubscribe(token: string): Promise<boolean> {
  await loadSubscribers();
  for (const [key, sub] of subscribers) {
    if (sub.token === token) {
      sub.unsubscribedAt = new Date().toISOString();
      subscribers.set(key, sub);
      await persistSubscribers();
      return true;
    }
  }
  return false;
}

/** Returns the active (subscribed) digest recipients. */
export async function activeSubscribers(): Promise<DigestSubscriber[]> {
  await loadSubscribers();
  return [...subscribers.values()].filter((s) => !s.unsubscribedAt);
}

export function unsubscribeUrl(token: string): string {
  return `${FRONTEND_URL}/digest/unsubscribe?token=${encodeURIComponent(token)}`;
}

// ── Helpers ────────────────────────────────────────────────────────────────

function stateOf(p: Proposal): string {
  if (p.executed) return "executed";
  return String(p.state ?? p.status ?? "active").toLowerCase();
}

/** Whether at least one notification channel is configured. */
function hasChannel(): boolean {
  return Boolean(DISCORD_WEBHOOK) || Boolean(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID);
}

// ── Message formatters ─────────────────────────────────────────────────────

/**
 * Formats a message for Discord using Discord markdown (`**bold**`, backtick
 * code spans).
 */
export function formatDiscordMessage(kind: EventKind, p: Proposal): string {
  const title = p.title ?? "(untitled)";
  const link = `${FRONTEND_URL}/proposals/${p.id}`;
  const headline: Record<EventKind, string> = {
    ProposalCreated: "🗳️ **New proposal created**",
    ProposalFinalised: "✅ **Proposal finalised**",
    ProposalExecuted: "🚀 **Proposal executed**",
  };
  return [
    headline[kind],
    `**#${p.id}** — ${title}`,
    `State: \`${stateOf(p)}\``,
    link,
  ].join("\n");
}

/**
 * Escapes characters that Telegram's Markdown parser treats as formatting
 * markers so that proposal titles display verbatim.
 */
function escapeTelegram(text: string): string {
  // In legacy Markdown, escape: *, _, `, [
  return text.replace(/([*_`\[])/g, "\\$1");
}

/**
 * Formats a message for Telegram using Telegram Markdown (`*bold*`,
 * `[text](url)`, backtick code spans).
 *
 * Telegram uses single-asterisk bold whereas Discord uses double-asterisk,
 * so a separate formatter is required.
 */
export function formatTelegramMessage(kind: EventKind, p: Proposal): string {
  const title = escapeTelegram(p.title ?? "(untitled)");
  const link = `${FRONTEND_URL}/proposals/${p.id}`;
  const state = stateOf(p);
  const headline: Record<EventKind, string> = {
    ProposalCreated: "🗳️ *New proposal created*",
    ProposalFinalised: "✅ *Proposal finalised*",
    ProposalExecuted: "🚀 *Proposal executed*",
  };
  return [
    headline[kind],
    `*#${p.id}* — ${title}`,
    `State: \`${state}\``,
    `[View proposal](${link})`,
  ].join("\n");
}

// ── Channel senders ────────────────────────────────────────────────────────

/** Posts a message to Discord via an incoming webhook. */
async function postDiscord(content: string): Promise<void> {
  if (!DISCORD_WEBHOOK) return;
  const res = await fetch(DISCORD_WEBHOOK, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  if (!res.ok)
    console.error(`Discord webhook failed: ${res.status} ${await res.text()}`);
}

/** Posts a message to a Telegram chat via the Bot API sendMessage endpoint. */
async function postTelegram(content: string): Promise<void> {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const res = await fetch(
    `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: content,
        parse_mode: "Markdown",
        disable_web_page_preview: true,
      }),
    },
  );
  if (!res.ok)
    console.error(
      `Telegram post failed: ${res.status} ${await res.text()}`,
    );
}

/**
 * Sends a notification to every configured channel.
 *
 * Channels fire in parallel so a slow response from one provider does not
 * delay the others.  Errors are logged but never thrown so a single channel
 * failure does not suppress delivery to the rest.
 */
async function notify(kind: EventKind, p: Proposal): Promise<void> {
  const tasks: Promise<void>[] = [];

  if (DISCORD_WEBHOOK) {
    tasks.push(postDiscord(formatDiscordMessage(kind, p)));
  }
  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    tasks.push(postTelegram(formatTelegramMessage(kind, p)));
  }

  await Promise.allSettled(tasks);
}

// ── Digest aggregation & delivery ──────────────────────────────────────────

const digestEvents: DigestEvent[] = [];

function recordDigestEvent(event: DigestEvent): void {
  digestEvents.push(event);
}

async function fetchVotes(): Promise<Vote[]> {
  const res = await fetch(`${API_URL}/votes`);
  if (!res.ok) throw new Error(`API returned ${res.status}`);
  const body = (await res.json()) as Vote[] | { data?: Vote[]; votes?: Vote[] };
  if (Array.isArray(body)) return body;
  return body.data ?? body.votes ?? [];
}

/**
 * Builds a plain-text weekly digest summarising new proposals, votes and
 * finalisations.  Returns null when there is nothing to report.
 */
export function buildDigest(
  events: DigestEvent[],
  token: string,
  since: Date,
): string | null {
  const recent = events.filter((e) => new Date(e.at).getTime() >= since.getTime());
  if (recent.length === 0) return null;

  const created = recent.filter((e) => e.kind === "ProposalCreated");
  const votes = recent.filter((e) => e.kind === "VoteCast");
  const finalised = recent.filter(
    (e) => e.kind === "ProposalFinalised" || e.kind === "ProposalExecuted",
  );

  const lines: string[] = [
    "VoteChain weekly governance digest",
    `Period: ${since.toISOString().slice(0, 10)} → ${new Date().toISOString().slice(0, 10)}`,
    "",
    `New proposals (${created.length}):`,
    ...(created.length
      ? created.map((e) => `  - #${e.proposalId} ${e.title ?? "(untitled)"}`)
      : ["  (none)"]),
    "",
    `Votes (${votes.length}):`,
    ...(votes.length
      ? votes.map((e) => `  - #${e.proposalId} ${e.detail ?? ""}`.trimEnd())
      : ["  (none)"]),
    "",
    `Finalisations (${finalised.length}):`,
    ...(finalised.length
      ? finalised.map(
          (e) => `  - #${e.proposalId} ${e.title ?? "(untitled)"} — ${e.detail ?? e.kind}`,
        )
      : ["  (none)"]),
    "",
    `Unsubscribe: ${unsubscribeUrl(token)}`,
  ];
  return lines.join("\n");
}

/** Sends a single digest email.  Overridable for tests. */
export async function sendDigestEmail(
  to: string,
  subject: string,
  body: string,
): Promise<void> {
  console.log(`[digest] would send "${subject}" to ${to} from ${DIGEST_FROM_EMAIL}`);
  void body;
}

/**
 * Runs the weekly digest job: aggregates the events collected since the last
 * run and emails each active subscriber their personalised digest.
 */
export async function runDigest(now: Date = new Date()): Promise<number> {
  const since = new Date(now.getTime() - DIGEST_INTERVAL_MS);
  const recipients = await activeSubscribers();
  let sent = 0;
  for (const sub of recipients) {
    // Re-check immediately before sending so an unsubscribe is honoured.
    const stillActive = (await activeSubscribers()).some(
      (s) => s.email === sub.email,
    );
    if (!stillActive) continue;
    const body = buildDigest(digestEvents, sub.token, since);
    if (!body) continue;
    await sendDigestEmail(sub.email, "VoteChain weekly governance digest", body);
    sent++;
  }
  return sent;
}

// ── Proposal polling ───────────────────────────────────────────────────────

async function fetchProposals(): Promise<Proposal[]> {
  const res = await fetch(`${API_URL}/proposals`);
  if (!res.ok) throw new Error(`API returned ${res.status}`);
  const body = (await res.json()) as
    | Proposal[]
    | { data?: Proposal[]; proposals?: Proposal[] };
  if (Array.isArray(body)) return body;
  return body.data ?? body.proposals ?? [];
}

/** Exported for AWS Lambda single-invocation mode. */
export async function tick(): Promise<void> {
  const proposals = await fetchProposals();
  for (const p of proposals) {
    const key = String(p.id);
    const state = stateOf(p);
    const prev = seen.get(key);
    seen.set(key, state);
    // First poll seeds the cache so existing proposals are not re-announced.
    if (!initialised || prev === state) continue;
    if (prev === undefined) {
      await notify("ProposalCreated", p);
      recordDigestEvent({
        kind: "ProposalCreated",
        proposalId: key,
        title: p.title,
        at: new Date().toISOString(),
      });
    } else if (state === "executed") {
      await notify("ProposalExecuted", p);
      recordDigestEvent({
        kind: "ProposalExecuted",
        proposalId: key,
        title: p.title,
        detail: state,
        at: new Date().toISOString(),
      });
    } else if (FINAL_STATES.has(state)) {
      await notify("ProposalFinalised", p);
      recordDigestEvent({
        kind: "ProposalFinalised",
        proposalId: key,
        title: p.title,
        detail: state,
        at: new Date().toISOString(),
      });
    }
  }
  initialised = true;
}

/** Polls votes and records them for the next digest. */
export async function tickVotes(): Promise<void> {
  try {
    const votes = await fetchVotes();
    for (const v of votes) {
      recordDigestEvent({
        kind: "VoteCast",
        proposalId: String(v.proposalId),
        detail: `${v.voter ?? "unknown"} voted ${String(v.support ?? "")}`.trim(),
        at: new Date(
          typeof v.timestamp === "number" ? v.timestamp : v.timestamp ?? Date.now(),
        ).toISOString(),
      });
    }
  } catch (err) {
    console.error("Vote poll failed:", err);
  }
}

// ── Entry point ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!hasChannel()) {
    console.error(
      "No notification channel configured. Set DISCORD_WEBHOOK_URL and/or TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID.",
    );
    process.exit(1);
  }

  const channels: string[] = [];
  if (DISCORD_WEBHOOK) channels.push("Discord");
  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) channels.push("Telegram");

  console.log(
    `Governance alerts bot polling ${API_URL}/proposals every ${POLL_INTERVAL_MS}ms → ${channels.join(", ")}`,
  );

  let lastDigest = Date.now();
  for (;;) {
    try {
      await tick();
      await tickVotes();
    } catch (err) {
      console.error("Poll failed:", err);
    }
    if (Date.now() - lastDigest >= DIGEST_INTERVAL_MS) {
      try {
        await runDigest();
      } catch (err) {
        console.error("Digest failed:", err);
      }
      lastDigest = Date.now();
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

if (require.main === module) void main();
