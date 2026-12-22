import { prismaDatabase, isPrismaVerificationEnabled } from "@/server/prisma-postgres/db";
import { evaluationApi } from "@/server/prisma-postgres/evaluation-api";
import { type NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk } from "@/lib/api/response";
import { createAdminClient } from "@/lib/supabase/admin";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { getRunDetail } from "@/server/services/eval_service";

/** GET /api/v1/verifications/:run_id  one run and its evidence (`evals:read`). */
export const GET = withApiHandler(
  async (request: NextRequest, ctx: { params: Promise<{ run_id: string }> }) => {
    const { run_id } = await ctx.params;
    if (isPrismaVerificationEnabled()) return evaluationApi(prismaDatabase(),request,false,run_id);
    const auth = await evalApiActor(request, "evals:read");
    if (!auth.ok) return auth.response;
    const { run, suite, results } = await getRunDetail(createAdminClient(), auth.actor, run_id);
    return apiOk({
      run,
      suite: { id: suite.id, slug: suite.slug, name: suite.name },
      evidence: results,
    });
  },
);
