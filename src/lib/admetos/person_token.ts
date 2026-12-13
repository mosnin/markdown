import { decodeJwt, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

import { OAUTH_SCOPES, roleCanGrant, type OAuthScope } from "@/server/services/oauth_scope_service";

import {
  ADMETOS_AGENT_SCOPES,
  AgentTokenRefusal,
  isAgentToken,
  refuseIfStopped,
  type StoppedFor,
  type WorkspacesForOrg,
} from "./agent_token";
import { ADMETOS_APP_ID, appAudience } from "./config";
import { membershipChangeApplies, readMembershipVersion } from "./membership";

/**
 * A person's Admetos access token on /api/mcp (specs/tokens.md, "Access
 * token"; specs/mcp-gateway.md, "Token exchange"). The org's MCP gateway calls
 * Poggle with a five-minute ES256 `at+jwt` for Poggle's audience that speaks
 * for the person who is using it, and any MCP client a person signed in at
 * Accounts can do the same. Poggle answers as that person: their Poggle
 * account, in the one workspace that belongs to the token's org, with their
 * live role there and no more.
 *
 * Pure like `agent_token.ts`: the key set, the account lookup, the workspace
 * lookup and the role lookup are injected.
 */

/** Person tokens reaching an app are minted for at most 300s (gateway exchange). */
const PERSON_TOKEN_TTL_SECONDS = 300;
const PERSON_ROLES = ["owner", "admin", "member"] as const;
type PersonRole = (typeof PERSON_ROLES)[number];

/** Audiences that are never Poggle's, whatever else the token names. */
const FOREIGN_AUDIENCES = ["urn:admetos:mcp", "urn:admetos:events"];

/**
 * What each Admetos scope lets a person do in Poggle. A person writes as
 * themselves, so write covers what Poggle's own consent screen offers a member:
 * proposing, generating where folders accept it, branches, and the relay. The
 * role they hold in the workspace then trims this list (`roleCanGrant`), and
 * the role gate on every write tool still applies.
 */
const PERSON_SCOPES_FOR: Record<(typeof ADMETOS_AGENT_SCOPES)[number], OAuthScope[]> = {
  "context:read": ["context:read", "context:search", "context:bundles", "relay:read", "evals:read"],
  "context:write": ["context:propose", "context:generate", "context:branch", "relay:write", "evals:write"],
};

export type WorkspaceRole = "owner" | "admin" | "member" | "viewer";

export function personScopesFor(admetosScopes: readonly string[], role: WorkspaceRole): OAuthScope[] {
  const out = new Set<OAuthScope>();
  for (const s of ADMETOS_AGENT_SCOPES) {
    if (!admetosScopes.includes(s)) continue;
    for (const p of PERSON_SCOPES_FOR[s]) {
      const cap = OAUTH_SCOPES[p as keyof typeof OAUTH_SCOPES];
      if (cap && roleCanGrant(role, cap.minRole)) out.add(p);
    }
  }
  return [...out];
}

export type VerifiedPersonToken = {
  subject: string;
  clientId: string;
  orgId: string;
  orgRole: PersonRole;
  /** Accounts' stamp on the membership the token was issued under, when it has one. */
  membershipVersion?: number;
  scopes: string[];
  expiresAt: number;
};

function refuse(message: string): never {
  throw new AgentTokenRefusal(401, "invalid_token", message);
}

/**
 * ES256 against the issuer's keys, `iss`, Poggle's audience among the token's
 * audiences (a person's token may also name userinfo) and never the gateway's
 * or the bus's, `exp`, `typ: at+jwt`, a lifetime of at most five minutes, one
 * org in which the subject is a person (owner, admin or member, checked
 * positively), and a client id that is not the subject (a machine token).
 * A delegated token (`act`) is refused: Poggle has no rule yet for an agent
 * acting on a person's behalf, so it does not guess one.
 */
export async function verifyPersonToken(
  token: string,
  opts: { jwks: JWTVerifyGetKey; issuer: string; audience?: string },
): Promise<VerifiedPersonToken> {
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
      refuse(code === "ERR_JWT_EXPIRED" ? "The access token has expired" : "The access token did not verify");
    }
    throw new AgentTokenRefusal(503, "temporarily_unavailable", "Could not reach the Admetos issuer");
  }

  if (isAgentToken(payload as { sub?: unknown; org?: unknown })) refuse("This is an agent token");
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (aud.some((a) => typeof a === "string" && FOREIGN_AUDIENCES.includes(a))) {
    refuse("This token is for another Admetos service");
  }
  if (typeof payload.exp !== "number" || typeof payload.iat !== "number" || payload.exp - payload.iat > PERSON_TOKEN_TTL_SECONDS) {
    refuse("Access token lifetime out of bounds");
  }
  if ("act" in payload) refuse("Delegated tokens are not accepted");

  const org = (payload as { org?: { id?: unknown; role?: unknown; membershipVersion?: unknown } }).org;
  const clientId = (payload as { client_id?: unknown }).client_id;
  const scope = (payload as { scope?: unknown }).scope;
  if (
    typeof payload.sub !== "string" ||
    !payload.sub ||
    payload.sub.length > 200 ||
    !org ||
    typeof org.id !== "string" ||
    !org.id ||
    !(PERSON_ROLES as readonly unknown[]).includes(org.role) ||
    typeof clientId !== "string" ||
    !clientId ||
    clientId === payload.sub ||
    typeof scope !== "string"
  ) {
    refuse("Not a person's access token");
  }

  const granted = new Set(scope.split(/\s+/));
  const scopes = ADMETOS_AGENT_SCOPES.filter((s) => granted.has(s));
  if (scopes.length === 0) {
    throw new AgentTokenRefusal(403, "insufficient_scope", `The access token grants none of ${ADMETOS_AGENT_SCOPES.join(", ")}`);
  }
  return {
    subject: payload.sub,
    clientId,
    orgId: org.id,
    orgRole: org.role as PersonRole,
    ...(readMembershipVersion(org.membershipVersion) === undefined
      ? {}
      : { membershipVersion: readMembershipVersion(org.membershipVersion) }),
    scopes,
    expiresAt: payload.exp * 1000,
  };
}

/** The Poggle account an Admetos subject signed in as, or null when they never have. */
export type AccountForSubject = (
  issuer: string,
  subject: string,
) => Promise<{ userId: string; suspended: boolean; erased?: boolean } | null>;
/** The newest membership version applied for (issuer, org, subject), or undefined when none has been. */
export type MembershipMarkFor = (issuer: string, orgId: string, subject: string) => Promise<number | undefined>;
/** The person's live role in a workspace, or null when they are not a member. */
export type RoleInWorkspace = (workspaceId: string, userId: string) => Promise<WorkspaceRole | null>;

export type PersonMcpContext = {
  userId: string;
  workspaceId: string;
  clientId: string;
  scope: OAuthScope[];
  role: WorkspaceRole;
};

/**
 * Verify, then resolve to the MCP call context: the person's own account (they
 * must have signed in to Poggle with Admetos once, which is what links the
 * subject), in the one workspace of the token's org where they hold a role,
 * with that role and the scopes it allows.
 */
export async function admitPersonToken(
  token: string,
  deps: {
    jwks: JWTVerifyGetKey;
    issuer: string;
    accountForSubject: AccountForSubject;
    workspacesForOrg: WorkspacesForOrg;
    roleInWorkspace: RoleInWorkspace;
    stopped?: StoppedFor;
    membershipMark?: MembershipMarkFor;
  },
): Promise<PersonMcpContext> {
  const claims = await verifyPersonToken(token, deps);
  let account: Awaited<ReturnType<AccountForSubject>>;
  let reachable: Array<{ workspaceId: string; role: WorkspaceRole }>;
  try {
    await refuseIfStopped(deps.stopped, claims.orgId);
    // Read only: a token never moves the mark, but one issued before a newer
    // membership change is refused.
    if (deps.membershipMark) {
      const mark = await deps.membershipMark(deps.issuer, claims.orgId, claims.subject);
      if (!membershipChangeApplies(mark, claims.membershipVersion)) {
        throw new AgentTokenRefusal(403, "stale_membership", "This token was issued before a newer membership change");
      }
    }
    account = await deps.accountForSubject(deps.issuer, claims.subject);
    if (account?.erased) throw new AgentTokenRefusal(403, "account_erased", "This Admetos account was deleted");
    if (!account) {
      throw new AgentTokenRefusal(403, "not_linked", "Sign in to Poggle with Admetos once before connecting");
    }
    if (account.suspended) throw new AgentTokenRefusal(403, "account_suspended", "This account is suspended");
    const candidates = await deps.workspacesForOrg(claims.orgId);
    reachable = [];
    for (const c of candidates) {
      const role = await deps.roleInWorkspace(c.workspaceId, account.userId);
      if (role) reachable.push({ workspaceId: c.workspaceId, role });
    }
  } catch (err) {
    if (err instanceof AgentTokenRefusal) throw err;
    throw new AgentTokenRefusal(503, "temporarily_unavailable", "Could not look up the account");
  }
  if (reachable.length === 0) {
    throw new AgentTokenRefusal(403, "no_workspace", "You have no Poggle workspace in this Admetos org");
  }
  if (reachable.length > 1) {
    throw new AgentTokenRefusal(403, "ambiguous_workspace", "More than one Poggle workspace belongs to this Admetos org");
  }
  const [only] = reachable;
  return {
    userId: account.userId,
    workspaceId: only!.workspaceId,
    clientId: `admetos:${claims.clientId}`,
    scope: personScopesFor(claims.scopes, only!.role),
    role: only!.role,
  };
}

/** Which kind of Admetos token a bearer is, read before verification only to pick the verifier. */
export function admetosTokenKind(token: string): "agent" | "person" {
  try {
    return isAgentToken(decodeJwt(token) as { sub?: unknown; org?: unknown }) ? "agent" : "person";
  } catch {
    return "person";
  }
}

/**
 * The Admetos scope a tool needs, for `_meta["com.admetos/scopes"]` in
 * tools/list (specs/mcp-gateway.md): the gateway lists a tool only when the
 * downstream token carries it. A tool that needs any Poggle scope that only
 * `context:write` grants needs `context:write`.
 */
export function admetosScopeForTool(poggleScopes: readonly string[]): "context:read" | "context:write" {
  const writeOnly = new Set<string>(PERSON_SCOPES_FOR["context:write"]);
  return poggleScopes.some((s) => writeOnly.has(s)) ? "context:write" : "context:read";
}
