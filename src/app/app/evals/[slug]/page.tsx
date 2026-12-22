import { withCurrentMembership } from "@/server/auth/get_request_context";
import { prismaDatabase, isPrismaVerificationEnabled } from "@/server/prisma-postgres/db";
import { EvaluationReview } from "@/server/prisma-postgres/evaluation-review";
import { EvaluationMissing } from "@/server/prisma-postgres/evaluations";
import { notFound } from "next/navigation";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSuiteDetail, storedGrader } from "@/server/services/eval_service";
import { NotFoundError } from "@/server/domain/errors";
import { PageHeader } from "@/components/ui/page-header";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { RecentRuns } from "@/components/evals/recent-runs";
import { percent } from "@/components/evals/verdict";

export const dynamic = "force-dynamic";

const GRADER_LABEL: Record<string, string> = {
  equals: "Equals",
  contains: "Contains",
  regex: "Pattern",
  json_schema: "JSON schema",
  numeric: "Number",
  model: "Model",
};

export default async function SuitePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{revision?:string|string[]}> }) {
  const { slug } = await params;
  const ctx = await requireAuthenticatedUser();
  const {revision} = await searchParams;
  if (Array.isArray(revision) || (revision !== undefined && !isPrismaVerificationEnabled())) notFound();
  const detail = await (isPrismaVerificationEnabled()
    ? withCurrentMembership(ctx, new EvaluationReview(prismaDatabase(),ctx.workspace.id).suite(slug,revision))
    : getSuiteDetail(
    createAdminClient(),
    { workspaceId: ctx.workspace.id, userId: ctx.user.id, clientId: null },
    decodeURIComponent(slug),
  )).catch((err) => {
    if (err instanceof NotFoundError || err instanceof EvaluationMissing) notFound();
    throw err;
  });
  const { suite, cases, runs, baseline } = detail;

  return (
    <>
      <Topbar
        breadcrumb={<Breadcrumb segments={[{ label: "Evals", href: "/app/evals" }, { label: suite.name }]} />}
      />
      <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-6 pb-16">
        <PageHeader
          title={suite.name}
          description={suite.description ?? undefined}
          meta={
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="t-mono-micro text-ink-4">needs {percent(suite.pass_threshold)}</span>
              <span className="t-mono-micro text-ink-4">
                baseline {baseline ? percent(baseline.pass_rate) : "not set"}
              </span>
              <span className="t-mono-micro text-ink-4">
                {cases.length} case{cases.length === 1 ? "" : "s"}
              </span>
            </div>
          }
        />

        {"digest" in suite && <p className="t-mono-micro break-all text-ink-3">Suite digest {suite.digest}</p>}
        <section className="flex flex-col gap-3">
          <h2 className="t-group-label text-ink-3">Verifications</h2>
          {runs.length === 0 ? (
            <p className="t-caption text-ink-3">Not run yet.</p>
          ) : (
            <RecentRuns runs={runs} />
          )}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="t-group-label text-ink-3">Cases</h2>
          {cases.length === 0 ? (
            <p className="t-caption text-ink-3">No cases yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
              {cases.map((c) => {
                const grader = storedGrader(c);
                return (
                  <li key={c.id} className="flex items-center gap-4 px-6 py-3">
                    <span className="t-mono-micro min-w-0 truncate text-ink">{c.key}</span>
                    {c.must ? <span className="t-mono-micro shrink-0 text-ink-3">Required</span> : null}
                    <span className="t-mono-micro ml-auto shrink-0 text-ink-4">
                      {grader ? GRADER_LABEL[grader.kind] : "Unreadable"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
