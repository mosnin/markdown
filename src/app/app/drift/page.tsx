import Link from "next/link";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { createAdminClient } from "@/lib/supabase/admin";
import { driftReport } from "@/server/services/context_ledger_service";
import { ReadUnavailable } from "@/components/evals/read-unavailable";
import { PageHeader } from "@/components/ui/page-header";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { relative } from "@/components/evals/verdict";

export const dynamic = "force-dynamic";

/**
 * Context drift per agent: how often each agent decided on context the
 * Graph did not back. Agents write the ledger over MCP or the API; this page
 * reads it.
 */
export default async function DriftPage() {
  const ctx = await requireAuthenticatedUser();
  const report = await driftReport(createAdminClient(), {
    workspaceId: ctx.workspace.id,
    userId: ctx.user.id,
    clientId: null,
  }).catch(() => null);
  const drifted = report?.agents.reduce((n, a) => n + a.drifted, 0);

  return (
    <>
      <Topbar breadcrumb={<Breadcrumb segments={[{ label: "Drift" }]} />} />
      <div className="mx-auto flex w-full max-w-page flex-col px-6 pb-16">
        <PageHeader
          size="display"
          title="Drift"
          description={
            report === null
              ? "Decision count unavailable."
              : report.records.length === 0
                ? "No decisions recorded yet."
                : `${report.records.length} decision${report.records.length === 1 ? "" : "s"} recorded. ${drifted} drifted.`
          }
        />

        {report === null ? (
          <ReadUnavailable message="Drift could not be checked." />
        ) : report.agents.length === 0 ? (
          <div className="rounded-12 border border-dashed border-hairline px-6 py-10 text-center">
            <p className="t-caption text-ink-3">
              Agents record what they believed with the{" "}
              <span className="t-mono-micro text-ink-2">record_context</span> tool.
            </p>
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
            {report.agents.map((a) => (
              <li key={a.key}>
                <Link
                  href={`/app/drift/agents/${encodeURIComponent(a.key)}`}
                  className="focus-ring-canvas flex flex-col gap-2 px-6 py-4 outline-none transition-colors hover:bg-state-hover"
                >
                  <div className="flex items-center gap-3">
                    <span className="t-mono-micro min-w-0 truncate text-ink">{a.key}</span>
                    <span
                      className={
                        a.drifted > 0
                          ? "t-body-medium ml-auto shrink-0 text-critical-text"
                          : "t-body ml-auto shrink-0 text-ink-3"
                      }
                    >
                      {a.drifted > 0 ? `${a.drifted} drifted` : a.clean === a.records ? "No drift" : a.clean === 0 ? "Not checked" : `${a.records - a.clean} not checked`}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="t-mono-micro text-ink-4">
                      {a.records} decision{a.records === 1 ? "" : "s"}
                    </span>
                    {a.counts.stale ? <span className="t-mono-micro text-ink-4">{a.counts.stale} stale</span> : null}
                    {a.counts.contradicted ? (
                      <span className="t-mono-micro text-ink-4">{a.counts.contradicted} contradicted</span>
                    ) : null}
                    {a.counts.missing ? <span className="t-mono-micro text-ink-4">{a.counts.missing} missing</span> : null}
                    <span className="t-mono-micro text-ink-4">{relative(a.last_decided_at)}</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
