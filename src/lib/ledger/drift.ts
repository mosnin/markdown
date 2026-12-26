import { createHash } from "node:crypto";
import { z } from "zod";
import { OBJECT_URN_PATTERN } from "@/lib/contracts/object_urn";
import { BELIEF_KINDS, type Belief } from "./judge";
export * from "./judge";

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
