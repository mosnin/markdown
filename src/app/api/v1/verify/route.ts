import { type NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk, E_BAD_REQUEST } from "@/lib/api/response";
import { createAdminClient } from "@/lib/supabase/admin";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { verify } from "@/server/services/eval_service";

/**
 * POST /api/v1/verify
 *
 * The gate. Body: { urn, suite, output? , outputs? }. Answers pass, hold or
 * fail with evidence per case, and records the run.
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
  return apiOk(await verify(createAdminClient(), auth.actor, body));
});
