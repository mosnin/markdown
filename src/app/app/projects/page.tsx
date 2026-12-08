import Link from "next/link";
import { Folder } from "@/components/jiggicons";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { createClient } from "@/lib/supabase/server";
import { listProjects } from "@/server/repositories/project_repository";
import { listActiveAgents } from "@/server/services/coordination_service";
import { createAdminClient } from "@/lib/supabase/admin";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { ListGroup, ListGroups } from "@/components/ui/list-group";

export const dynamic = "force-dynamic";

function relative(iso: string | null): string {
  if (!iso) return "never";
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (!Number.isFinite(minutes)) return "unknown";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * The registry: every repository agents have logged against.
 *
 * The live count is the column that matters — it is the difference between a
 * project somebody worked on once and one that two agents are inside right
 * now, and it is the reason to open one rather than another.
 */
export default async function ProjectsPage() {
  const ctx = await requireAuthenticatedUser();
  const supabase = await createClient();
  const projects = await listProjects(supabase, ctx.workspace.id);

  // The roster read demotes sessions that have gone quiet, so counts here are
  // honest rather than showing a capped agent as live forever.
  const admin = createAdminClient();
  const rosters = await Promise.all(
    projects.map(async (project) => ({
      id: project.id,
      agents: await listActiveAgents(admin, project.id).catch(() => []),
    })),
  );
  const liveByProject = new Map(
    rosters.map((r) => [r.id, r.agents.filter((a) => a.status === "active").length]),
  );

  return (
    <>
      <Topbar breadcrumb={<Breadcrumb segments={[{ label: "Projects" }]} />} />

      <div className="mx-auto flex w-full max-w-[1100px] flex-col px-6 pb-16">
        <PageHeader
          size="display"
          title="Projects"
          description="Every repository your agents have logged against. Open one to see who is working on it and what they have done."
        />

        {projects.length === 0 ? (
          <EmptyState
            icon={Folder}
            title="No projects yet"
            body="A project appears the first time an agent logs an event against a repository. Install the hooks with poggle init and start an agent."
          />
        ) : (
          <ListGroups className="mt-2">
            {[
              {
                id: "live",
                title: "Live",
                rows: projects.filter((p) => (liveByProject.get(p.id) ?? 0) > 0),
              },
              {
                id: "quiet",
                title: "Quiet",
                rows: projects.filter((p) => (liveByProject.get(p.id) ?? 0) === 0),
              },
            ]
              .filter((group) => group.rows.length > 0)
              .map((group) => (
                <ListGroup
                  key={group.id}
                  id={group.id}
                  title={group.title}
                  count={group.rows.length}
                  countLabel={group.rows.length === 1 ? "project" : "projects"}
                >
                  <ul className="flex flex-col">
                    {group.rows.map((project) => {
                      const live = liveByProject.get(project.id) ?? 0;
                      return (
                        <li key={project.id}>
                          <Link
                            href={`/app/projects/${project.slug}`}
                            className="focus-ring-canvas -mx-3 flex min-h-10 items-center gap-4 rounded-8 px-3 outline-none transition-colors duration-[var(--dur-1)] hover:bg-state-hover"
                          >
                            <span className="flex min-w-0 flex-1 items-baseline gap-3">
                              <span className="t-body-medium truncate text-ink">
                                {project.name}
                              </span>
                              <span className="t-caption hidden min-w-0 truncate text-ink-3 sm:inline">
                                {project.slug}
                              </span>
                            </span>
                            {live > 0 ? (
                              <span className="t-mono-micro shrink-0 rounded-full border border-hairline px-2 py-0.5 text-positive-text">
                                {live} live
                              </span>
                            ) : null}
                            <span className="t-mono-micro hidden shrink-0 text-ink-2 sm:inline">
                              {project.session_count} session
                              {project.session_count === 1 ? "" : "s"}
                            </span>
                            <span className="t-caption shrink-0 text-right text-ink-4">
                              {relative(project.last_active_at)}
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </ListGroup>
              ))}
          </ListGroups>
        )}
      </div>
    </>
  );
}
