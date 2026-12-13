import { type NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk } from "@/lib/api/response";
import { createAdminClient } from "@/lib/supabase/admin";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { getRecordDetail } from "@/server/services/context_ledger_service";

/** GET /api/v1/context_records/:record_id  one record, its beliefs and their drift (`evals:read`). */
export const GET = withApiHandler(
  async (request: NextRequest, ctx: { params: Promise<{ record_id: string }> }) => {
    const auth = await evalApiActor(request, "evals:read");
    if (!auth.ok) return auth.response;
    const { record_id } = await ctx.params;
    const { record, items } = await getRecordDetail(createAdminClient(), auth.actor, record_id);
    return apiOk({ record, beliefs: items });
  },
);
