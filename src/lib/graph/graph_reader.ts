import { OBJECT_URN_PATTERN } from "@/lib/admetos/objects";
import {
  BusTokenCache,
  machineToken,
  type AdmetosBusConfig,
} from "@/lib/admetos/bus";

/**
 * Reading the Admetos Graph (platform ADR 0067): `GET /v1/graph/nodes/:urn`
 * on the events app, under scope `events:read`. A node is one thing however
 * many products record it: its live records (each with its card and the time
 * of the event that last set it), its recent events and its open claims.
 *
 * A port, so the ledger and the verifier run offline against `fakeGraph` in
 * tests and say "unavailable" when no bus is configured. The HTTP adapter
 * mints the same machine token the publisher does, with `events:read`.
 */

export type GraphRecord = {
  urn: string;
  app: string;
  kind: string;
  /** The record's card: `is`, `title` and the fields its kind carries (state, due, ...). */
  card: Record<string, unknown>;
  /** When the event that last set this card happened (ISO). */
  time: string;
};

export type GraphEvent = { id: string; type: string; subject?: string | null; time: string };

export type GraphNode = {
  id: string;
  urns: string[];
  records: GraphRecord[];
  recent: GraphEvent[];
};

export type GraphAnswer =
  | { kind: "found"; node: GraphNode }
  /** The org's Graph knows nothing about this URN. */
  | { kind: "absent" }
  /** The Graph could not be asked: no bus, no org, a refusal or an outage. */
  | { kind: "unavailable"; reason: string };

export interface GraphReader {
  node(urn: string): Promise<GraphAnswer>;
  /** Bound by the server to the same organization as the graph read. */
  confirmOperate?(proof: { urn: string; state: string; event: string }): Promise<boolean>;
}

/** A reader that can never answer: the bus is off, or the workspace has no org. */
export function unavailableGraph(reason: string): GraphReader {
  return { node: async () => ({ kind: "unavailable", reason }) };
}

/** A fixed Graph for tests: URN to node; anything else is absent. */
export function fakeGraph(nodes: Record<string, GraphNode>): GraphReader {
  return {
    node: async (urn) => {
      const n = nodes[urn] ?? Object.values(nodes).find((x) => x.urns.includes(urn));
      return n ? { kind: "found", node: n } : { kind: "absent" };
    },
  };
}

const TIMEOUT_MS = 8_000;
export const graphTokens = new BusTokenCache();

function asString(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** Read the platform's answer defensively: anything malformed is dropped, never trusted. */
export function parseGraphNode(raw: unknown): GraphNode | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = asString(o.id);
  if (!id) return null;
  const urns = Array.isArray(o.urns) ? o.urns.filter((u): u is string => typeof u === "string") : [id];
  const records: GraphRecord[] = [];
  for (const r of Array.isArray(o.records) ? o.records : []) {
    if (!r || typeof r !== "object") continue;
    const rec = r as Record<string, unknown>;
    const urn = asString(rec.urn);
    const time = asString(rec.time);
    if (!urn || !time || !rec.card || typeof rec.card !== "object" || Array.isArray(rec.card)) continue;
    records.push({
      urn,
      app: asString(rec.app) ?? "",
      kind: asString(rec.kind) ?? "",
      card: rec.card as Record<string, unknown>,
      time,
    });
  }
  const recent: GraphEvent[] = [];
  for (const e of Array.isArray(o.recent) ? o.recent : []) {
    if (!e || typeof e !== "object") continue;
    const ev = e as Record<string, unknown>;
    const evId = asString(ev.id);
    const type = asString(ev.type);
    const time = asString(ev.time);
    if (!evId || !type || !time) continue;
    recent.push({ id: evId, type, subject: asString(ev.subject), time });
  }
  return { id, urns, records, recent };
}

export type HttpGraphDeps = {
  fetch: typeof fetch;
  now: () => number;
  cache?: BusTokenCache;
  /** The deadline for the request and its body, in ms (8 s by default). */
  timeoutMs?: number;
};

/** A promise that rejects once the signal aborts, so a body that never ends cannot outlast the deadline. */
function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** The Graph of one org over HTTP, with a machine token scoped `events:read`. */
export function httpGraphReader(cfg: AdmetosBusConfig, orgId: string, deps: HttpGraphDeps): GraphReader {
  return {
    async node(urn) {
      if (!OBJECT_URN_PATTERN.test(urn)) return { kind: "absent" };
      const tok = await machineToken(
        cfg,
        orgId,
        { fetch: deps.fetch, now: deps.now, cache: deps.cache ?? graphTokens },
        "events:read",
      );
      if (!tok.ok) return { kind: "unavailable", reason: `no Graph token: ${"reason" in tok.outcome ? tok.outcome.reason : "refused"}` };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? TIMEOUT_MS);
      // The deadline covers the body too: a stalled body is unavailable, not a hang.
      try {
        const res = await deps.fetch(`${cfg.eventsUrl}/v1/graph/nodes/${encodeURIComponent(urn)}`, {
          headers: { authorization: `Bearer ${tok.token}`, accept: "application/json" },
          signal: controller.signal,
        });
        if (res.status === 404) return { kind: "absent" };
        if (!res.ok) return { kind: "unavailable", reason: `Graph answered HTTP ${res.status}` };
        let body: unknown;
        try {
          body = await untilAborted(res.json(), controller.signal);
        } catch {
          if (controller.signal.aborted) return { kind: "unavailable", reason: "Graph timed out" };
          return { kind: "unavailable", reason: "Graph answer unreadable" };
        }
        const node = parseGraphNode(body);
        return node ? { kind: "found", node } : { kind: "unavailable", reason: "Graph answer unreadable" };
      } catch (err) {
        return { kind: "unavailable", reason: `Graph unreachable: ${err instanceof Error ? err.message : String(err)}` };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
