import { withCurrentMembership } from "@/server/auth/get_request_context";
import { prismaDatabase, isPrismaVerificationEnabled } from "@/server/prisma-postgres/db";
import { EvaluationReview } from "@/server/prisma-postgres/evaluation-review";
import { EvaluationMissing } from "@/server/prisma-postgres/evaluations";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { createAdminClient } from "@/lib/supabase/admin";
import { getRunDetail } from "@/server/services/eval_service";
import { NotFoundError } from "@/server/domain/errors";
import { outputText } from "@/lib/evals/graders";
import { PageHeader } from "@/components/ui/page-header";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { CaseResultWord, Verdict, percent, relative } from "@/components/evals/verdict";
import { projectOperatorRecovery } from "@/lib/evals/operator-recovery";

export const dynamic = "force-dynamic";

/** One verification: the verdict, why, and the evidence for every case. */
export default async function RunPage({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  const ctx = await requireAuthenticatedUser();
  const { run, suite, results } = await (isPrismaVerificationEnabled()
    ? withCurrentMembership(ctx, new EvaluationReview(prismaDatabase(),ctx.workspace.id).run(runId))
    : getRunDetail(
    createAdminClient(),
    { workspaceId: ctx.workspace.id, userId: ctx.user.id, clientId: null },
    runId,
  )).catch((err) => {
    if (err instanceof NotFoundError || err instanceof EvaluationMissing) notFound();
    throw err;
  });

  const suiteHref = `/app/evals/${encodeURIComponent(suite.slug)}${"revision" in suite ? "?revision="+suite.revision : ""}`;
  const firstFailed = results.find((r) => r.result === "fail");
  const firstUnchecked = results.find((r) => r.result === "neutral");
  const recovery = "subject_revision" in run
    ? projectOperatorRecovery({
        evidenceVerdict: run.verdict,
        authority: "unknown",
        effect: "unknown",
        charge: "unknown",
        acknowledgement: "unknown",
        subjectRevision: run.subject_revision,
        suiteDigest: run.suite_digest,
        operation: run.operation,
      })
    : null;

  return (
    <>
      <Topbar
        breadcrumb={
          <Breadcrumb
            segments={[
              { label: "Evals", href: "/app/evals" },
              { label: suite.name, href: suiteHref },
              { label: "Verification" },
            ]}
          />
        }
      />
      <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-6 pb-16">
        <PageHeader
          title={<Verdict verdict={run.verdict} inherit />}
          description={run.reasons.join(" ")}
          meta={
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="t-mono-micro min-w-0 break-all text-ink-2">{run.subject_urn}</span>
              <span className="t-mono-micro text-ink-4">
                {run.passed} passed, {run.failed} failed
                {run.unevaluable ? `, ${run.unevaluable} not checked` : ""}
              </span>
              <span className="t-mono-micro text-ink-4">{percent(run.pass_rate)}</span>
              {run.baseline_pass_rate !== null ? (
                <span className="t-mono-micro text-ink-4">baseline {percent(run.baseline_pass_rate)}</span>
              ) : null}
              <span className="t-mono-micro text-ink-4">{relative(run.created_at)}</span>
            </div>
          }
        />

        {"subject_revision" in run && (
          <section aria-label="Verification identity" className="flex flex-col gap-2">
            <h2 className="t-group-label text-ink-3">Historical decision</h2>
            <p className="t-caption text-ink-2">This result applies to the revisions below. Check current authority before acting.</p>
            <dl className="grid gap-3 rounded-12 border border-hairline bg-raised p-4">
              {Object.entries({"Subject revision":run.subject_revision,"Suite digest":run.suite_digest,"Operation":run.operation}).map(([label,value])=>(
                <div key={label}><dt className="t-caption text-ink-3">{label}</dt>
                  <dd className="t-mono-micro break-all text-ink">{value}</dd></div>
              ))}
            </dl>
          </section>
        )}

        {recovery ? (
          <section aria-label="Recovery decision" className="grid min-w-0 gap-4 rounded-12 border border-hairline bg-raised p-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-start">
            <div className="min-w-0">
              <h2 className="t-group-label text-ink-3">{recovery.headline}</h2>
              <p className="t-caption mt-2 [overflow-wrap:anywhere] text-ink-2">{recovery.detail}</p>
              <p className="t-mono-micro mt-3 text-ink-3">Replay blocked</p>
            </div>
            <a
              href={recovery.actionHref}
              className="t-caption w-fit rounded-8 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink"
            >
              {recovery.actionLabel}
            </a>
          </section>
        ) : null}

        <section id="evidence" className="flex scroll-mt-12 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h2 className="t-group-label text-ink-3">Evidence</h2>
            {firstFailed || firstUnchecked ? (
              <nav aria-label="Jump to evidence" className="t-caption flex flex-wrap gap-x-6 gap-y-3 text-ink-2">
                {firstFailed ? (
                  <a className="underline underline-offset-2" href={`#case-${firstFailed.id}`}>
                    First failed case
                  </a>
                ) : null}
                {firstUnchecked ? (
                  <a className="underline underline-offset-2" href={`#case-${firstUnchecked.id}`}>
                    First unchecked case
                  </a>
                ) : null}
              </nav>
            ) : null}
          </div>
          {results.length === 0 ? (
            <p className="t-caption text-ink-3">
              The suite had no cases. <Link href={suiteHref} className="underline">Open the suite</Link>
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
              {results.map((r) => {
                const output = r.output === null || r.output === undefined ? "" : outputText(r.output);
                return (
                  <li
                    key={r.id}
                    id={`case-${r.id}`}
                    tabIndex={-1}
                    className="flex scroll-mt-12 flex-col gap-1 px-6 py-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink"
                  >
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span className="t-mono-micro min-w-0 [overflow-wrap:anywhere] text-ink">{r.case_key}</span>
                      {r.must ? <span className="t-mono-micro shrink-0 text-ink-3">Required</span> : null}
                      <span className="ml-auto shrink-0">
                        <CaseResultWord result={r.result} />
                      </span>
                    </div>
                    <p className="t-caption [overflow-wrap:anywhere] text-ink-2">{r.detail}</p>
                    {output ? (
                      <pre className="t-mono-micro max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-8 bg-inset px-3 py-2 text-ink-3">
                        {output.length > 1200 ? `${output.slice(0, 1200)}...` : output}
                      </pre>
                    ) : null}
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
