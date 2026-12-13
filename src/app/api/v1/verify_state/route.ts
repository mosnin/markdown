import { type NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk, E_BAD_REQUEST } from "@/lib/api/response";
import { createAdminClient } from "@/lib/supabase/admin";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { verifyState } from "@/server/services/context_ledger_service";

/**
 * POST /api/v1/verify_state
 *
 * The state verifier. Body: a claimed effect, { effect: "record_exists" |
 * "field_changed" | "record_deleted" | "message_sent" | "url_serves", ... },
 * with agent? and run?. Answers verified, refuted or unknown with evidence,
 * and records the check.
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
  return apiOk(await verifyState(createAdminClient(), auth.actor, body));
});
