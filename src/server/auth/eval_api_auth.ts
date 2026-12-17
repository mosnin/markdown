import { resolveMcpRequestAuth, requireScope, requireWrite } from "@/server/auth/mcp_auth_adapter";
import { E_FORBIDDEN_ROLE, E_INSUFFICIENT_SCOPE, E_UNAUTHORIZED } from "@/lib/api/response";
import type { EvalActor } from "@/server/services/eval_service";

/**
 * The caller of an /api/v1 eval route, or the response that refuses it.
 * OAuth tokens only: a legacy workspace key carries no scopes, so it cannot
 * be told apart from a key that was never meant to run the gate.
 */
export async function evalApiActor(
  request: Request,
  need: "records:read" | "records:write" | "assurance:write" | "evals:read" | "evals:write",
): Promise<{ ok: true; actor: EvalActor } | { ok: false; response: Response }> {
  const ctx = await resolveMcpRequestAuth(request);
  if (!ctx || ctx.source !== "oauth") return { ok: false, response: E_UNAUTHORIZED() };
  if (!requireScope(ctx, need)) return { ok: false, response: E_INSUFFICIENT_SCOPE(need) };
  if (need.endsWith(":write") && !requireWrite(ctx)) return { ok: false, response: E_FORBIDDEN_ROLE() };
  return { ok: true, actor: { workspaceId: ctx.workspaceId, userId: ctx.userId, clientId: ctx.clientId } };
}
