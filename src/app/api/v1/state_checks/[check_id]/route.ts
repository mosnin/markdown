import { type NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk } from "@/lib/api/response";
import { createAdminClient } from "@/lib/supabase/admin";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { getStateCheckDetail } from "@/server/services/context_ledger_service";
import { stateCheck } from "@/lib/verifier/effects";

/** GET /api/v1/state_checks/:check_id  one state check and its evidence (`evals:read`). */
export const GET = withApiHandler(
  async (request: NextRequest, ctx: { params: Promise<{ check_id: string }> }) => {
    const auth = await evalApiActor(request, "evals:read");
    if (!auth.ok) return auth.response;
    const { check_id } = await ctx.params;
    const c = await getStateCheckDetail(createAdminClient(), auth.actor, check_id);
    return apiOk({ check_id: c.id, effect: c.effect, subject: c.subject, claimed: c.claimed, ...stateCheck(c.result, c.evidence), at: c.created_at });
  },
);
