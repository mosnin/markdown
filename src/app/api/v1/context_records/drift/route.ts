import { type NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk } from "@/lib/api/response";
import { createAdminClient } from "@/lib/supabase/admin";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { driftReport } from "@/server/services/context_ledger_service";

/** GET /api/v1/context_records/drift?agent=&run=  drift per agent and per run (`evals:read`). */
export const GET = withApiHandler(async (request: NextRequest) => {
  const auth = await evalApiActor(request, "evals:read");
  if (!auth.ok) return auth.response;
  const q = new URL(request.url).searchParams;
  const report = await driftReport(createAdminClient(), auth.actor, {
    agent: q.get("agent") ?? undefined,
    run: q.get("run") ?? undefined,
  });
  return apiOk({ agents: report.agents.slice(0, 100), runs: report.runs.slice(0, 100) });
});
