import { prismaDatabase, isPrismaVerificationEnabled } from "@/server/prisma-postgres/db";
import { evaluationApi } from "@/server/prisma-postgres/evaluation-api";
import { type NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk, E_BAD_REQUEST } from "@/lib/api/response";
import { createAdminClient } from "@/lib/supabase/admin";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { createSuite, listSuites } from "@/server/services/eval_service";

// Native publication and discovery use separate credentials. See docs/prisma-postgres.md.
export const GET = withApiHandler(async (request: NextRequest) => {
  if (isPrismaVerificationEnabled()) return evaluationApi(prismaDatabase(), request, true);
  const auth = await evalApiActor(request, "evals:read");
  if (!auth.ok) return auth.response;
  const suites = await listSuites(createAdminClient(), auth.actor);
  return apiOk({ suites });
});

export const POST = withApiHandler(async (request: NextRequest) => {
  if (isPrismaVerificationEnabled()) return evaluationApi(prismaDatabase(), request, true);
  const auth = await evalApiActor(request, "evals:write");
  if (!auth.ok) return auth.response;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return E_BAD_REQUEST("Request body must be valid JSON");
  }
  const { suite, cases } = await createSuite(createAdminClient(), auth.actor, body);
  return apiOk({ suite, cases: cases.length }, 201);
});
