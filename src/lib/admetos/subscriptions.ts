// Registering Poggle's webhook subscriptions with the Admetos event bus.
//
// The bus delivers only to subscriptions created through its API
// (`POST /v1/subscriptions`, machine token with `events:subscribe`), per org;
// the manifest's `events.subscribes` declares them. So for each org Poggle
// knows (an identity link records it at sign-in), Poggle creates one
// subscription per consumed type and keeps the signing secret the bus returns
// once, sealed.
//
// `ensureSubscriptions` is idempotent: it keeps a subscription whose secret it
// holds at the current endpoint, removes one it cannot verify (secret lost,
// endpoint moved, or a duplicate), creates what is missing, and forgets rows
// the bus no longer lists. The hourly Inngest function
// (src/lib/inngest/functions/ensure_admetos_subscriptions.ts) runs it for
// every org that lacks a full set.

import { BusTokenCache, machineToken, type PublishDeps } from "./bus";
import { CONSUMED_EVENT_TYPES, sealSecret, secretAad, type AdmetosConsumerConfig } from "./inbound";

export const ADMETOS_WEBHOOK_PATH = "/api/webhooks/admetos";
const TIMEOUT_MS = 10_000;

/** Where the bus delivers: this app's own route. */
export function webhookEndpoint(env: Record<string, string | undefined> = process.env): string {
  const app = (env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
  return `${app}${ADMETOS_WEBHOOK_PATH}`;
}

export type HeldSubscription = { subscriptionId: string; filter: string; endpoint: string };

export interface SubscriptionStore {
  held(orgId: string): Promise<HeldSubscription[]>;
  store(row: HeldSubscription & { orgId: string; sealedSecret: string }): Promise<void>;
  forget(orgId: string, subscriptionId: string): Promise<void>;
}

export type EnsureResult =
  | { ok: false; reason: string }
  | { ok: true; kept: string[]; created: string[]; removed: string[] };

export type EnsureDeps = PublishDeps & { store: SubscriptionStore; endpoint: string };

type Remote = { id: string; filter: string; endpoint: string; status?: string };

export const subscriptionTokens = new BusTokenCache();

async function timed(doFetch: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await doFetch(url, { ...init, redirect: "error", signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function ensureSubscriptions(cfg: AdmetosConsumerConfig, deps: EnsureDeps, orgId: string): Promise<EnsureResult> {
  const tok = await machineToken(cfg, orgId, deps, "events:subscribe");
  if (!tok.ok) return { ok: false, reason: tok.outcome.kind === "published" ? "no token" : tok.outcome.reason };
  const call = (method: "GET" | "POST" | "DELETE", path: string, body?: unknown) =>
    timed(deps.fetch, `${cfg.eventsUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${tok.token}`,
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

  let listed: Response;
  try {
    listed = await call("GET", "/v1/subscriptions");
  } catch (err) {
    return { ok: false, reason: `list: ${err instanceof Error ? err.name : "error"}` };
  }
  if (!listed.ok) return { ok: false, reason: `list: HTTP ${listed.status}` };
  const remote = (((await listed.json().catch(() => ({}))) as { subscriptions?: Remote[] }).subscriptions ?? []).filter((s) =>
    (CONSUMED_EVENT_TYPES as readonly string[]).includes(s.filter),
  );
  const held = await deps.store.held(orgId);
  const kept: string[] = [];
  const created: string[] = [];
  const removed: string[] = [];

  for (const filter of CONSUMED_EVENT_TYPES) {
    let have = false;
    for (const sub of remote.filter((s) => s.filter === filter)) {
      const mine = held.some((h) => h.subscriptionId === sub.id);
      if (!have && mine && sub.endpoint === deps.endpoint && sub.status !== "disabled") {
        have = true;
        kept.push(sub.id);
        continue;
      }
      // A subscription whose secret Poggle does not hold delivers events it can only refuse.
      const del = await call("DELETE", `/v1/subscriptions/${encodeURIComponent(sub.id)}`).catch(() => null);
      if (!del || (!del.ok && del.status !== 404)) return { ok: false, reason: `delete ${filter}: ${del ? `HTTP ${del.status}` : "unreachable"}` };
      removed.push(sub.id);
      await deps.store.forget(orgId, sub.id);
    }
    if (have) continue;
    let res: Response;
    try {
      res = await call("POST", "/v1/subscriptions", { filter, endpoint: deps.endpoint });
    } catch (err) {
      return { ok: false, reason: `create ${filter}: ${err instanceof Error ? err.name : "error"}` };
    }
    if (!res.ok) return { ok: false, reason: `create ${filter}: HTTP ${res.status}` };
    const made = (await res.json().catch(() => ({}))) as { id?: unknown; secret?: unknown };
    if (typeof made.id !== "string" || typeof made.secret !== "string" || !made.id || !made.secret) {
      return { ok: false, reason: `create ${filter}: no id or secret` };
    }
    const id = made.id.slice(0, 128);
    await deps.store.store({
      orgId,
      subscriptionId: id,
      filter,
      endpoint: deps.endpoint,
      sealedSecret: await sealSecret(cfg.secretKey, made.secret, secretAad(orgId, id)),
    });
    created.push(id);
  }

  const live = new Set([...kept, ...created]);
  for (const h of held) {
    if (!live.has(h.subscriptionId) && !removed.includes(h.subscriptionId)) {
      await deps.store.forget(orgId, h.subscriptionId);
      removed.push(h.subscriptionId);
    }
  }
  return { ok: true, kept, created, removed };
}
