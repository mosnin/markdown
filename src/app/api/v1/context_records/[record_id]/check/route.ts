import { type NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk } from "@/lib/api/response";
import { createAdminClient } from "@/lib/supabase/admin";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { checkDrift } from "@/server/services/context_ledger_service";

/** POST /api/v1/context_records/:record_id/check  compare the beliefs with the Graph now (`evals:write`). */
export const POST = withApiHandler(
  async (request: NextRequest, ctx: { params: Promise<{ record_id: string }> }) => {
    const auth = await evalApiActor(request, "evals:write");
    if (!auth.ok) return auth.response;
    const { record_id } = await ctx.params;
    return apiOk(await checkDrift(createAdminClient(), auth.actor, record_id));
  },
);
