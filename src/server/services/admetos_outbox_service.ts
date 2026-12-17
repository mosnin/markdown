import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { continuingTrace } from "@/lib/admetos/trace";
import {
  BusTokenCache,
  POGGLE_EVENTS,
  buildEnvelope,
  publishToBus,
  type AdmetosBusConfig,
  type PoggleEvent,
  type PublishOutcome,
} from "@/lib/admetos/bus";
import { poggleUrn, type PoggleKind } from "@/lib/admetos/objects";
import {
  admetosOrgForWorkspace,
  admetosSnapshot,
} from "@/server/services/admetos_bus_service";

/**
 * The Admetos outbox: the source of truth for what Poggle still owes the bus.
 *
 * A row is written by a trigger in the same transaction as the change it
 * records (supabase/migrations/20261211000001_admetos_outbox.sql), so a crash
 * after the commit can delay an event but never lose it. Two senders read it:
 *
 *   - the fast path: right after the request, `scheduleAdmetosEvent` hands the
 *     change to Inngest and `publishFromOutbox` sends that one row;
 *   - the drain: every minute `drainAdmetosOutbox` sends every row that is
 *     due, which is how a row the fast path never reached goes out.
 *
 * Every send starts with a claim: a conditional update that only succeeds on
 * the attempt count the claimer read, so two workers never send one row at
 * the same time. A claim pushes the row's next attempt out by a lease; a
 * sender that dies mid-send leaves the row to be claimed again when the lease
 * ends. A transient failure backs off exponentially; after the last attempt
 * the row stays as a dead letter (next_attempt_at null) and an error names
 * it. An answer that is no (the bus refused, the record is gone, the bus is
 * off) settles the row without publishing.
 *
 * Resending is safe: the CloudEvents id is derived from the row's event,
 * record and time, which never change, and the bus is idempotent on it.
 */

export const OUTBOX_TABLE = "admetos_outbox";
/** Sends claimed before a row is left as a dead letter. */
export const OUTBOX_MAX_ATTEMPTS = 8;
/** How long a claim holds a row. Longer than a send's two 10s deadlines. */
export const OUTBOX_LEASE_MS = 2 * 60_000;
/** Backoff after the first failed attempt; doubles each time. */
export const OUTBOX_BACKOFF_BASE_MS = 30_000;
export const OUTBOX_BACKOFF_MAX_MS = 6 * 60 * 60_000;
/** Sent rows are kept this long. Unsent rows are kept. */
export const OUTBOX_RETENTION_MS = 7 * 24 * 60 * 60_000;
/** Rows one drain run looks at. */
export const OUTBOX_BATCH = 50;

export type OutboxData = {
  workspaceId: string;
  event: PoggleEvent;
  recordId: string;
  /** When the change happened, epoch ms. Fixes the CloudEvents id. */
  at: number;
};

export type OutboxRow = {
  id: string;
  org_id: string;
  type: PoggleEvent;
  subject: string;
  data: OutboxData;
  traceparent: string | null;
  idempotency_key: string;
  attempts: number;
  next_attempt_at: string | null;
  sent_at: string | null;
  last_error: string | null;
  created_at: string;
};

const COLUMNS =
  "id, org_id, type, subject, data, traceparent, idempotency_key, attempts, next_attempt_at, sent_at, last_error, created_at";

/** One token cache per isolate, shared by the fast path and the drain. */
export const busTokens = new BusTokenCache();

export type OutboxDeps = {
  cfg: AdmetosBusConfig;
  /** The fetch for Admetos calls; each send continues the row's trace through it. */
  fetch: typeof fetch;
  now: () => number;
  cache: BusTokenCache;
};

/** `<event>:<record id>:<epoch ms>`, the same key the trigger writes. */
export function outboxKey(event: PoggleEvent, recordId: string, at: number): string {
  return `${event}:${recordId}:${Math.floor(at)}`;
}

/** Wait before the attempt after `attempts` failed ones. */
export function outboxBackoffMs(attempts: number): number {
  const n = Math.max(1, Math.floor(attempts));
  return Math.min(OUTBOX_BACKOFF_MAX_MS, OUTBOX_BACKOFF_BASE_MS * 2 ** (n - 1));
}

const KIND: Record<PoggleEvent, PoggleKind> = {
  "session.started": "session",
  "session.ended": "session",
  "log_entry.created": "log_entry",
  "note.created": "note",
  "verification.passed": "verification",
  "verification.failed": "verification",
  "revision.recorded": "revision",
  "drift.detected": "context_record",
};

/**
 * A short reason in our own words. The bus and token endpoint answers can
 * carry a response body or an upstream message; none of that is stored.
 */
export function outboxErrorText(outcome: PublishOutcome | { kind: "skipped"; reason: string }): string {
  if (outcome.kind === "published") return "";
  if (outcome.kind === "skipped") return `not published: ${outcome.reason}`.slice(0, 200);
  const r = outcome.reason;
  const status = /\bHTTP (\d{3})\b/.exec(r)?.[1];
  if (r.startsWith("token endpoint unreachable")) return "token endpoint unreachable";
  if (r.startsWith("token endpoint")) return `token endpoint answered HTTP ${status ?? "error"}`;
  if (r.startsWith("bus unreachable")) return "bus unreachable";
  if (r.startsWith("installation refused")) return "not published: installation refused";
  if (r.startsWith("bus HTTP")) {
    return outcome.kind === "dropped"
      ? `not published: bus refused with HTTP ${status ?? "error"}`
      : `bus answered HTTP ${status ?? "error"}`;
  }
  return outcome.kind === "dropped" ? "not published: refused" : "send failed";
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function isOutboxData(value: unknown): value is OutboxData {
  const d = value as Partial<OutboxData> | null;
  return (
    !!d &&
    typeof d.workspaceId === "string" &&
    typeof d.recordId === "string" &&
    typeof d.event === "string" &&
    d.event in POGGLE_EVENTS &&
    typeof d.at === "number" &&
    Number.isFinite(d.at)
  );
}

/** The unsent row for one change of one record in one workspace, or null. */
export async function pendingOutboxRow(
  admin: SupabaseClient,
  req: { workspaceId: string; event: PoggleEvent; recordId: string },
): Promise<OutboxRow | null> {
  const { data, error } = await admin
    .from(OUTBOX_TABLE)
    .select(COLUMNS)
    .eq("type", req.event)
    .eq("subject", poggleUrn(KIND[req.event], req.recordId))
    .is("sent_at", null)
    .order("created_at", { ascending: false })
    .limit(5);
  if (error) throw new Error(`admetos outbox: read failed (${error.code ?? "error"})`);
  const rows = (data ?? []) as OutboxRow[];
  return rows.find((r) => r.data?.workspaceId === req.workspaceId && r.data?.recordId === req.recordId) ?? null;
}

/** Keep the request's trace on a row that has none, so its send continues it. */
export async function attachTraceparent(
  admin: SupabaseClient,
  rowId: string,
  traceparent: string,
): Promise<void> {
  if (!/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(traceparent)) return;
  await admin
    .from(OUTBOX_TABLE)
    .update({ traceparent })
    .eq("id", rowId)
    .is("traceparent", null)
    .is("sent_at", null);
}

/**
 * Claim a row for one send. Succeeds only when the row is still unsent and
 * still on the attempt count `row` was read with, so exactly one of any
 * number of concurrent claimers wins. `fresh` is the fast path: a row nobody
 * has tried yet, whether or not it is due. Otherwise the row must be due.
 */
export async function claimOutboxRow(
  admin: SupabaseClient,
  row: OutboxRow,
  now: number,
  opts: { fresh?: boolean } = {},
): Promise<OutboxRow | null> {
  if (opts.fresh && row.attempts !== 0) return null;
  let q = admin
    .from(OUTBOX_TABLE)
    .update({ attempts: row.attempts + 1, next_attempt_at: iso(now + OUTBOX_LEASE_MS) })
    .eq("id", row.id)
    .eq("attempts", row.attempts)
    .lt("attempts", OUTBOX_MAX_ATTEMPTS)
    .is("sent_at", null)
    .not("next_attempt_at", "is", null);
  if (!opts.fresh) q = q.lte("next_attempt_at", iso(now));
  const { data, error } = await q.select(COLUMNS);
  if (error) throw new Error(`admetos outbox: claim failed (${error.code ?? "error"})`);
  const rows = (data ?? []) as OutboxRow[];
  return rows.length === 1 ? rows[0]! : null;
}

async function settle(
  admin: SupabaseClient,
  row: OutboxRow,
  now: number,
  lastError: string | null,
): Promise<void> {
  await admin
    .from(OUTBOX_TABLE)
    .update({ sent_at: iso(now), next_attempt_at: null, last_error: lastError })
    .eq("id", row.id)
    .is("sent_at", null);
}

/** After a failed send by the holder of claim `row`: back off, or dead-letter. */
async function release(
  admin: SupabaseClient,
  row: OutboxRow,
  now: number,
  lastError: string,
): Promise<"retry" | "dead"> {
  const dead = row.attempts >= OUTBOX_MAX_ATTEMPTS;
  await admin
    .from(OUTBOX_TABLE)
    .update({
      next_attempt_at: dead ? null : iso(now + outboxBackoffMs(row.attempts)),
      last_error: lastError,
    })
    .eq("id", row.id)
    .eq("attempts", row.attempts)
    .is("sent_at", null);
  if (dead) {
    logger.error(
      { outboxId: row.id, type: row.type, subject: row.subject, attempts: row.attempts, reason: lastError },
      "admetos outbox: dead letter, no more attempts",
    );
  }
  return dead ? "dead" : "retry";
}

export type DeliveryResult = "published" | "settled" | "retry" | "dead";

/**
 * Send one claimed row. Reads the record as it is now (the card never carries
 * a stale title) and the workspace's org as it is now (a record never goes out
 * under an org its owner has left), but takes the change's time from the row,
 * so the CloudEvents id is the same on every resend.
 */
export async function deliverOutboxRow(
  admin: SupabaseClient,
  row: OutboxRow,
  deps: OutboxDeps,
): Promise<DeliveryResult> {
  if (!isOutboxData(row.data)) {
    await settle(admin, row, deps.now(), "not published: unreadable row");
    return "settled";
  }
  const req = { workspaceId: row.data.workspaceId, event: row.data.event, recordId: row.data.recordId };
  let outcome: PublishOutcome | { kind: "skipped"; reason: string };
  try {
    const orgId = await admetosOrgForWorkspace(admin, req.workspaceId);
    const change = orgId ? await admetosSnapshot(admin, req) : null;
    if (!orgId) {
      outcome = { kind: "skipped", reason: "workspace has no Admetos org" };
    } else if (req.event === "revision.recorded" && orgId !== row.org_id) {
      outcome = { kind: "skipped", reason: "Workspace changed organization" };
    } else if (!change) {
      outcome = { kind: "skipped", reason: "record gone or not publishable" };
    } else {
      const envelope = await buildEnvelope({ ...change, at: row.data.at }, orgId);
      outcome = await publishToBus(envelope, deps.cfg, {
        fetch: continuingTrace(row.traceparent, deps.fetch),
        now: deps.now,
        cache: deps.cache,
      });
    }
  } catch {
    outcome = { kind: "retry", reason: "send failed" };
  }

  const now = deps.now();
  if (outcome.kind === "published") {
    await settle(admin, row, now, null);
    return "published";
  }
  if (outcome.kind === "skipped" || outcome.kind === "dropped") {
    if (outcome.kind === "dropped") {
      logger.warn({ outboxId: row.id, type: row.type, reason: outboxErrorText(outcome) }, "admetos bus: dropped");
    }
    await settle(admin, row, now, outboxErrorText(outcome));
    return "settled";
  }
  return release(admin, row, now, outboxErrorText(outcome));
}

/**
 * The fast path: send the row for one change if nobody has tried it yet.
 * Anything else (already claimed, already sent, no row) is left alone; the
 * drain owns every retry.
 */
export async function publishFromOutbox(
  admin: SupabaseClient,
  req: { workspaceId: string; event: PoggleEvent; recordId: string },
  deps: OutboxDeps,
): Promise<DeliveryResult | "skipped"> {
  const row = await pendingOutboxRow(admin, req);
  if (!row) return "skipped";
  const claimed = await claimOutboxRow(admin, row, deps.now(), { fresh: true });
  if (!claimed) return "skipped";
  return deliverOutboxRow(admin, claimed, deps);
}

export type DrainResult = {
  claimed: number;
  published: number;
  settled: number;
  retrying: number;
  dead: number;
};

/**
 * Send every due row, one claim each. With the bus off (`deps` null) due rows
 * are settled unsent, as the change itself would have been before the outbox:
 * nothing queued while the bus is off goes out later.
 */
export async function drainAdmetosOutbox(
  admin: SupabaseClient,
  deps: OutboxDeps | null,
  now: () => number = Date.now,
): Promise<DrainResult> {
  const result: DrainResult = { claimed: 0, published: 0, settled: 0, retrying: 0, dead: 0 };
  const { data, error } = await admin
    .from(OUTBOX_TABLE)
    .select(COLUMNS)
    .is("sent_at", null)
    .lte("next_attempt_at", iso(now()))
    .order("next_attempt_at", { ascending: true })
    .limit(OUTBOX_BATCH);
  if (error) throw new Error(`admetos outbox: read failed (${error.code ?? "error"})`);

  for (const row of (data ?? []) as OutboxRow[]) {
    if (!deps) {
      await settle(admin, row, now(), "not published: bus not configured");
      result.settled++;
      continue;
    }
    if (row.attempts >= OUTBOX_MAX_ATTEMPTS) {
      // The last sender's claim ran out without an answer.
      const outcome = await release(admin, row, now(), row.last_error ?? "no answer after the last attempt");
      if (outcome === "dead") result.dead++;
      continue;
    }
    const claimed = await claimOutboxRow(admin, row, deps.now());
    if (!claimed) continue; // someone else has it
    result.claimed++;
    const delivered = await deliverOutboxRow(admin, claimed, deps);
    if (delivered === "published") result.published++;
    else if (delivered === "settled") result.settled++;
    else if (delivered === "retry") result.retrying++;
    else result.dead++;
  }
  return result;
}

/** Delete rows sent more than seven days ago. Unsent rows stay. */
export async function pruneAdmetosOutbox(admin: SupabaseClient, now: number = Date.now()): Promise<number> {
  const { data, error } = await admin
    .from(OUTBOX_TABLE)
    .delete()
    .not("sent_at", "is", null)
    .lt("sent_at", iso(now - OUTBOX_RETENTION_MS))
    .select("id");
  if (error) throw new Error(`admetos outbox: prune failed (${error.code ?? "error"})`);
  return (data ?? []).length;
}
