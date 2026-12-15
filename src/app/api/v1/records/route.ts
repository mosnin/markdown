import type { NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk, E_BAD_REQUEST } from "@/lib/api/response";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { append, history } from "@/server/services/records";

export const POST = withApiHandler(async (request: NextRequest) => {
  const auth = await evalApiActor(request, "records:write");
  if (!auth.ok) return auth.response;
  const target = request.headers.get("X-Poggle-Workspace");
  if (target !== null && target !== auth.actor.workspaceId)
    return E_BAD_REQUEST("Workspace mismatch.");
  try {
    return apiOk(await append(auth.actor, await request.json()));
  } catch {
    return E_BAD_REQUEST(
      "Record refused. Check the current sequence, evidence and caller.",
    );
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
  try {
    return apiOk(await history(auth.actor.workspaceId, Object.fromEntries(p)));
  } catch {
    return E_BAD_REQUEST("Cannot read these records.");
  }
});
