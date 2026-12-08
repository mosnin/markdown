import { type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveRelayAuth } from "@/server/auth/relay_auth";
import { withApiHandler } from "@/server/api/with_api_handler";
import {
  apiOk,
  E_BAD_REQUEST,
  E_INSUFFICIENT_SCOPE,
  E_NOT_FOUND,
  E_UNAUTHORIZED,
} from "@/lib/api/response";
import {
  getProjectBySlug,
  toProjectSlug,
} from "@/server/repositories/project_repository";
import { loadFileNotes } from "@/server/services/file_notes_service";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/relay/file_notes?project=<slug>&session_id=<asking session>
 *
 * What earlier sessions logged against each file in the project: decisions,
 * blockers, questions and notes, at most three per path, newest first.
 *
 * The hook fetches this once at session start (and again on its periodic
 * check-in) and answers "anything I should know about this file?" from its own
 * copy, so reading a file never waits on the network.
 *
 * Query parameters:
 *   project    required. Repo URL, directory name, or slug.
 *   session_id optional. The asking session, left out of its own notes.
 *
 * Auth: relay key, or OAuth token with `relay:read`. Only projects in the
 * caller's workspace are visible; any other slug is a 404.
 */
export const GET = withApiHandler(async (request: NextRequest) => {
  const ctx = await resolveRelayAuth(request);
  if (!ctx) return E_UNAUTHORIZED();
  if (!ctx.canRead) return E_INSUFFICIENT_SCOPE("relay:read");

  const url = new URL(request.url);

  const projectRaw = url.searchParams.get("project");
  if (!projectRaw) return E_BAD_REQUEST("project query parameter is required");

  const slug = toProjectSlug(projectRaw);
  if (!slug) return E_BAD_REQUEST("project is not a usable identifier");

  const admin = createAdminClient();
  const project = await getProjectBySlug(admin, ctx.workspaceId, slug);
  if (!project) {
    return E_NOT_FOUND(
      `No project '${slug}' in this workspace. Nothing has been logged for it yet.`
    );
  }

  const paths = await loadFileNotes(admin, project.id, {
    excludeSessionId: url.searchParams.get("session_id"),
  });

  return apiOk({
    project: { id: project.id, slug: project.slug },
    generated_at: new Date().toISOString(),
    paths,
  });
});
