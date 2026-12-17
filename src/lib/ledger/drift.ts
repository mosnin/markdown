import { createHash } from "node:crypto";
import { z } from "zod";
import { OBJECT_URN_PATTERN } from "@/lib/contracts/object_urn";
import type { GraphAnswer, GraphRecord } from "@/lib/graph/graph_reader";

/**
 * The context ledger: what an agent believed when it decided, and whether
 * the Graph agreed at that moment.
 *
 * A belief is one thing the agent had in hand: a context pack summary, a
 * memory it retrieved, or a tool result. Poggle keeps only its SHA-256 and a
 * short excerpt, never the content. A belief may name the record it is about
 * (an Admetos URN) and the facts the agent took from it (`state: "open"`),
 * which is what makes it checkable against the Graph.
 *
 * Drift, per belief:
 *   consistent    the Graph agreed when the agent decided
 *   stale         the record changed after the agent read it and before it decided
 *   contradicted  the Graph already said otherwise when the agent read it
 *   missing       the Graph has no record of what the agent relied on
 *   unchecked     nothing to compare, the record changed after the decision,
 *                 or the Graph could not be asked
 *
 * The Graph keeps a record's current card and the time of the event that set
 * it, not its history. So a mismatch on a card set after the decision is
 * unchecked, never drift: what it said at the decision is no longer readable.
 */

export const BELIEF_KINDS = ["context_pack", "memory", "tool_result"] as const;
export type BeliefKind = (typeof BELIEF_KINDS)[number];

export const DRIFT_RESULTS = ["consistent", "stale", "contradicted", "missing", "unchecked"] as const;
export type DriftResult = (typeof DRIFT_RESULTS)[number];

/** A belief that drifted: the record's agent acted on context that was not true. */
export const DRIFTED: readonly DriftResult[] = ["stale", "contradicted", "missing"];

export const MAX_BELIEFS = 50;
export const MAX_EXCERPT = 280;
export const MAX_FACTS = 20;

const Fact = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);

export const BeliefInput = z
  .object({
    kind: z.enum(BELIEF_KINDS),
    /** What it was: the memory id, the tool name, the pack's name. */
    ref: z.string().trim().min(1).max(200),
    urn: z.string().max(256).regex(OBJECT_URN_PATTERN, "urn must be an Admetos object URN").optional(),
    /** SHA-256 of the content, hex. Give this or `content`. */
    hash: z.string().regex(/^[0-9a-f]{64}$/i, "hash is a SHA-256 in hex").optional(),
    /** The content itself: hashed here and dropped, never stored. */
    content: z.unknown().optional(),
    excerpt: z.string().max(5000).optional(),
    /** When the agent obtained it. Tells stale from contradicted. */
    observed_at: z.string().datetime({ offset: true }).optional(),
    /** What the agent took from the record, by card field: { state: "open" }. */
    facts: z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/), Fact).optional(),
  })
  .refine((b) => b.hash !== undefined || b.content !== undefined, "a belief needs a hash or its content")
  .refine((b) => !b.facts || Object.keys(b.facts).length <= MAX_FACTS, `at most ${MAX_FACTS} facts`)
  .refine((b) => !b.facts || b.urn !== undefined, "facts need the urn they were read from");

export type BeliefInput = z.infer<typeof BeliefInput>;

export type Belief = {
  kind: BeliefKind;
  ref: string;
  urn: string | null;
  hash: string;
  excerpt: string;
  observed_at: string | null;
  facts: Record<string, string | number | boolean | null> | null;
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  try {
    return JSON.stringify(content) ?? "";
  } catch {
    return String(content);
  }
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
}

/** What is stored for a belief: the hash, a short excerpt, never the content. */
export function storedBelief(b: BeliefInput): Belief {
  const text = b.content === undefined ? null : textOf(b.content);
  const hash = (b.hash ?? sha256(text ?? "")).toLowerCase();
  const excerpt = clip(b.excerpt ?? text ?? "", MAX_EXCERPT);
  return {
    kind: b.kind,
    ref: b.ref,
    urn: b.urn ?? null,
    hash,
    excerpt,
    observed_at: b.observed_at ? new Date(b.observed_at).toISOString() : null,
    facts: b.facts && Object.keys(b.facts).length ? b.facts : null,
  };
}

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
