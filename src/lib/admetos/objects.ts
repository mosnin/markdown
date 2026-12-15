import { z } from "zod";

/**
 * The Admetos shared model, as Poggle speaks it.
 *
 * Poggle keeps its own nouns. Each is declared once in the manifest
 * (`public/.well-known/admetos-app.json`, `objects`) as one of the platform's
 * universal kinds, has one name everywhere (`urn:admetos:poggle:<kind>:<id>`),
 * and travels on the bus as a small card plus links to the records it relates
 * to:
 *
 *   session    -> thread    an agent's working session in a project
 *   log_entry  -> message   one line an agent logged in a session
 *   note       -> document  a markdown note in the workspace
 *   verification -> run     one check of a subject against an eval suite
 *   context_record -> document  what an agent believed when it decided
 *   state_check  -> run     one check that a claimed effect is real
 *
 * The shapes are copied from @admetos/contracts (packages/contracts/src/
 * objects.ts) because Poggle does not depend on the platform packages.
 * src/tests/unit/admetos_objects.test.ts pins this copy to the contract.
 */

export const POGGLE_APP_ID = "poggle";

/** The host the manifest's URLs live on (the marketing site's canonical). */
export const POGGLE_ORIGIN = "https://poggle.xyz";

export const UNIVERSAL_KINDS = [
  "person",
  "organization",
  "agent",
  "work",
  "document",
  "thread",
  "message",
  "meeting",
  "run",
  "file",
  "claim",
] as const;
export type UniversalKind = (typeof UNIVERSAL_KINDS)[number];

export const LINK_RELATIONS = [
  "from",
  "about",
  "part_of",
  "blocks",
  "mentions",
  "result_of",
  "same_as",
] as const;
export type LinkRelation = (typeof LINK_RELATIONS)[number];

export const OBJECT_URN_PATTERN =
  /^urn:admetos:([a-z][a-z0-9-]*[a-z0-9]):([a-z][a-z0-9_]{0,39}):([A-Za-z0-9._~-]{1,128})$/;
export const MAX_LINKS = 20;

const isoTime = z.string().datetime({ offset: true });

/** How a claim turned out once graded (contracts ADR 0030). */
export const VERDICT_OUTCOMES = ["met", "missed", "refuted", "unevaluable"] as const;
export const VerdictOutcome = z.enum(VERDICT_OUTCOMES);
export type VerdictOutcome = z.infer<typeof VerdictOutcome>;

const ObjectUrn = z.string().max(256).regex(OBJECT_URN_PATTERN);
const Kind = z.enum(UNIVERSAL_KINDS);

export const Ref = z.object({
  urn: ObjectUrn,
  is: Kind.optional(),
  title: z.string().max(200).optional(),
});
export type Ref = z.infer<typeof Ref>;
export const Link = Ref.extend({ rel: z.enum(LINK_RELATIONS) });
export type Link = z.infer<typeof Link>;

export const ObjectCard = z.discriminatedUnion("is", [
  z.object({
    is: z.literal("person"),
    title: z.string().max(200),
    email: z.string().email().max(254).optional(),
    org: z.string().max(200).optional(),
    organization: Ref.optional(),
  }),
  z.object({ is: z.literal("organization"), title: z.string().max(200), domain: z.string().max(253).optional() }),
  z.object({ is: z.literal("agent"), title: z.string().max(200), status: z.enum(["active", "paused", "stopped"]).optional() }),
  z.object({
    is: z.literal("work"),
    title: z.string().max(200),
    state: z.enum(["open", "active", "done", "canceled"]),
    due: isoTime.optional(),
    assignee: Ref.optional(),
  }),
  z.object({ is: z.literal("document"), title: z.string().max(200), excerpt: z.string().max(500).optional() }),
  z.object({ is: z.literal("thread"), title: z.string().max(200) }),
  z.object({ is: z.literal("message"), title: z.string().max(200), author: Ref.optional(), at: isoTime.optional() }),
  z.object({ is: z.literal("meeting"), title: z.string().max(200), starts: isoTime.optional(), ends: isoTime.optional() }),
  z.object({ is: z.literal("run"), title: z.string().max(200), state: z.enum(["queued", "running", "succeeded", "failed", "canceled"]) }),
  z.object({ is: z.literal("file"), title: z.string().max(200), mediaType: z.string().max(100).optional(), bytes: z.number().int().nonnegative().optional() }),
  z
    .object({ is: z.literal("claim"), title: z.string().max(200), state: z.enum(["open", "graded"]), due: isoTime.optional(), outcome: VerdictOutcome.optional() })
    .refine((c) => (c.state === "graded") === (c.outcome !== undefined), "an outcome comes with state graded, and only with it"),
]);
export type ObjectCard = z.infer<typeof ObjectCard>;

export const EventObjectData = z.object({
  object: ObjectCard.optional(),
  links: z.array(Link).max(MAX_LINKS).optional(),
});

export interface ObjectDeclaration {
  kind: PoggleKind;
  is: UniversalKind;
  url: string;
  description?: string;
}

export type PoggleKind = "revision" | "session" | "log_entry" | "note" | "verification" | "context_record" | "state_check";

/**
 * Poggle's nouns in the shared model. Must equal `objects` in the manifest (a
 * test checks). None has a page keyed by its id alone (a session and its log
 * live on their project's page), so each opens through the access-checked
 * redirect at /app/o/<kind>/<id>.
 */
export const POGGLE_OBJECTS: readonly ObjectDeclaration[] = [
  {
    kind: "revision",
    is: "document",
    url: `${POGGLE_ORIGIN}/app/o/revision/{id}`,
    description: "A revision in a workspace journal.",
  },
  {
    kind: "session",
    is: "thread",
    url: `${POGGLE_ORIGIN}/app/o/session/{id}`,
    description: "An agent's working session in a project.",
  },
  {
    kind: "log_entry",
    is: "message",
    url: `${POGGLE_ORIGIN}/app/o/log_entry/{id}`,
    description: "A line an agent logged in a session: a decision, a blocker, a checkpoint.",
  },
  {
    kind: "note",
    is: "document",
    url: `${POGGLE_ORIGIN}/app/o/note/{id}`,
    description: "A markdown note agents and people share.",
  },
  {
    kind: "verification",
    is: "run",
    url: `${POGGLE_ORIGIN}/app/o/verification/{id}`,
    description: "One check of a subject against an eval suite, with its verdict and evidence.",
  },
  {
    kind: "context_record",
    is: "document",
    url: `${POGGLE_ORIGIN}/app/o/context_record/{id}`,
    description: "What an agent believed when it decided, and where the Graph disagreed.",
  },
  {
    kind: "state_check",
    is: "run",
    url: `${POGGLE_ORIGIN}/app/o/state_check/{id}`,
    description: "One check that an effect an agent claimed is real: verified, refuted or unknown.",
  },
];

export function isPoggleKind(value: string): value is PoggleKind {
  return POGGLE_OBJECTS.some((o) => o.kind === value);
}

export function poggleUrn(kind: PoggleKind, id: string): string {
  const urn = `urn:admetos:${POGGLE_APP_ID}:${kind}:${id}`;
  if (!OBJECT_URN_PATTERN.test(urn)) throw new Error(`cannot form an object urn for ${kind}`);
  return urn;
}

function clip(value: string, max: number): string {
  const v = value.trim();
  return v.length > max ? v.slice(0, max) : v;
}

function iso(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

// ─── Cards ──────────────────────────────────────────────────────────────────
// Only labels. Never a note's body, a log entry's summary, a payload, a file
// path or a prompt: those stay in the workspace.

export function sessionTitle(s: { title?: string | null; agent_tool: string }): string {
  return clip(s.title || `${s.agent_tool} session`, 200);
}

export function sessionCard(s: { title?: string | null; agent_tool: string }): ObjectCard {
  return { is: "thread", title: sessionTitle(s) };
}

/** "handoff_requested" -> "Handoff requested". The type, never the summary. */
export function logEntryTitle(eventType: string): string {
  const words = eventType.replace(/_/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Log entry";
}

export function logEntryCard(e: { event_type: string; occurred_at?: string | null }): ObjectCard {
  const at = iso(e.occurred_at);
  return { is: "message", title: logEntryTitle(e.event_type), ...(at ? { at } : {}) };
}

export function noteCard(n: { title: string }): ObjectCard {
  return { is: "document", title: clip(n.title || "Untitled", 200) };
}

export function link(rel: LinkRelation, kind: PoggleKind, id: string, is: UniversalKind, title?: string): Link {
  return { rel, urn: poggleUrn(kind, id), is, ...(title ? { title: clip(title, 200) } : {}) };
}

/** A verification: the suite's name and how it went. Never an output or a case. */
export function verificationCard(v: { suite_name: string; verdict: string }): ObjectCard {
  return {
    is: "run",
    title: clip(v.suite_name || "Verification", 200),
    state: v.verdict === "pass" ? "succeeded" : "failed",
  };
}

/** A context record that drifted: a fixed title, never the decision or a belief. */
export function contextRecordCard(): ObjectCard {
  return { is: "document", title: "Context drift" };
}

/** A link to any app's record by its URN, or null when it is not one. */
export function foreignLink(rel: LinkRelation, urn: string): Link | null {
  return OBJECT_URN_PATTERN.test(urn) && urn.length <= 256 ? { rel, urn } : null;
}
