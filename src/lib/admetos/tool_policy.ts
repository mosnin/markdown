import manifest from "../../../public/.well-known/admetos-app.json";
import { ADMETOS_AGENT_READ_SCOPE, ADMETOS_AGENT_WRITE_SCOPE } from "./agent_token";
import { OBJECT_URN_PATTERN, POGGLE_APP_ID, type PoggleKind } from "./objects";

// What each tool at /api/mcp does, for the Admetos policy plane (ADR 0025,
// ADR 0026). Lifted from Operate (src/lib/admetos/tool-policy.ts in the
// Operate repository), the reference implementation, and adapted to Poggle's
// tools and nouns.
//
// The manifest's `mcp.tools` is the one copy: the gateway trusts it and never
// the caller, and treats a tool left out as destructive and irreversible, so
// an agent's call to it waits for approval. src/tests/unit/admetos_tool_policy.test.ts
// fails when a tool the endpoint lists is missing here or the manifest names
// one it does not list.
//
// The route reads it too, so what a caller sees on tools/list (annotations)
// says the same as what the gateway was told: destructiveHint only where the
// effect cannot be undone in Poggle, openWorldHint only where it leaves the org.

export type ToolEffect = "read" | "write" | "destructive" | "external";

/** Another tool of Poggle's, called with arguments pointed at the original call (`/arguments/…`, `/result/…`). */
export type ToolCallTemplate = { tool: string; arguments: Record<string, string> };
type CardinalitySource = number | { argument: string; max?: number };

export type ToolDeclaration = {
  name: string;
  effect: ToolEffect;
  irreversible?: boolean;
  areas?: ("auth" | "billing" | "secrets")[];
  /** The argument that names the one record the call acts on. It takes the record's URN as well as its id. */
  target?: { argument: string };
  cardinality?: { records?: CardinalitySource; recipients?: CardinalitySource };
  /** How a call is taken back (ADR 0032): an inverse tool, `manual`, or `none`. */
  compensation?: "none" | "manual" | ToolCallTemplate;
  /** A read tool that shows the record's state after the call. */
  observe?: ToolCallTemplate;
};

const DECLARED = new Map(
  ((manifest as { mcp: { tools: ToolDeclaration[] } }).mcp.tools).map((d) => [d.name, d]),
);

/** The gateway's assumption for a tool the manifest does not name. */
const UNDECLARED: ToolDeclaration = { name: "", effect: "destructive", irreversible: true };

export function toolDeclaration(name: string): ToolDeclaration {
  return DECLARED.get(name) ?? { ...UNDECLARED, name };
}

/** Destructive and external effects always are; a write only when marked. */
export function isIrreversible(d: ToolDeclaration): boolean {
  return d.effect === "destructive" || d.effect === "external" || d.irreversible === true;
}

/** MCP annotations that say what the manifest says. */
export function toolAnnotations(name: string): { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean } {
  const d = toolDeclaration(name);
  return {
    readOnlyHint: d.effect === "read",
    destructiveHint: d.effect !== "read" && isIrreversible(d),
    openWorldHint: d.effect === "external",
  };
}

export const ADMETOS_SCOPES_META = "com.admetos/scopes";

/** A read needs `context:read`; anything that changes something needs `context:write`. */
export function admetosScopesFor(effect: ToolEffect): string[] {
  return effect === "read" ? [ADMETOS_AGENT_READ_SCOPE] : [ADMETOS_AGENT_WRITE_SCOPE];
}

/**
 * Which kind of record each declared `target` argument names. The gateway
 * keeps a target only when the argument holds a URN of this app, so a tool
 * with a target takes `urn:admetos:poggle:<kind>:<id>` as well as the bare id;
 * the route turns the URN back into the id before the tool runs.
 */
export const TARGET_KINDS: Readonly<Record<string, PoggleKind>> = {
  note_id: "note",
  session_id: "session",
  run_id: "verification",
  record_id: "context_record",
  check_id: "state_check",
};

/**
 * A call's arguments with its target given as a URN read back to the bare id,
 * or null when there is nothing to change. Only a URN of Poggle's, of the kind
 * the argument names: anything else is left for the tool to refuse.
 */
export function targetArguments(tool: string, args: unknown): Record<string, unknown> | null {
  const argument = toolDeclaration(tool).target?.argument;
  if (!argument || !args || typeof args !== "object" || Array.isArray(args)) return null;
  const value = (args as Record<string, unknown>)[argument];
  if (typeof value !== "string") return null;
  const m = OBJECT_URN_PATTERN.exec(value);
  if (!m || m[1] !== POGGLE_APP_ID || m[2] !== TARGET_KINDS[argument]) return null;
  return { ...(args as Record<string, unknown>), [argument]: m[3] };
}
