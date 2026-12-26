import { withCurrentMembership } from "@/server/auth/get_request_context";
import { prismaDatabase, isPrismaVerificationEnabled } from "@/server/prisma-postgres/db";
import { EvaluationReview } from "@/server/prisma-postgres/evaluation-review";
import Link from "next/link";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { createAdminClient } from "@/lib/supabase/admin";
import { listEvalRuns, listEvalSuites } from "@/server/repositories/eval_repository";
import { RecentRuns } from "@/components/evals/recent-runs";
import { ReadUnavailable } from "@/components/evals/read-unavailable";
import { PageHeader } from "@/components/ui/page-header";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { Verdict, percent, relative } from "@/components/evals/verdict";

export const dynamic = "force-dynamic";

/**
 * Eval suites: what each one checks and how its latest verification went.
 * Suites are written by agents and products over MCP or the API; this page
 * reads them.
 */
export default async function EvalsPage() {
  const ctx = await requireAuthenticatedUser();
  const native = isPrismaVerificationEnabled();
  const { suites, runs } = native
    ? await withCurrentMembership(ctx, new EvaluationReview(prismaDatabase(),ctx.workspace.id).overview())
    : await legacyOverview(ctx.workspace.id);
  const latest = new Map<string, NonNullable<typeof runs>[number]>();
  for (const r of runs ?? []) if (!latest.has(r.suite_id)) latest.set(r.suite_id, r);
  const suiteCount = suites === null ? "Suite count unavailable." : suites.length === 0
    ? "No suites yet."
    : `${suites.length} suite${suites.length === 1 ? "" : "s"}.`;
  const runCount = runs === null
    ? "Verification count unavailable."
    : `${runs.length} recent verification${runs.length === 1 ? "" : "s"}.`;

  return (
    <>
      <Topbar breadcrumb={<Breadcrumb segments={[{ label: "Evals" }]} />} />
      <div className="mx-auto flex w-full max-w-page flex-col px-6 pb-16">
        <PageHeader
          size="display"
          title="Evals"
          description={`${suiteCount} ${runCount}`}
        />

        {suites === null || runs === null ? (
          <ReadUnavailable
            message={suites === null
              ? runs === null ? "Suites and verification results could not be loaded." : "Suites could not be loaded."
              : "Verification results could not be loaded."}
          />
        ) : null}
        {suites === null && runs && runs.length > 0 ? (
          <section className="flex flex-col gap-3">
            <h2 className="t-group-label text-ink-3">Recent verifications</h2>
            <RecentRuns runs={runs} />
          </section>
        ) : null}
        {suites === null ? null : suites.length === 0 ? (
          <div className="rounded-12 border border-dashed border-hairline px-6 py-10 text-center">
            <p className="t-caption text-ink-3">
              Agents create suites with the{" "}
              <span className="t-mono-micro text-ink-2">create_eval_suite</span> tool and
              check work with <span className="t-mono-micro text-ink-2">verify</span>.
            </p>
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
            {suites.map((suite) => {
              const run = latest.get(suite.id);
              return (
                <li key={suite.id}>
                  <Link
                    href={`/app/evals/${encodeURIComponent(suite.slug)}${"revision" in suite ? "?revision="+suite.revision : ""}`}
                    className="focus-ring-canvas flex flex-col gap-2 px-6 py-4 outline-none transition-colors hover:bg-state-hover"
                  >
                    <div className="flex items-center gap-3">
                      <span className="t-body-medium min-w-0 truncate text-ink">{suite.name}</span>
                      <span className="ml-auto shrink-0">
                        {run ? <Verdict verdict={run.verdict} /> : (
                          <span className="t-body text-ink-4">
                            {runs === null ? "Result unavailable" : native ? "Not run on this revision" : "No recent result"}
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span className="t-mono-micro text-ink-4">{suite.slug}</span>
                      <span className="t-mono-micro text-ink-4">needs {percent(suite.pass_threshold)}</span>
                      {run ? (
                        <>
                          <span className="t-mono-micro text-ink-4">last {percent(run.pass_rate)}</span>
                          <span className="t-mono-micro min-w-0 truncate text-ink-4">{run.subject_urn}</span>
                          <span className="t-mono-micro text-ink-4">{relative(run.created_at)}</span>
                        </>
                      ) : null}
                    </div>
                    {suite.description ? <p className="t-caption text-ink-2">{suite.description}</p> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}

async function legacyOverview(workspace:string) {
  const admin = createAdminClient();
  const [suites,runs]=await Promise.all([
    listEvalSuites(admin,workspace).catch(() => null),
    listEvalRuns(admin,workspace,{limit:200}).catch(() => null),
  ]);
  return {suites,runs};
}
