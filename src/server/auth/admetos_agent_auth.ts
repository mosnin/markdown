import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { admetosConfig } from "@/lib/admetos/config";
import { discover, remoteJwks } from "@/lib/admetos/oidc";
import {
  AgentTokenRefusal,
  admitAgentToken,
  type AgentMcpContext,
  type StoppedFor,
  type WorkspacesForOrg,
} from "@/lib/admetos/agent_token";
import {
  admetosTokenKind,
  admitPersonToken,
  type AccountForSubject,
  type MembershipMarkFor,
  type PersonMcpContext,
  type RoleInWorkspace,
} from "@/lib/admetos/person_token";
import { getWorkspaceRole } from "@/server/repositories/workspace_membership_repository";

/**
 * The /api/mcp side of Admetos tokens, agents' and people's: the live issuer
 * and the lookups against the database. The rules live in
 * src/lib/admetos/agent_token.ts and src/lib/admetos/person_token.ts.
 */

export function workspacesForOrgFrom(admin: SupabaseClient): WorkspacesForOrg {
  return async (orgId) => {
    const { data: identities, error } = await admin
      .from("admetos_identities")
      .select("user_id")
      .eq("org_id", orgId)
      .in("org_role", ["owner", "admin"]);
    if (error) throw new Error(error.message);
    const ownerIds = (identities ?? []).map((r: { user_id: string }) => r.user_id);
    if (ownerIds.length === 0) return [];
    const { data: workspaces, error: wsError } = await admin
      .from("workspaces")
      .select("id, owner_id")
      .in("owner_id", ownerIds);
    if (wsError) throw new Error(wsError.message);
    return (workspaces ?? []).map((w: { id: string; owner_id: string }) => ({
      workspaceId: w.id,
      ownerId: w.owner_id,
    }));
  };
}

/** The Poggle account linked to an Admetos subject at sign-in, and whether it is suspended. */
export function accountForSubjectFrom(admin: SupabaseClient): AccountForSubject {
  return async (issuer, subject) => {
    const { data, error } = await admin
      .from("admetos_identities")
      .select("user_id, erased_at")
      .eq("issuer", issuer)
      .eq("subject", subject)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    const userId = (data as { user_id: string }).user_id;
    if ((data as { erased_at: string | null }).erased_at) return { userId, suspended: true, erased: true };
    const { data: user, error: userError } = await admin.auth.admin.getUserById(userId);
    if (userError || !user.user) throw new Error(userError?.message ?? "user lookup failed");
    const until = (user.user as { banned_until?: string | null }).banned_until;
    return { userId, suspended: !!until && Date.parse(until) > Date.now() };
  };
}

/** The newest membership version applied for the person in the org, from admetos_membership_marks. */
export function membershipMarkFrom(admin: SupabaseClient): MembershipMarkFor {
  return async (issuer, orgId, subject) => {
    const { data, error } = await admin
      .from("admetos_membership_marks")
      .select("version")
      .eq("issuer", issuer)
      .eq("org_id", orgId)
      .eq("subject", subject)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? Number((data as { version: number | string }).version) : undefined;
  };
}

/** An org Admetos ended (uninstall, deletion), or an agent it stopped, from the lifecycle events' rows. */
export function stoppedFrom(admin: SupabaseClient): StoppedFor {
  return async (orgId, agentId) => {
    const { data: end, error } = await admin.from("admetos_org_ends").select("reason").eq("org_id", orgId).maybeSingle();
    if (error) throw new Error(error.message);
    if (end) return "org_ended";
    if (!agentId) return null;
    const { data: block, error: blockError } = await admin
      .from("admetos_agent_blocks")
      .select("reason")
      .eq("org_id", orgId)
      .eq("agent_id", agentId)
      .maybeSingle();
    if (blockError) throw new Error(blockError.message);
    return block ? "agent_blocked" : null;
  };
}

export function roleInWorkspaceFrom(admin: SupabaseClient): RoleInWorkspace {
  return (workspaceId, userId) => getWorkspaceRole(admin, workspaceId, userId);
}

/**
 * An Admetos access token on /api/mcp: an agent's (ADR 0011) or a person's
 * (through the org's MCP gateway or their own MCP client). Off unless Sign in
 * with Admetos is configured.
 */
export async function resolveAdmetosBearer(
  token: string,
): Promise<{ ok: true; ctx: AgentMcpContext | PersonMcpContext } | { ok: false; status: number; error: string }> {
  const config = admetosConfig();
  if (!config) {
    return { ok: false, status: 401, error: "This deployment does not accept Admetos tokens" };
  }
  try {
    const discovery = await discover(config.issuer);
    const admin = createAdminClient();
    const jwks = remoteJwks(discovery.jwks_uri);
    const workspacesForOrg = workspacesForOrgFrom(admin);
    const stopped = stoppedFrom(admin);
    const ctx =
      admetosTokenKind(token) === "agent"
        ? await admitAgentToken(token, { jwks, issuer: discovery.issuer, workspacesForOrg, stopped })
        : await admitPersonToken(token, {
            jwks,
            // Accounts verified the subject; Poggle keys identities by the configured issuer.
            issuer: discovery.issuer,
            accountForSubject: (_issuer, subject) => accountForSubjectFrom(admin)(config.issuer, subject),
            workspacesForOrg,
            roleInWorkspace: roleInWorkspaceFrom(admin),
            stopped,
            membershipMark: (_issuer, orgId, subject) => membershipMarkFrom(admin)(config.issuer, orgId, subject),
          });
    return { ok: true, ctx };
  } catch (err) {
    if (err instanceof AgentTokenRefusal) return { ok: false, status: err.status, error: err.message };
    return { ok: false, status: 503, error: "Could not reach the Admetos issuer" };
  }
}
