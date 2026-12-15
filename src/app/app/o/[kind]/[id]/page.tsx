import { notFound, redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { createAdminClient } from "@/lib/supabase/admin";
import { isPoggleKind } from "@/lib/admetos/objects";
import { PageHeader } from "@/components/ui/page-header";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where a Poggle record's Admetos URL lands
 * (`https://poggle.xyz/app/o/<kind>/<id>`, declared in the manifest).
 *
 * A session and its log live on their project's page, so those redirect
 * there; a verification opens its run, a context record its drift view and
 * a state check its result. A note has no page of its own in the
 * app, so it is shown here, read only. Everything is checked against the
 * signed-in workspace: a record from another workspace, a trashed note and an
 * id that does not exist all answer the same not found, because existence is
 * information.
 */
export default async function ObjectPage({
  params,
}: {
  params: Promise<{ kind: string; id: string }>;
}) {
  const { kind, id } = await params;
  if (!isPoggleKind(kind) || !UUID.test(id)) notFound();

  const ctx = await requireAuthenticatedUser();
  const admin = createAdminClient();
  const workspaceId = ctx.workspace.id;

  if (kind === "revision") {
    const {data} = await admin.from("record_notices")
      .select("stream,origin,seq").eq("workspace_id",workspaceId).eq("id",id).maybeSingle();
    if (!data) notFound();
    const target = data.origin === "custom" ? "records?id=" : "assurance?run=";
    redirect(`/app/${target}${data.stream}&before=${data.seq + 1}`);
  }

  if (kind === "session" || kind === "log_entry") {
    let sessionId = id;
    if (kind === "log_entry") {
      const { data: entry } = await admin
        .from("session_events")
        .select("session_id, workspace_id")
        .eq("id", id)
        .maybeSingle();
      if (!entry || entry.workspace_id !== workspaceId) notFound();
      sessionId = entry.session_id as string;
    }
    const { data: session } = await admin
      .from("agent_sessions")
      .select("workspace_id, projects!inner(slug)")
      .eq("id", sessionId)
      .maybeSingle();
    if (!session || session.workspace_id !== workspaceId) notFound();
    const project = Array.isArray(session.projects) ? session.projects[0] : session.projects;
    const slug = (project as { slug?: string } | undefined)?.slug;
    if (!slug) notFound();
    redirect(`/app/projects/${encodeURIComponent(slug)}`);
  }

  if (kind === "verification") {
    const { data: run } = await admin.from("eval_runs").select("workspace_id").eq("id", id).maybeSingle();
    if (!run || run.workspace_id !== workspaceId) notFound();
    redirect(`/app/evals/runs/${id}`);
  }

  if (kind === "context_record") {
    const { data: rec } = await admin.from("context_records").select("workspace_id").eq("id", id).maybeSingle();
    if (!rec || rec.workspace_id !== workspaceId) notFound();
    redirect(`/app/drift/records/${id}`);
  }

  if (kind === "state_check") {
    const { data: check } = await admin.from("state_checks").select("workspace_id").eq("id", id).maybeSingle();
    if (!check || check.workspace_id !== workspaceId) notFound();
    redirect(`/app/checks/${id}`);
  }

  const { data: note } = await admin
    .from("notes")
    .select("title, markdown_content, status, updated_at, boxes!inner(workspace_id)")
    .eq("id", id)
    .maybeSingle();
  const box = note ? (Array.isArray(note.boxes) ? note.boxes[0] : note.boxes) : null;
  if (!note || note.status === "trashed" || (box as { workspace_id?: string } | null)?.workspace_id !== workspaceId) {
    notFound();
  }

  return (
    <>
      <Topbar breadcrumb={<Breadcrumb segments={[{ label: "Notes" }, { label: note.title as string }]} />} />
      <div className="mx-auto flex w-full max-w-[760px] flex-col px-6 pb-16">
        <PageHeader size="display" title={note.title as string} />
        <article className="t-body whitespace-pre-wrap break-words text-ink-2">
          {note.markdown_content as string}
        </article>
      </div>
    </>
  );
}
