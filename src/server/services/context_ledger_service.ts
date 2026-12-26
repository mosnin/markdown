import {isPrismaVerificationEnabled} from "@/server/prisma-postgres/db";
import {prismaContext} from "@/server/prisma-postgres/context";
import { operateProof } from "@/server/verifier/operate_proof";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { OBJECT_URN_PATTERN } from "@/lib/admetos/objects";
import { admetosBusConfig } from "@/lib/admetos/bus";
import { admetosFetch } from "@/lib/admetos/trace";
import { httpGraphReader, unavailableGraph, type GraphAnswer, type GraphReader } from "@/lib/graph/graph_reader";
import {
  BeliefInput,
  DRIFTED,
  MAX_BELIEFS,
  countResults,
  driftStatus,
  emptyCounts,
  judgeBelief,
  storedBelief,
  type DriftCounts,
  type DriftResult,
  type DriftStatus,
} from "@/lib/ledger/drift";
import {
  ClaimedEffect,
  checkEffect,
  effectSubject,
  type StateCheck,
  type UrlProbe,
} from "@/lib/verifier/effects";
import { NotFoundError, ValidationError } from "@/server/domain/errors";
import type { ContextItem, ContextRecord, StateCheckRow } from "@/server/domain/types/context_ledger";
import {
  getContextRecord,
  getStateCheck,
  insertContextRecord,
  insertStateCheck,
  listContextItems,
  listContextRecords,
  listStateChecks,
  saveDrift,
} from "@/server/repositories/context_ledger_repository";
import { admetosOrgForWorkspace, scheduleAdmetosEvent } from "@/server/services/admetos_bus_service";
import type { EvalActor } from "@/server/services/eval_service";

/**
 * The context ledger (what an agent believed at a decision, and whether the
 * Graph agreed) and the state verifier (whether a claimed effect is real).
 * One service under the MCP tools, the API routes and the pages.
 *
 * Callers check scope and role; this checks that everything named lives in
 * the caller's workspace and answers not found otherwise.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const Ref = z.string().trim().min(1).max(200);

/**
 * Who the record is about. An Admetos agent's own token names it (its
 * `agt_` id) and cannot record for another; any other caller names the agent,
 * or the record falls back to the client that wrote it.
 */
export function agentRefFor(actor: EvalActor, named: string | undefined): string {
  if (actor.clientId?.startsWith("admetos:agt_")) return actor.clientId.slice("admetos:".length);
  return named ?? actor.clientId ?? "unknown";
}

const RecordInput = z.object({
  agent: Ref.optional(),
  run: Ref.optional(),
  decision: z.string().trim().min(1).max(280).optional(),
  subject: z.string().max(256).regex(OBJECT_URN_PATTERN, "subject must be an Admetos object URN").optional(),
  decided_at: z.string().datetime({ offset: true }).optional(),
  beliefs: z.array(z.unknown()).min(1).max(MAX_BELIEFS),
});

export type RecordContextResult = { record_id: string; agent: string; run: string | null; beliefs: number; decided_at: string };

export async function recordContext(
  admin: SupabaseClient,
  actor: EvalActor,
  raw: unknown,
  deps: { now?: () => number; schedule?: (req: { workspaceId: string; recordId: string }) => Promise<void> } = {},
): Promise<RecordContextResult> {
  const parsed = RecordInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "invalid record");
  const input = parsed.data;
  const beliefs = input.beliefs.map((b, i) => {
    const p = BeliefInput.safeParse(b);
    if (!p.success) throw new ValidationError(`belief ${i + 1}: ${p.error.issues[0]?.message ?? "invalid"}`);
    return storedBelief(p.data);
  });
  const now = (deps.now ?? Date.now)();
  const decidedAt = input.decided_at ? new Date(input.decided_at).toISOString() : new Date(now).toISOString();
  if (Date.parse(decidedAt) > now + 60_000) throw new ValidationError("decided_at is in the future");
  const agent = agentRefFor(actor, input.agent);
  const id = await insertContextRecord(admin, {
    workspace_id: actor.workspaceId,
    agent_ref: agent,
    run_ref: input.run ?? null,
    decision: input.decision ?? null,
    subject_urn: input.subject ?? null,
    decided_at: decidedAt,
    created_by: actor.userId,
    client_id: actor.clientId,
    items: beliefs,
  });
  if (deps.schedule && beliefs.some((b) => b.urn)) await deps.schedule({ workspaceId: actor.workspaceId, recordId: id });
  return { record_id: id, agent, run: input.run ?? null, beliefs: beliefs.length, decided_at: decidedAt };
}

/** Wait after a decision before reading the Graph, so the bus has the changes that led to it. */
export const DRIFT_CHECK_DELAY = "2m";

/**
 * Ask Inngest to check a new record's drift in a couple of minutes. Only when
 * Admetos is configured (there is no Graph to read otherwise). Never throws:
 * a record never fails because its check could not be queued; the check can
 * always be run by hand.
 */
export async function scheduleDriftCheck(req: { workspaceId: string; recordId: string }): Promise<void> {
  if (!admetosBusConfig()) return;
  try {
    const { inngest } = await import("@/lib/inngest/client");
    await inngest.send({ name: "poggle/context.check", data: req });
  } catch (err) {
    const { logger } = await import("@/lib/logger");
    logger.warn({ ...req, err: err instanceof Error ? err.message : String(err) }, "context ledger: drift check not queued");
  }
}

/** The Graph of the workspace's Admetos org, or a reader that says why it cannot answer. */
export async function graphForWorkspace(admin: SupabaseClient, workspaceId: string): Promise<GraphReader> {
  const cfg = admetosBusConfig();
  if (!cfg) return unavailableGraph("Admetos is not configured");
  const org = isPrismaVerificationEnabled() ? await prismaContext().organization(workspaceId) : await admetosOrgForWorkspace(admin, workspaceId);
  if (!org) return unavailableGraph("the workspace is not in an Admetos org");
  return {
    ...httpGraphReader(cfg, org, { fetch: admetosFetch, now: Date.now }),
    confirmOperate: operateProof(org),
  };
}

export async function requireRecord(admin: SupabaseClient, actor: EvalActor, recordId: string): Promise<ContextRecord> {
  if (typeof recordId !== "string" || !UUID.test(recordId)) throw new NotFoundError("Record", String(recordId).slice(0, 40));
  const record = await getContextRecord(admin, actor.workspaceId, recordId);
  if (!record) throw new NotFoundError("Record", recordId);
  return record;
}

export type DriftCheckResult = {
  record_id: string;
  agent: string;
  run: string | null;
  status: DriftStatus;
  counts: DriftCounts;
  beliefs: { ref: string; kind: string; urn: string | null; result: DriftResult; detail: string }[];
};

/**
 * Compare a record's beliefs with the Graph, once per URN, write each
 * belief's answer and the record's counts, and queue drift.detected the first
 * time the record drifts.
 */
export async function checkDrift(
  admin: SupabaseClient,
  actor: EvalActor,
  recordId: string,
  deps: { graph?: GraphReader; publish?: typeof scheduleAdmetosEvent } = {},
): Promise<DriftCheckResult> {
  const record = await requireRecord(admin, actor, recordId);
  const items = await listContextItems(admin, record.id,actor.workspaceId);
  const graph = deps.graph ?? (await graphForWorkspace(admin, actor.workspaceId));
  const answers = new Map<string, GraphAnswer>();
  for (const urn of new Set(items.flatMap((i) => (i.urn ? [i.urn] : [])))) {
    answers.set(urn, await graph.node(urn));
  }
  const judged = items.map((i) => ({
    id: i.id,
    item: i,
    ...judgeBelief(
      { kind: i.kind, ref: i.ref, urn: i.urn, hash: i.hash, excerpt: i.excerpt, observed_at: i.observed_at, facts: i.facts },
      i.urn ? answers.get(i.urn) ?? null : null,
      record.decided_at,
    ),
  }));
  const counts = countResults(judged.map((j) => j.result));
  const status = driftStatus(counts);
  await saveDrift(admin, record.id, { ...counts, status }, judged,actor.workspaceId);
  if (!isPrismaVerificationEnabled() && status === "drifted" && record.drift_status !== "drifted") {
    await (deps.publish ?? scheduleAdmetosEvent)({ workspaceId: actor.workspaceId, event: "drift.detected", recordId: record.id });
  }
  return {
    record_id: record.id,
    agent: record.agent_ref,
    run: record.run_ref,
    status,
    counts,
    beliefs: judged.map((j) => ({ ref: j.item.ref, kind: j.item.kind, urn: j.item.urn, result: j.result, detail: j.detail })),
  };
}

export async function getRecordDetail(
  admin: SupabaseClient,
  actor: EvalActor,
  recordId: string,
): Promise<{ record: ContextRecord; items: ContextItem[] }> {
  const record = await requireRecord(admin, actor, recordId);
  return { record, items: await listContextItems(admin, record.id,actor.workspaceId) };
}

export type DriftRollup = {
  key: string;
  records: number;
  checked: number;
  /** Records checked and found clean: every belief checked, none drifted. */
  clean: number;
  drifted: number;
  counts: DriftCounts;
  last_decided_at: string;
};

function rollup(records: ContextRecord[], keyOf: (r: ContextRecord) => string | null): DriftRollup[] {
  const by = new Map<string, DriftRollup>();
  for (const r of records) {
    const key = keyOf(r);
    if (!key) continue;
    const row = by.get(key) ?? { key, records: 0, checked: 0, clean: 0, drifted: 0, counts: emptyCounts(), last_decided_at: r.decided_at };
    row.records += 1;
    if (r.drift_status) row.checked += 1;
    if (r.drift_status === "drifted") row.drifted += 1;
    if (r.drift_status === "clean") row.clean += 1;
    for (const k of Object.keys(row.counts) as DriftResult[]) row.counts[k] += r[k];
    if (r.decided_at > row.last_decided_at) row.last_decided_at = r.decided_at;
    by.set(key, row);
  }
  return [...by.values()].sort((a, b) => b.drifted - a.drifted || (a.last_decided_at < b.last_decided_at ? 1 : -1));
}

/** Drift per agent and per run over the latest records, optionally narrowed to one agent or one run. */
export async function driftReport(
  admin: SupabaseClient,
  actor: EvalActor,
  opts: { agent?: string; run?: string } = {},
): Promise<{ agents: DriftRollup[]; runs: DriftRollup[]; records: ContextRecord[] }> {
  const narrow = z.object({ agent: Ref.optional(), run: Ref.optional() }).safeParse(opts);
  if (!narrow.success) throw new ValidationError("agent and run are 1 to 200 characters");
  const { agent, run } = narrow.data;
  const records = await listContextRecords(admin, actor.workspaceId, { agentRef: agent, runRef: run, limit: 1000 });
  return { agents: rollup(records, (r) => r.agent_ref), runs: rollup(records, (r) => r.run_ref), records };
}

export function isDrifted(result: DriftResult | null): boolean {
  return result !== null && DRIFTED.includes(result);
}

// ─── The state verifier ──────────────────────────────────────────────────────

const VerifyStateInput = z.object({
  agent: Ref.optional(),
  run: Ref.optional(),
});

export type VerifyStateResult = StateCheck & { check_id: string; effect: string; subject: string };

/**
 * Check one claimed effect, record the check and answer verified, refuted or
 * unknown with evidence. `allow` narrows which effects the calling surface
 * may ask for (the Graph-only tool cannot fetch a URL).
 */
export async function verifyState(
  admin: SupabaseClient,
  actor: EvalActor,
  raw: unknown,
  deps: { graph?: GraphReader; probe?: UrlProbe; now?: () => number; allow?: readonly string[] } = {},
): Promise<VerifyStateResult> {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const { agent, run, ...claim } = obj;
  const who = VerifyStateInput.safeParse({ agent, run });
  if (!who.success) throw new ValidationError(who.error.issues[0]?.message ?? "invalid request");
  const parsed = ClaimedEffect.safeParse(claim);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "invalid effect");
  const effect = parsed.data;
  if (deps.allow && !deps.allow.includes(effect.effect)) throw new ValidationError(`effect ${effect.effect} is not checked here`);

  const graph = effect.effect === "url_serves" ? unavailableGraph("not used") : deps.graph ?? (await graphForWorkspace(admin, actor.workspaceId));
  const probe: UrlProbe =
    deps.probe ??
    (async (url) => (await import("@/server/verifier/url_probe")).httpUrlProbe()(url));
  const check = await checkEffect(effect, { graph, probe, now: deps.now ?? Date.now });
  const row = await insertStateCheck(admin, {
    workspace_id: actor.workspaceId,
    effect,
    subject: effectSubject(effect),
    check,
    agent_ref: who.data.agent !== undefined || actor.clientId?.startsWith("admetos:agt_") ? agentRefFor(actor, who.data.agent) : null,
    run_ref: who.data.run ?? null,
    created_by: actor.userId,
    client_id: actor.clientId,
  });
  return { check_id: row.id, effect: effect.effect, subject: row.subject, ...check };
}

export async function getStateCheckDetail(admin: SupabaseClient, actor: EvalActor, checkId: string): Promise<StateCheckRow> {
  if (typeof checkId !== "string" || !UUID.test(checkId)) throw new NotFoundError("Check", String(checkId).slice(0, 40));
  const row = await getStateCheck(admin, actor.workspaceId, checkId);
  if (!row) throw new NotFoundError("Check", checkId);
  return row;
}

export async function listChecks(admin: SupabaseClient, actor: EvalActor): Promise<StateCheckRow[]> {
  return listStateChecks(admin, actor.workspaceId);
}
