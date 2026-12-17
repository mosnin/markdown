import { withCurrentMembership } from "@/server/auth/get_request_context";
import { prismaDatabase, usePrismaVerification } from "@/server/prisma-postgres/db";
import { EvaluationReview } from "@/server/prisma-postgres/evaluation-review";
import { EvaluationMissing } from "@/server/prisma-postgres/evaluations";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSuiteDetail, storedGrader } from "@/server/services/eval_service";
import { NotFoundError } from "@/server/domain/errors";
import { PageHeader } from "@/components/ui/page-header";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { Verdict, percent, relative } from "@/components/evals/verdict";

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
  if (Array.isArray(revision) || (revision !== undefined && !usePrismaVerification())) notFound();
  const detail = await (usePrismaVerification()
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
            <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
              {runs.map((run) => (
                <li key={run.id}>
                  <Link
                    href={`/app/evals/runs/${run.id}`}
                    className="focus-ring-canvas flex items-center gap-4 px-6 py-3 outline-none transition-colors hover:bg-state-hover"
                  >
                    <Verdict verdict={run.verdict} className="w-12 shrink-0" />
                    <span className="t-mono-micro min-w-0 truncate text-ink-2">{run.subject_urn}</span>
                    <span className="t-mono-micro ml-auto shrink-0 text-ink-4">{percent(run.pass_rate)}</span>
                    <span className="t-mono-micro w-16 shrink-0 text-right text-ink-4">{relative(run.created_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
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
