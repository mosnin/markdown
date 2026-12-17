import type { NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiError, apiOk, E_BAD_REQUEST, E_NOT_FOUND } from "@/lib/api/response";
import { ZodError } from "zod";
import { filter, RecordConflict } from "@/lib/records";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { append, history } from "@/server/services/records";

export const POST = withApiHandler(async (request: NextRequest) => {
  const auth = await evalApiActor(request, "records:write");
  if (!auth.ok) return auth.response;
  const target = request.headers.get("X-Poggle-Workspace");
  if (target !== null && target !== auth.actor.workspaceId)
    return E_BAD_REQUEST("Workspace mismatch.");
  if (!auth.actor.userId) return apiError("unauthorized", "Sign in first.", 401);
  try {
    return apiOk(await append(auth.actor, await request.json()));
  } catch (error) {
    if (error instanceof RecordConflict)
      return apiError("record_conflict", "Read the latest revision and compare the original request.", 409);
    if (error instanceof SyntaxError || error instanceof ZodError)
      return E_BAD_REQUEST("Invalid record. Check the fields and JSON.");
    return apiError("save_unconfirmed", "Retry the identical request to confirm the save.", 503);
  }
});
export const GET = withApiHandler(async (request: NextRequest) => {
  const auth = await evalApiActor(request, "records:read");
  if (!auth.ok) return auth.response;
  const target = request.headers.get("X-Poggle-Workspace");
  if (target !== null && target !== auth.actor.workspaceId)
    return E_BAD_REQUEST("Workspace mismatch.");
  const p = request.nextUrl.searchParams;
  if (p.get("workspace") === "identity" && p.size === 1)
    return apiOk({workspace: auth.actor.workspaceId});
  const query = Object.fromEntries(p);
  const parsed = filter.safeParse(query);
  if (p.size !== Object.keys(query).length || !parsed.success)
    return E_BAD_REQUEST("Invalid or repeated record filter.");
  try {
    const rows = await history(auth.actor.workspaceId, parsed.data);
    if (parsed.data.revision && !rows.length)
      return E_NOT_FOUND("Record revision not found.");
    return apiOk(rows);
  } catch {
    return apiError("records_unavailable", "Cannot read records. Try again.", 503);
  }
});
