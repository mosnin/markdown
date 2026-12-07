import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { admetosConfig } from "@/lib/admetos/config";
import { discover, remoteJwks } from "@/lib/admetos/oidc";
import {
  AgentTokenRefusal,
  admitAgentToken,
  type AgentMcpContext,
  type WorkspacesForOrg,
} from "@/lib/admetos/agent_token";

/**
 * The /api/mcp side of Admetos agent tokens: the live issuer and the
 * org -> workspace lookup against the database. The rules live in
 * src/lib/admetos/agent_token.ts.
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

export async function resolveAdmetosAgent(
  token: string,
): Promise<{ ok: true; ctx: AgentMcpContext } | { ok: false; status: number; error: string }> {
  const config = admetosConfig();
  if (!config) {
    return { ok: false, status: 401, error: "This deployment does not accept Admetos agent tokens" };
  }
  try {
    const discovery = await discover(config.issuer);
    const ctx = await admitAgentToken(token, {
      jwks: remoteJwks(discovery.jwks_uri),
      issuer: discovery.issuer,
      workspacesForOrg: workspacesForOrgFrom(createAdminClient()),
    });
    return { ok: true, ctx };
  } catch (err) {
    if (err instanceof AgentTokenRefusal) return { ok: false, status: err.status, error: err.message };
    return { ok: false, status: 503, error: "Could not reach the Admetos issuer" };
  }
}
