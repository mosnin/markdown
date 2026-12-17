import type { NextRequest } from "next/server";
import { withApiHandler } from "@/server/api/with_api_handler";
import { apiOk, E_BAD_REQUEST } from "@/lib/api/response";
import { evalApiActor } from "@/server/auth/eval_api_auth";
import { record, inspect } from "@/server/services/assurance";

export const POST = withApiHandler(async (request: NextRequest) => {
  const auth = await evalApiActor(request, "assurance:write");
  if (!auth.ok) return auth.response;
  const target = request.headers.get("X-Poggle-Workspace");
  if (target !== null && target !== auth.actor.workspaceId)
    return E_BAD_REQUEST("Workspace mismatch.");
  try {
    return apiOk(await record(auth.actor, await request.json()));
  } catch {
    return E_BAD_REQUEST(
      "Checkpoint refused. Check the current sequence, evidence and caller.",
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
  try {
    return apiOk(
      await inspect(
        auth.actor.workspaceId,
        p.get("run") ?? "",
        Number(p.get("before") ?? 2147483647),
      ),
    );
  } catch {
    return E_BAD_REQUEST("Cannot read this run.");
  }
});
