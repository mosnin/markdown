import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { createAdminClient } from "@/lib/supabase/admin";
import { driftReport } from "@/server/services/context_ledger_service";
import { ValidationError } from "@/server/domain/errors";
import { PageHeader } from "@/components/ui/page-header";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { relative } from "@/components/evals/verdict";
import { DriftStatusWord } from "@/components/evals/drift";

export const dynamic = "force-dynamic";

/** One agent's decisions, by run, and which of them drifted. */
export default async function AgentDriftPage({ params }: { params: Promise<{ agent: string }> }) {
  // Next hands the segment over already decoded.
  const { agent } = await params;
  const ctx = await requireAuthenticatedUser();
  const report = await driftReport(
    createAdminClient(),
    { workspaceId: ctx.workspace.id, userId: ctx.user.id, clientId: null },
    { agent },
  ).catch((err) => {
    if (err instanceof ValidationError) notFound();
    throw err;
  });
  if (report.records.length === 0) notFound();
  const summary = report.agents[0];

  return (
    <>
      <Topbar breadcrumb={<Breadcrumb segments={[{ label: "Drift", href: "/app/drift" }, { label: agent }]} />} />
      <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-6 pb-16">
        <PageHeader
          title={<span className="break-all">{agent}</span>}
          meta={
            summary ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="t-mono-micro text-ink-4">
                  {summary.records} decision{summary.records === 1 ? "" : "s"}, {summary.drifted} drifted
                </span>
                <span className="t-mono-micro text-ink-4">
                  {summary.counts.stale} stale, {summary.counts.contradicted} contradicted, {summary.counts.missing} missing
                </span>
              </div>
            ) : null
          }
        />

        {report.runs.length > 0 ? (
          <section className="flex flex-col gap-3">
            <h2 className="t-group-label text-ink-3">Runs</h2>
            <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
              {report.runs.map((r) => (
                <li key={r.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-6 py-3">
                  <span className="t-mono-micro min-w-0 truncate text-ink">{r.key}</span>
                  <span className="t-mono-micro text-ink-4">
                    {r.records} decision{r.records === 1 ? "" : "s"}
                  </span>
                  <span className={r.drifted ? "t-mono-micro ml-auto text-critical-text" : "t-mono-micro ml-auto text-ink-3"}>
                    {r.drifted > 0 ? `${r.drifted} drifted` : r.clean === r.records ? "No drift" : r.clean === 0 ? "Not checked" : `${r.records - r.clean} not checked`}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="flex flex-col gap-3">
          <h2 className="t-group-label text-ink-3">Decisions</h2>
          <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
            {report.records.map((r) => (
              <li key={r.id}>
                <Link
                  href={`/app/drift/records/${r.id}`}
                  className="focus-ring-canvas flex flex-col gap-1 px-6 py-3 outline-none transition-colors hover:bg-state-hover"
                >
                  <div className="flex items-center gap-3">
                    <span className="t-body min-w-0 truncate text-ink">{r.decision ?? "Decision"}</span>
                    <span className="ml-auto shrink-0">
                      <DriftStatusWord status={r.drift_status} />
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    {r.run_ref ? <span className="t-mono-micro min-w-0 truncate text-ink-4">{r.run_ref}</span> : null}
                    <span className="t-mono-micro text-ink-4">
                      {r.items_total} belief{r.items_total === 1 ? "" : "s"}
                    </span>
                    <span className="t-mono-micro text-ink-4">{relative(r.decided_at)}</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}
