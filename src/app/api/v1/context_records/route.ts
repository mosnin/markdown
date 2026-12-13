import { type NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk, E_BAD_REQUEST } from "@/lib/api/response";
import { createAdminClient } from "@/lib/supabase/admin";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { recordContext, scheduleDriftCheck } from "@/server/services/context_ledger_service";

/**
 * POST /api/v1/context_records
 *
 * The context ledger: what an agent believed when it decided. Body: { agent?,
 * run?, decision?, subject?, decided_at?, beliefs: [{ kind, ref, hash | content,
 * excerpt?, urn?, observed_at?, facts? }] }. Content is hashed and never kept.
 *
 * Auth: OAuth access token with `evals:write`, and a role that may write.
 */
export const POST = withApiHandler(async (request: NextRequest) => {
  const auth = await evalApiActor(request, "evals:write");
  if (!auth.ok) return auth.response;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return E_BAD_REQUEST("Request body must be valid JSON");
  }
  return apiOk(await recordContext(createAdminClient(), auth.actor, body, { schedule: scheduleDriftCheck }));
});
