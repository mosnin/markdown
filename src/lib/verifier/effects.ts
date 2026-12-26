import { z } from "zod";
import { OBJECT_URN_PATTERN, type VerdictOutcome } from "../admetos/objects";
import type { GraphAnswer, GraphReader } from "../graph/types";
import { OPERATE_VERDICT, type VerifyVerdict } from "../evals/verdict";

/**
 * The state verifier: an agent says it changed the world, and Poggle looks.
 *
 * Five effects, the ones agents claim most:
 *   record_exists   a record was created         (the Graph has a live card for it)
 *   field_changed   a record's field was set     (the Graph's card carries that value)
 *   record_deleted  a record was removed         (the Graph saw it deleted)
 *   message_sent    a message was sent           (the Graph has a live message for it)
 *   url_serves      a URL serves                 (a fetch answers with the status, and the text if named)
 *
 * The answer is verified, refuted or unknown, with evidence. Verified only
 * with evidence; refuted only when what was looked at says otherwise and had
 * time to catch up; anything else is unknown, the honest default. The same
 * answer is given in the gate's vocabulary (pass, hold, fail and go, hold,
 * stop) and as a claim outcome (met, refuted, unevaluable).
 */

export const STATE_RESULTS = ["verified", "refuted", "unknown"] as const;
export type StateResult = (typeof STATE_RESULTS)[number];

export const GRAPH_EFFECTS = ["record_exists", "field_changed", "record_deleted", "message_sent"] as const;
export const EFFECTS = [...GRAPH_EFFECTS, "url_serves"] as const;
export type EffectKind = (typeof EFFECTS)[number];

/** How long the Graph is given to catch up with a change before a mismatch refutes it. */
export const GRAPH_GRACE_MS = 2 * 60_000;
export const FETCH_TIMEOUT_MS = 8_000;
export const MAX_READ_BYTES = 256_000;

const Urn = z.string().max(256).regex(OBJECT_URN_PATTERN, "urn must be an Admetos object URN (urn:admetos:<app>:<kind>:<id>)");
const At = z.string().datetime({ offset: true }).optional();
const Value = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);

export const ClaimedEffect = z.discriminatedUnion("effect", [
  z.object({ effect: z.literal("record_exists"), urn: Urn, at: At }),
  z.object({
    effect: z.literal("field_changed"),
    urn: Urn,
    field: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/, "field is a card field name"),
    value: Value,
    // Optional binding for an exact Operate occurrence transition.
    event_id: z.string().min(1).max(128).optional(),
    at: At,
  }),
  z.object({ effect: z.literal("record_deleted"), urn: Urn, at: At }),
  z.object({ effect: z.literal("message_sent"), urn: Urn, at: At }),
  z.object({
    effect: z.literal("url_serves"),
    url: z.string().url().max(2048),
    status: z.number().int().min(100).max(599).optional(),
    contains: z.string().min(1).max(500).optional(),
    at: At,
  }),
]);
export type ClaimedEffect = z.infer<typeof ClaimedEffect>;

export type Evidence = { source: "graph" | "fetch"; detail: string; observed?: Record<string, unknown> };

export type StateCheck = {
  result: StateResult;
  /** The same answer as the gate gives it. */
  verdict: VerifyVerdict;
  gate_verdict: "go" | "hold" | "stop";
  outcome: VerdictOutcome;
  evidence: Evidence[];
};

const AS_VERDICT: Record<StateResult, VerifyVerdict> = { verified: "pass", unknown: "hold", refuted: "fail" };
const AS_OUTCOME: Record<StateResult, VerdictOutcome> = { verified: "met", unknown: "unevaluable", refuted: "refuted" };

export function stateCheck(result: StateResult, evidence: Evidence[]): StateCheck {
  const verdict = AS_VERDICT[result];
  return { result, verdict, gate_verdict: OPERATE_VERDICT[verdict], outcome: AS_OUTCOME[result], evidence };
}

/** The subject a check is filed under: the record's URN, or the URL. */
export function effectSubject(e: ClaimedEffect): string {
  return e.effect === "url_serves" ? e.url : e.urn;
}

/** `readBody: false` answers from the status alone and never waits on the body (a status-only check of a streaming endpoint must not time out). */
export type UrlProbe = (url: string, opts?: { readBody?: boolean }) => Promise<
  | { ok: true; status: number; contentType: string | null; text: string; bytes: number; matched?: boolean }
  | { ok: false; reason: string }
>;

export type VerifierDeps = { graph: GraphReader; probe: UrlProbe; now: () => number };

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

function unknownFromGraph(answer: Exclude<GraphAnswer, { kind: "found" }>): StateCheck {
  return stateCheck("unknown", [
    {
      source: "graph",
      detail:
        answer.kind === "absent"
          ? "The Graph has no record of this yet. The product may not publish it, or the bus has not caught up."
          : `The Graph could not be read: ${answer.reason}.`,
    },
  ]);
}

/** True when the Graph has had time to see a change claimed at `at`. */
function caughtUp(at: number, now: number): boolean {
  return now - at >= GRAPH_GRACE_MS;
}

function printable(v: unknown): string {
  return typeof v === "string" ? JSON.stringify(v) : String(v);
}

export async function checkEffect(effect: ClaimedEffect, deps: VerifierDeps): Promise<StateCheck> {
  const now = deps.now();
  const claimedAt = ms(effect.at) ?? now;

  if (effect.effect === "url_serves") return checkUrl(effect, deps);

  const answer = await deps.graph.node(effect.urn);
  if (answer.kind !== "found") {
    // A deletion the Graph knows nothing about is still unknown: absence is not proof.
    return unknownFromGraph(answer);
  }
  const node = answer.node;
  const live = node.records.find((r) => r.urn === effect.urn) ?? null;

  let confirmedEvent: string | undefined;
  // A matching card can be older than an undelivered reopen. Compare the
  // actual source event, even when the new value happens to equal the old.
  if (effect.urn.startsWith("urn:admetos:operate:task:") &&
      (effect.effect === "record_exists" || effect.effect === "record_deleted" ||
       (effect.effect === "field_changed" && effect.field === "state"))) {
    const pending = () => stateCheck("unknown", [{
      source: "graph",
      detail: "Current Operate task state could not be confirmed. Check the exact occurrence again.",
    }]);
    if (!deps.graph.confirmOperate || !node.urns.includes(effect.urn)) return pending();
    const records = node.records.filter(r => r.urn === effect.urn);
    if (records.length > 1 || (live && (live.app !== "operate" || live.kind !== "task" || live.card.is !== "work"))) return pending();
    const state = live ? live.card.state : "deleted";
    if (typeof state !== "string" || (live && !["open", "active", "done", "canceled"].includes(state))) return pending();
    const events = node.recent.filter(e => e.subject === effect.urn &&
      /^com[.]admetos[.]operate[.]task[.](created|completed|approved|status_changed|deleted)$/.test(e.type));
    const eventsAtVersion = live ? events.filter(e => ms(e.time) === ms(live.time)) : events.filter(e => e.type.endsWith(".deleted"));
    const evidence = eventsAtVersion[0];
    const version = ms(live?.time ?? evidence?.time);
    if (version === null || eventsAtVersion.length > 1 ||
        events.some(e => ms(e.time) === null || ms(e.time)! > version) ||
        (live && evidence?.type.endsWith(".deleted"))) return pending();
    // Admetos returns the last ten arrivals. With reverse delivery that
    // window can omit the live record's transition. Require a direct,
    // exact owner version match. Never use it for a pinned event or deletion.
    if (!evidence && (!live || node.recent.length < 10 || !events.length)) return pending();
    if (effect.effect === "field_changed" && effect.event_id && effect.event_id !== evidence?.id) return pending();
    const receipt = evidence?.id ?? `version:${version}`;
    try {
      if (!await deps.graph.confirmOperate({ urn: effect.urn, state, event: receipt })) return pending();
      confirmedEvent = receipt;
    } catch {
      return pending();
    }
  }

  if (effect.effect === "field_changed" && effect.event_id && !confirmedEvent) {
    return stateCheck("unknown", [{source: "graph", detail: "This record cannot confirm a particular source event."}]);
  }

  switch (effect.effect) {
    case "record_exists": {
      if (live) {
        return stateCheck("verified", [
          { source: "graph", detail: `The Graph has a live ${live.app} ${live.kind} card for it.`, observed: { urn: live.urn, time: live.time, title: live.card.title } },
        ]);
      }
      return stateCheck("unknown", [{ source: "graph", detail: "The Graph knows this record but holds no live card for it." }]);
    }
    case "message_sent": {
      if (!live) return stateCheck("unknown", [{ source: "graph", detail: "The Graph knows this record but holds no live card for it." }]);
      if (live.card.is === "message") {
        return stateCheck("verified", [
          { source: "graph", detail: `The Graph has the message, published by ${live.app}.`, observed: { urn: live.urn, time: live.time } },
        ]);
      }
      return stateCheck("refuted", [
        { source: "graph", detail: `The record is a ${String(live.card.is)}, not a message.`, observed: { urn: live.urn, is: live.card.is } },
      ]);
    }
    case "record_deleted": {
      const deletion = node.recent.find((e) => e.subject === effect.urn &&
        (effect.urn.startsWith("urn:admetos:operate:task:") ? e.type === "com.admetos.operate.task.deleted" : /\.deleted$/.test(e.type)));
      if (!live && deletion) {
        return stateCheck("verified", [
          { source: "graph", detail: `The Graph recorded ${deletion.type}.`, observed: { event: deletion.id, time: deletion.time } },
        ]);
      }
      if (live) {
        const changed = ms(live.time);
        if (changed !== null && changed > claimedAt) {
          return stateCheck("unknown", [{ source: "graph", detail: "The record has a live card set after the claim: it may have come back." }]);
        }
        if (!caughtUp(claimedAt, now)) {
          return stateCheck("unknown", [{ source: "graph", detail: "The Graph still has a live card, but the bus may not have caught up. Check again in a few minutes." }]);
        }
        return stateCheck("refuted", [
          { source: "graph", detail: "The Graph still has a live card for this record.", observed: { urn: live.urn, time: live.time } },
        ]);
      }
      return stateCheck("unknown", [{ source: "graph", detail: "The Graph has no live card, but no deletion was recorded either." }]);
    }
    case "field_changed": {
      const record = live;
      if (!record) return stateCheck("unknown", [{ source: "graph", detail: "The Graph holds no live card for this record." }]);
      if (!(effect.field in record.card)) {
        return stateCheck("unknown", [
          { source: "graph", detail: `The Graph's card does not carry ${effect.field}, so it cannot be checked here.`, observed: { urn: record.urn, fields: Object.keys(record.card) } },
        ]);
      }
      const seen = record.card[effect.field];
      const observed = { urn: record.urn, field: effect.field, value: seen, time: record.time, ...(confirmedEvent ? { event: confirmedEvent } : {}) };
      const matches = seen === null || effect.value === null ? seen === effect.value : typeof seen !== "object" && String(seen) === String(effect.value);
      if (matches) {
        return stateCheck("verified", [{ source: "graph", detail: `The Graph's card has ${effect.field} = ${printable(seen)}.`, observed }]);
      }
      const changed = ms(record.time);
      if (changed !== null && changed > claimedAt) {
        return stateCheck("unknown", [
          { source: "graph", detail: `The card says ${effect.field} = ${printable(seen)}, but it was set after the claim: a later change may have overwritten it.`, observed },
        ]);
      }
      if (!caughtUp(claimedAt, now)) {
        return stateCheck("unknown", [
          { source: "graph", detail: `The card still says ${effect.field} = ${printable(seen)}, but the bus may not have caught up. Check again in a few minutes.`, observed },
        ]);
      }
      return stateCheck("refuted", [
        { source: "graph", detail: `The Graph's card says ${effect.field} = ${printable(seen)}, not ${printable(effect.value)}.`, observed },
      ]);
    }
  }
}

async function checkUrl(effect: Extract<ClaimedEffect, { effect: "url_serves" }>, deps: VerifierDeps): Promise<StateCheck> {
  const answer = await deps.probe(effect.url, { readBody: effect.contains !== undefined });
  if (!answer.ok) return stateCheck("unknown", [{ source: "fetch", detail: `The URL could not be fetched: ${answer.reason}.` }]);
  const observed: Record<string, unknown> = { status: answer.status, content_type: answer.contentType };
  if (effect.contains !== undefined) observed.bytes = answer.bytes;
  const statusOk = effect.status === undefined ? answer.status >= 200 && answer.status < 300 : answer.status === effect.status;
  const wanted = effect.status === undefined ? "a 2xx status" : `status ${effect.status}`;
  if (!statusOk) {
    return stateCheck("refuted", [{ source: "fetch", detail: `The URL answered ${answer.status}, not ${wanted}.`, observed }]);
  }
  if (effect.contains !== undefined) {
    // A trusted adapter can keep the body inside its own service binding.
    const found = answer.matched ?? answer.text.includes(effect.contains);
    observed.contains = found;
    if (!found) {
      if (answer.bytes >= MAX_READ_BYTES) {
        return stateCheck("unknown", [{ source: "fetch", detail: `The text was not in the first ${MAX_READ_BYTES} bytes read.`, observed }]);
      }
      return stateCheck("refuted", [{ source: "fetch", detail: `The URL answered ${answer.status} without the text.`, observed }]);
    }
    return stateCheck("verified", [{ source: "fetch", detail: `The URL answered ${answer.status} with the text.`, observed }]);
  }
  return stateCheck("verified", [{ source: "fetch", detail: `The URL answered ${answer.status}.`, observed }]);
}
