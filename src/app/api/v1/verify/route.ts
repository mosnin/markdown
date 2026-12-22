import { prismaDatabase, isPrismaVerificationEnabled } from "@/server/prisma-postgres/db";
import { evaluationApi } from "@/server/prisma-postgres/evaluation-api";
import { type NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk, E_BAD_REQUEST } from "@/lib/api/response";
import { createAdminClient } from "@/lib/supabase/admin";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { verify } from "@/server/services/eval_service";

// Native verification requires a scoped pgl_ credential, workspace header,
// operation UUID and pinned suite and subject. See docs/prisma-postgres.md.
// Only explicit legacy mode accepts the original OAuth evaluation contract.
export const POST = withApiHandler(async (request: NextRequest) => {
  if (isPrismaVerificationEnabled()) return evaluationApi(prismaDatabase(), request, false);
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

export const GET = withApiHandler(async (request: NextRequest) => {
  if (!isPrismaVerificationEnabled()) return Response.json({error_code:"not_found"},{status:404});
  return evaluationApi(prismaDatabase(), request, false);
});
