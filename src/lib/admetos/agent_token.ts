import { jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

import type { OAuthScope } from "@/server/services/oauth_scope_service";

import { ADMETOS_APP_ID, appAudience } from "./config";

/**
 * Admetos agent tokens on /api/mcp (Admetos ADR 0011, specs/tokens.md "Agent
 * tokens"). An agent Admetos vouches for presents a five-minute ES256
 * `at+jwt` signed by Accounts, instead of a Poggle OAuth token. This file
 * checks it offline, the same checks as `verifyAgentToken` in @admetos/sdk
 * (reimplemented with jose because the platform packages live in another
 * repository), and decides which workspace it may use and with which Poggle
 * scopes. Pure: the key set and the workspace lookup are injected.
 *
 * Off unless Sign in with Admetos is configured: then a JWT bearer is refused
 * and Poggle OAuth tokens work exactly as before.
 */

const AGENT_SUBJECT_PREFIX = "agent:";
const AGENT_ROLE = "agent";
const AGENT_ID = /^agt_[A-Za-z0-9_]{8,64}$/;
/** Agent tokens are issued for 300s; one claiming longer is not one. */
const AGENT_TOKEN_TTL_SECONDS = 300;

/** The scopes Poggle declares under `auth.agents.scopes` in the manifest. */
export const ADMETOS_AGENT_READ_SCOPE = "context:read";
export const ADMETOS_AGENT_WRITE_SCOPE = "context:write";
export const ADMETOS_AGENT_SCOPES = [ADMETOS_AGENT_READ_SCOPE, ADMETOS_AGENT_WRITE_SCOPE] as const;

/**
 * What each Admetos scope lets an agent do in Poggle. Read is reading notes,
 * searching, bundles and the relay. Write adds proposing changes and logging
 * to the relay. Neither grants `context:generate` or `context:branch`: an
 * agent from another app writes through review, never straight into notes.
 */
const POGGLE_SCOPES_FOR: Record<(typeof ADMETOS_AGENT_SCOPES)[number], OAuthScope[]> = {
  "context:read": ["context:read", "context:search", "context:bundles", "relay:read", "evals:read"],
  "context:write": ["context:propose", "relay:write", "evals:write"],
};

export function poggleScopesFor(admetosScopes: readonly string[]): OAuthScope[] {
  const out = new Set<OAuthScope>();
  for (const s of ADMETOS_AGENT_SCOPES) {
    if (admetosScopes.includes(s)) for (const p of POGGLE_SCOPES_FOR[s]) out.add(p);
  }
  return [...out];
}

export class AgentTokenRefusal extends Error {
  constructor(
    readonly status: 401 | 403 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AgentTokenRefusal";
  }
}

export type VerifiedAgentToken = {
  orgId: string;
  agent: { id: string; name: string };
  scopes: string[];
  expiresAt: number;
};

function refuse(message: string): never {
  throw new AgentTokenRefusal(401, "invalid_token", message);
}

/** A compact JWS. Poggle's own `cso_a_` tokens never are. */
export function looksLikeJwt(token: string | undefined | null): boolean {
  return typeof token === "string" && /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token);
}

/** Whether claims are an agent token's, by either mark (SDK `isAgentToken`). */
export function isAgentToken(claims: { sub?: unknown; org?: unknown }): boolean {
  const org = claims.org as { role?: unknown } | undefined;
  return (typeof claims.sub === "string" && claims.sub.startsWith(AGENT_SUBJECT_PREFIX)) || org?.role === AGENT_ROLE;
}

/**
 * ES256 against the issuer's keys, `iss`, Poggle's audience alone, `exp`,
 * `typ: at+jwt`, a lifetime no longer than agent tokens are issued for, and
 * the agent shape. A person's token is refused by name. Scopes are narrowed
 * to the ones Poggle declares.
 */
export async function verifyAgentToken(
  token: string,
  opts: { jwks: JWTVerifyGetKey; issuer: string; audience?: string },
): Promise<VerifiedAgentToken> {
  let payload: JWTPayload;
  try {
    payload = (
      await jwtVerify(token, opts.jwks, {
        issuer: opts.issuer,
        audience: opts.audience ?? appAudience(ADMETOS_APP_ID),
        algorithms: ["ES256"],
        typ: "at+jwt",
        clockTolerance: 30,
      })
    ).payload;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (typeof code === "string" && code.startsWith("ERR_")) {
      refuse(code === "ERR_JWT_EXPIRED" ? "The agent token has expired" : "The agent token did not verify");
    }
    throw new AgentTokenRefusal(503, "temporarily_unavailable", "Could not reach the Admetos issuer");
  }

  if (!isAgentToken(payload as { sub?: unknown; org?: unknown })) {
    refuse("This is a person's token. /api/mcp accepts agent tokens and Poggle access tokens only.");
  }
  if (typeof payload.exp !== "number" || typeof payload.iat !== "number" || payload.exp - payload.iat > AGENT_TOKEN_TTL_SECONDS) {
    refuse("Agent token lifetime out of bounds");
  }
  if (Array.isArray(payload.aud) && payload.aud.length !== 1) {
    refuse("An agent token names exactly one audience");
  }
  const agent = (payload as { agent?: { id?: unknown; name?: unknown } }).agent;
  const org = (payload as { org?: { id?: unknown; role?: unknown } }).org;
  const scope = (payload as { scope?: unknown }).scope;
  if (
    !agent ||
    typeof agent.id !== "string" ||
    !AGENT_ID.test(agent.id) ||
    typeof agent.name !== "string" ||
    !agent.name.trim() ||
    agent.name.length > 200 ||
    payload.sub !== `${AGENT_SUBJECT_PREFIX}${agent.id}` ||
    !org ||
    typeof org.id !== "string" ||
    !org.id ||
    org.role !== AGENT_ROLE ||
    typeof payload.jti !== "string" ||
    payload.jti.length < 8 ||
    typeof scope !== "string" ||
    "act" in payload ||
    "sid" in payload
  ) {
    refuse("Not an agent token");
  }

  const granted = new Set(scope.split(/\s+/));
  const scopes = ADMETOS_AGENT_SCOPES.filter((s) => granted.has(s));
  if (scopes.length === 0) {
    throw new AgentTokenRefusal(403, "insufficient_scope", `The agent token grants none of ${ADMETOS_AGENT_SCOPES.join(", ")}`);
  }
  return { orgId: org.id, agent: { id: agent.id, name: agent.name.trim() }, scopes, expiresAt: payload.exp * 1000 };
}

/**
 * The Poggle workspaces an org's agents may use: those owned by someone who
 * signed in with Admetos in that org as its owner or admin. Members' personal
 * workspaces are never reachable by an org agent.
 */
export type WorkspacesForOrg = (orgId: string) => Promise<Array<{ workspaceId: string; ownerId: string }>>;

/**
 * Whether Admetos said access through this org, or by this agent, has ended
 * (src/lib/admetos/inbound.ts): the org uninstalled Poggle or was deleted, or
 * the agent was revoked, deleted or stopped in Govern. A token Accounts signed
 * before that is still valid for up to five minutes; this refuses it.
 */
export type StoppedFor = (orgId: string, agentId?: string) => Promise<"org_ended" | "agent_blocked" | null>;

const STOPPED_MESSAGE = {
  org_ended: "Poggle is no longer installed in this Admetos org",
  agent_blocked: "This agent was stopped in Admetos",
} as const;

/** Refuse a token whose org or agent Admetos stopped. Lookup failures are the caller's 503. */
export async function refuseIfStopped(stopped: StoppedFor | undefined, orgId: string, agentId?: string): Promise<void> {
  const reason = stopped ? await stopped(orgId, agentId) : null;
  if (reason) throw new AgentTokenRefusal(403, reason, STOPPED_MESSAGE[reason]);
}

export type AgentMcpContext = {
  userId: string;
  workspaceId: string;
  clientId: string;
  scope: OAuthScope[];
  role: "member";
};

/**
 * Verify, then resolve to the MCP call context. The agent acts in the one
 * workspace its org governs, as a member (never an admin), attributed to the
 * client id `admetos:<agent id>` so its writes are traceable and share the
 * per-client write budget.
 */
export async function admitAgentToken(
  token: string,
  deps: { jwks: JWTVerifyGetKey; issuer: string; workspacesForOrg: WorkspacesForOrg; stopped?: StoppedFor },
): Promise<AgentMcpContext> {
  const claims = await verifyAgentToken(token, deps);
  let candidates: Array<{ workspaceId: string; ownerId: string }>;
  try {
    await refuseIfStopped(deps.stopped, claims.orgId, claims.agent.id);
    candidates = await deps.workspacesForOrg(claims.orgId);
  } catch (err) {
    if (err instanceof AgentTokenRefusal) throw err;
    throw new AgentTokenRefusal(503, "temporarily_unavailable", "Could not look up the workspace");
  }
  if (candidates.length === 0) {
    throw new AgentTokenRefusal(403, "no_workspace", "No Poggle workspace belongs to this Admetos org");
  }
  if (candidates.length > 1) {
    throw new AgentTokenRefusal(403, "ambiguous_workspace", "More than one Poggle workspace belongs to this Admetos org");
  }
  const [only] = candidates;
  return {
    userId: only!.ownerId,
    workspaceId: only!.workspaceId,
    clientId: `admetos:${claims.agent.id}`,
    scope: poggleScopesFor(claims.scopes),
    role: "member",
  };
}

export function refusalHeaders(refusal: AgentTokenRefusal): Record<string, string> {
  if (refusal.status === 401 || refusal.code === "insufficient_scope") {
    return {
      "WWW-Authenticate": `Bearer error="${refusal.code}", error_description="${refusal.message.replace(/["\\]/g, "")}"`,
    };
  }
  return {};
}
