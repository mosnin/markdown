// Publishing to the Admetos event bus. Pure: every network call goes through
// an injected fetch, so the whole path runs offline in a test.
// src/server/services/admetos_bus_service.ts drives it through Inngest.
//
// Inert unless ADMETOS_EVENTS_URL, ADMETOS_ISSUER, ADMETOS_CLIENT_ID and
// ADMETOS_CLIENT_SECRET are all set, and then only for workspaces whose owner
// signed in with Admetos (their org is the event's `orgid`). The same pattern
// as Operate (operate.to), the reference implementation.
//
// The token is a machine token (client credentials, one per org
// installation), so the bus only accepts `actortype: system` with
// `actorid` = our app id.

import { POGGLE_APP_ID, type Link, type ObjectCard } from "./objects";

/** `EVENTS_AUDIENCE` in @admetos/contracts. */
export const EVENTS_AUDIENCE = "urn:admetos:events";

/**
 * The deliberate, small set Poggle publishes. Anything not here never leaves
 * the deployment. Must equal `events.publishes` in the manifest (a test checks).
 */
export const POGGLE_EVENTS = {
  "revision.recorded": "A workspace recorded a revision.",
  "session.started": "An agent started a working session.",
  "session.ended": "An agent's working session ended.",
  "log_entry.created": "An agent logged a decision, blocker, checkpoint or limit.",
  "note.created": "A note was created.",
  "verification.passed": "A subject passed an eval suite's gate.",
  "verification.failed": "A subject failed an eval suite's gate.",
  "drift.detected": "An agent decided on context the Graph did not back: stale, contradicted or missing.",
} as const;
export type PoggleEvent = keyof typeof POGGLE_EVENTS;

export function eventType(e: PoggleEvent): string {
  return `com.admetos.${POGGLE_APP_ID}.${e}`;
}

export type AdmetosBusConfig = {
  eventsUrl: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
};

type Env = Record<string, string | undefined>;

function trimSlash(s: string): string {
  return s.replace(/\/+$/, "");
}

function acceptableUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:") return true;
    // Local development against a bus on this machine.
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

/** Null (inert) unless every variable is set and the URLs are usable. */
export function admetosBusConfig(env: Env = process.env): AdmetosBusConfig | null {
  const eventsUrl = env.ADMETOS_EVENTS_URL?.trim();
  const issuer = env.ADMETOS_ISSUER?.trim();
  const clientId = env.ADMETOS_CLIENT_ID?.trim();
  const clientSecret = env.ADMETOS_CLIENT_SECRET;
  if (!eventsUrl || !issuer || !clientId || !clientSecret) return null;
  if (!acceptableUrl(eventsUrl) || !acceptableUrl(issuer)) return null;
  return { eventsUrl: trimSlash(eventsUrl), issuer: trimSlash(issuer), clientId, clientSecret };
}

// ── Envelope ─────────────────────────────────────────────────────────────

/** CloudEvents 1.0 + the Admetos extensions, field for field. */
export type AdmetosEnvelope = {
  specversion: "1.0";
  id: string;
  source: string;
  type: string;
  time: string;
  subject?: string;
  datacontenttype: "application/json";
  data?: Record<string, unknown>;
  orgid: string;
  actortype: "user" | "agent" | "system";
  actorid: string;
};

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * A ULID-layout id that is DETERMINISTIC in the record and the change: the
 * time part is when the change happened and the rest is drawn from a hash of
 * `<event>:<record id>`. The bus is idempotent on id, so a retry, or the same
 * change being recorded twice, can never publish twice.
 */
export async function busEventId(at: number, event: PoggleEvent, recordId: string): Promise<string> {
  let ts = "";
  let t = Math.max(0, Math.floor(at));
  for (let i = 0; i < 10; i++) {
    ts = B32[t % 32] + ts;
    t = Math.floor(t / 32);
  }
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`poggle-event:${event}:${recordId}`)),
  );
  let r = "";
  for (let i = 0; i < 16; i++) r += B32[digest[i]! % 32];
  return ts + r;
}

/** One change to one record, as the snapshot reads it. */
export type PoggleChange = {
  event: PoggleEvent;
  recordId: string;
  /** When the change happened (ms). Drives the id's time part and `time`. */
  at: number;
  subject: string;
  object: ObjectCard;
  links: Link[];
  /** Poggle ids only; never names, bodies or summaries beyond the card. */
  ids: Record<string, string>;
};

export async function buildEnvelope(change: PoggleChange, orgId: string): Promise<AdmetosEnvelope> {
  return {
    specversion: "1.0",
    id: await busEventId(change.at, change.event, change.recordId),
    source: `adm://${POGGLE_APP_ID}`,
    type: eventType(change.event),
    time: new Date(change.at).toISOString(),
    subject: change.subject,
    datacontenttype: "application/json",
    data: {
      ...change.ids,
      object: change.object,
      ...(change.links.length ? { links: change.links.slice(0, 20) } : {}),
    },
    orgid: orgId,
    actortype: "system",
    actorid: POGGLE_APP_ID,
  };
}

// ── Machine token + publish ──────────────────────────────────────────────

export type PublishOutcome =
  | { kind: "published" }
  /** Permanent: log it and stop. Never retried. */
  | { kind: "dropped"; reason: string }
  /** Transient: worth another attempt later. */
  | { kind: "retry"; reason: string };

type CachedToken = { token: string; expiresAt: number };

/** Refresh this long before a token expires, so one never dies mid-request. */
export const TOKEN_REFRESH_MARGIN_MS = 30_000;
/** How long an installation refusal is remembered before asking again. */
export const REFUSAL_TTL_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;

/**
 * Per-org machine tokens, kept until 30s before expiry, plus recent
 * installation refusals so a burst of events from an uninstalled org costs
 * the token endpoint one request, not one per event. In-memory: it lives as
 * long as the isolate does, which is all a cache needs to promise.
 */
export class BusTokenCache {
  private tokens = new Map<string, CachedToken>();
  private refused = new Map<string, number>();

  get(key: string, now: number): string | null {
    const hit = this.tokens.get(key);
    if (!hit) return null;
    if (now >= hit.expiresAt - TOKEN_REFRESH_MARGIN_MS) {
      this.tokens.delete(key);
      return null;
    }
    return hit.token;
  }
  set(key: string, token: string, expiresAt: number): void {
    this.tokens.set(key, { token, expiresAt });
  }
  evict(key: string): void {
    this.tokens.delete(key);
  }
  refuse(key: string, now: number): void {
    this.refused.set(key, now + REFUSAL_TTL_MS);
  }
  isRefused(key: string, now: number): boolean {
    const until = this.refused.get(key);
    if (until === undefined) return false;
    if (now >= until) {
      this.refused.delete(key);
      return false;
    }
    return true;
  }
}

export type PublishDeps = {
  fetch: typeof fetch;
  now: () => number;
  cache: BusTokenCache;
};

async function timedFetch(
  doFetch: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await doFetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** RFC 6749 2.3.1: form-encode each part before Basic encoding. */
function basicAuth(clientId: string, clientSecret: string): string {
  const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
  return `Basic ${btoa(`${enc(clientId)}:${enc(clientSecret)}`)}`;
}

function transient(status: number): boolean {
  return status === 429 || status >= 500;
}

export type TokenResult =
  | { ok: true; token: string }
  | { ok: false; outcome: PublishOutcome };

/** Cache key for one org's bus token with one scope. */
export function busTokenKey(
  cfg: AdmetosBusConfig,
  orgId: string,
  scope: string,
): string {
  return `${cfg.issuer}|${cfg.clientId}|${orgId}|${scope}`;
}

/**
 * A machine token for the bus in one org, with one scope: `events:publish`
 * to publish, `events:subscribe` to manage webhook subscriptions,
 * `events:read` to read the Graph (src/lib/graph/graph_reader.ts).
 */
export async function machineToken(
  cfg: AdmetosBusConfig,
  orgId: string,
  deps: PublishDeps,
  scope: "events:publish" | "events:subscribe" | "events:read" = "events:publish",
): Promise<TokenResult> {
  const key = busTokenKey(cfg, orgId, scope);
  const now = deps.now();
  if (deps.cache.isRefused(key, now)) {
    return {
      ok: false,
      outcome: { kind: "dropped", reason: "installation refused (cached)" },
    };
  }
  const cached = deps.cache.get(key, now);
  if (cached) return { ok: true, token: cached };

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    org: orgId,
    resource: EVENTS_AUDIENCE,
    scope,
  });
  let res: Response;
  try {
    res = await timedFetch(deps.fetch, `${cfg.issuer}/oauth2/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
        authorization: basicAuth(cfg.clientId, cfg.clientSecret),
      },
      body: body.toString(),
    });
  } catch (err) {
    return {
      ok: false,
      outcome: {
        kind: "retry",
        reason: `token endpoint unreachable: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok && typeof json.access_token === "string" && json.access_token) {
    const ttl =
      typeof json.expires_in === "number" && json.expires_in > 0
        ? json.expires_in * 1000
        : 5 * 60_000;
    deps.cache.set(key, json.access_token, deps.now() + ttl);
    return { ok: true, token: json.access_token };
  }
  if (transient(res.status)) {
    return {
      ok: false,
      outcome: { kind: "retry", reason: `token endpoint HTTP ${res.status}` },
    };
  }
  // invalid_grant (no installation), invalid_client, invalid_scope,
  // invalid_target, unauthorized_client: an answer, not an outage. Remember
  // it briefly and drop the event; asking again now would get the same no.
  deps.cache.refuse(key, deps.now());
  const code = typeof json.error === "string" ? json.error : `http_${res.status}`;
  return {
    ok: false,
    outcome: { kind: "dropped", reason: `installation refused: ${code}` },
  };
}

/** One attempt. The caller owns retry scheduling. */
export async function publishToBus(
  envelope: AdmetosEnvelope,
  cfg: AdmetosBusConfig,
  deps: PublishDeps,
): Promise<PublishOutcome> {
  const tok = await machineToken(cfg, envelope.orgid, deps);
  if (!tok.ok) return tok.outcome;

  let res: Response;
  try {
    res = await timedFetch(deps.fetch, `${cfg.eventsUrl}/v1/events`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tok.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ events: [envelope] }),
    });
  } catch (err) {
    return {
      kind: "retry",
      reason: `bus unreachable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (res.ok) return { kind: "published" };
  if (res.status === 401) {
    // Expired or revoked under us: mint a fresh one next attempt.
    deps.cache.evict(busTokenKey(cfg, envelope.orgid, "events:publish"));
    return { kind: "retry", reason: "bus HTTP 401" };
  }
  if (transient(res.status)) {
    return { kind: "retry", reason: `bus HTTP ${res.status}` };
  }
  const detail = (await res.text().catch(() => "")).slice(0, 300);
  return { kind: "dropped", reason: `bus HTTP ${res.status} ${detail}`.trim() };
}

/** Backoff between attempts; one entry per retry. */
export const BUS_RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000];
