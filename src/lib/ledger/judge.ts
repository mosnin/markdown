import type { GraphAnswer, GraphRecord } from "../graph/types";

export const BELIEF_KINDS = ["context_pack", "memory", "tool_result"] as const;
export type BeliefKind = (typeof BELIEF_KINDS)[number];

export const DRIFT_RESULTS = ["consistent", "stale", "contradicted", "missing", "unchecked"] as const;
export type DriftResult = (typeof DRIFT_RESULTS)[number];

/** A belief that drifted: the record's agent acted on context that was not true. */
export const DRIFTED: readonly DriftResult[] = ["stale", "contradicted", "missing"];

export type Belief = {
  kind: BeliefKind;
  ref: string;
  urn: string | null;
  hash: string;
  excerpt: string;
  observed_at: string | null;
  facts: Record<string, string | number | boolean | null> | null;
};

export type DriftJudgement = {
  result: DriftResult;
  detail: string;
  /** The Graph record compared, when there was one. */
  graph_urn?: string;
  graph_time?: string;
  /** Fields that disagreed: what the agent believed and what the Graph said. */
  mismatches?: { field: string; believed: unknown; graph: unknown }[];
};

function same(believed: unknown, graph: unknown): boolean {
  if (believed === null || graph === null) return believed === graph;
  if (typeof graph === "object") return false;
  return String(believed) === String(graph);
}

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

/** The record a belief is about: the one with its URN, else the node's newest. */
export function recordFor(urn: string, records: GraphRecord[]): GraphRecord | null {
  return records.find((r) => r.urn === urn) ?? [...records].sort((a, b) => (a.time < b.time ? 1 : -1))[0] ?? null;
}

/**
 * Judge one belief against what the Graph answered for its URN. Pure: the
 * caller reads the Graph once per URN and hands the answer in.
 */
export function judgeBelief(belief: Belief, answer: GraphAnswer | null, decidedAt: string): DriftJudgement {
  if (!belief.urn) return { result: "unchecked", detail: "Names no record, so there is nothing to compare." };
  if (!answer || answer.kind === "unavailable") {
    return { result: "unchecked", detail: answer ? `The Graph could not be read: ${answer.reason}.` : "The Graph was not read." };
  }
  if (answer.kind === "absent") {
    return { result: "missing", detail: "The Graph has no record of this." };
  }
  const decided = ms(decidedAt);
  const record = recordFor(belief.urn, answer.node.records);
  if (!record) {
    const last = answer.node.recent.map((e) => ms(e.time) ?? 0).sort((a, b) => b - a)[0];
    if (decided !== null && last !== undefined && last > decided) {
      return { result: "unchecked", detail: "The record changed after the decision and has no live card now." };
    }
    return { result: "missing", detail: "The Graph has no live record of this: it was removed, or never had a card." };
  }
  const base = { graph_urn: record.urn, graph_time: record.time };
  const changed = ms(record.time);
  // The Graph keeps only the current card. One set after the decision says
  // nothing about what was true then, whether it agrees now or not.
  const changedAfter = decided !== null && changed !== null && changed > decided;
  if (!belief.facts) {
    if (changedAfter) return { ...base, result: "unchecked", detail: "The record changed after the decision, so what it said then cannot be read." };
    return { ...base, result: "consistent", detail: "The record exists in the Graph. No facts were given to compare." };
  }

  const mismatches: NonNullable<DriftJudgement["mismatches"]> = [];
  const compared: string[] = [];
  for (const [field, believed] of Object.entries(belief.facts)) {
    if (!(field in record.card)) continue;
    compared.push(field);
    if (!same(believed, record.card[field])) mismatches.push({ field, believed, graph: record.card[field] });
  }
  if (compared.length === 0) {
    return { ...base, result: "unchecked", detail: "None of the facts is a field the Graph's card carries." };
  }
  if (changedAfter) {
    if (mismatches.length === 0) {
      return { ...base, result: "unchecked", detail: `The Graph agrees on ${compared.join(", ")} now, but the record changed after the decision, so what it said then cannot be read.` };
    }
    const fields = mismatches.map((m) => m.field).join(", ");
    return {
      ...base,
      mismatches,
      result: "unchecked",
      detail: `The Graph differs on ${fields}, but the record changed after the decision, so what it said then cannot be read.`,
    };
  }
  if (mismatches.length === 0) {
    return { ...base, result: "consistent", detail: `The Graph agrees on ${compared.join(", ")}.` };
  }
  const fields = mismatches.map((m) => m.field).join(", ");
  const observed = ms(belief.observed_at);
  if (observed !== null && changed !== null && changed > observed) {
    return { ...base, mismatches, result: "stale", detail: `The record changed after the agent read it and before it decided: ${fields}.` };
  }
  return { ...base, mismatches, result: "contradicted", detail: `The Graph already said otherwise when the agent read it: ${fields}.` };
}

export type DriftCounts = Record<DriftResult, number>;

export function emptyCounts(): DriftCounts {
  return { consistent: 0, stale: 0, contradicted: 0, missing: 0, unchecked: 0 };
}

export function countResults(results: DriftResult[]): DriftCounts {
  const c = emptyCounts();
  for (const r of results) c[r] += 1;
  return c;
}

export type DriftStatus = "drifted" | "clean" | "unchecked";

/** A record drifted when any belief did; clean when every belief agreed; otherwise unchecked. */
export function driftStatus(c: DriftCounts): DriftStatus {
  if (c.stale + c.contradicted + c.missing > 0) return "drifted";
  if (c.consistent > 0 && c.unchecked === 0) return "clean";
  return "unchecked";
}
