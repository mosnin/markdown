import { notFound } from "next/navigation";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { createAdminClient } from "@/lib/supabase/admin";
import { getRecordDetail } from "@/server/services/context_ledger_service";
import { NotFoundError } from "@/server/domain/errors";
import { PageHeader } from "@/components/ui/page-header";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { relative } from "@/components/evals/verdict";
import { BELIEF_KIND_LABEL, BeliefResultWord, DriftStatusWord } from "@/components/evals/drift";

export const dynamic = "force-dynamic";

type Mismatch = { field: string; believed: unknown; graph: unknown };

function mismatchesOf(evidence: unknown): Mismatch[] {
  const m = (evidence as { mismatches?: unknown } | null)?.mismatches;
  return Array.isArray(m) ? (m as Mismatch[]) : [];
}

function shown(v: unknown): string {
  return typeof v === "string" ? v : JSON.stringify(v);
}

/** One decision: what the agent believed, and where the Graph disagreed. */
export default async function ContextRecordPage({ params }: { params: Promise<{ recordId: string }> }) {
  const { recordId } = await params;
  const ctx = await requireAuthenticatedUser();
  const { record, items } = await getRecordDetail(
    createAdminClient(),
    { workspaceId: ctx.workspace.id, userId: ctx.user.id, clientId: null },
    recordId,
  ).catch((err) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });

  return (
    <>
      <Topbar
        breadcrumb={
          <Breadcrumb
            segments={[
              { label: "Drift", href: "/app/drift" },
              { label: record.agent_ref, href: `/app/drift/agents/${encodeURIComponent(record.agent_ref)}` },
              { label: "Decision" },
            ]}
          />
        }
      />
      <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-6 pb-16">
        <PageHeader
          title={<DriftStatusWord status={record.drift_status} inherit />}
          description={record.decision ?? undefined}
          meta={
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {record.subject_urn ? (
                <span className="t-mono-micro min-w-0 break-all text-ink-2">{record.subject_urn}</span>
              ) : null}
              {record.run_ref ? <span className="t-mono-micro text-ink-4">{record.run_ref}</span> : null}
              <span className="t-mono-micro text-ink-4">decided {relative(record.decided_at)}</span>
              {record.checked_at ? (
                <span className="t-mono-micro text-ink-4">checked {relative(record.checked_at)}</span>
              ) : null}
            </div>
          }
        />

        <section className="flex flex-col gap-3">
          <h2 className="t-group-label text-ink-3">Beliefs</h2>
          <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
            {items.map((i) => {
              const mismatches = mismatchesOf(i.evidence);
              return (
                <li key={i.id} className="flex flex-col gap-1 px-6 py-3">
                  <div className="flex items-center gap-4">
                    <span className="t-mono-micro shrink-0 text-ink-3">{BELIEF_KIND_LABEL[i.kind] ?? i.kind}</span>
                    <span className="t-mono-micro min-w-0 truncate text-ink">{i.ref}</span>
                    <span className="ml-auto shrink-0">
                      <BeliefResultWord result={i.result} />
                    </span>
                  </div>
                  {i.urn ? <span className="t-mono-micro break-all text-ink-4">{i.urn}</span> : null}
                  {i.detail ? <p className="t-caption text-ink-2">{i.detail}</p> : null}
                  {mismatches.length > 0 ? (
                    <ul className="flex flex-col gap-1">
                      {mismatches.map((m) => (
                        <li key={m.field} className="t-mono-micro break-all text-ink-3">
                          {m.field}: believed {shown(m.believed)}, Graph {shown(m.graph)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {i.excerpt ? <p className="t-caption break-words text-ink-3">{i.excerpt}</p> : null}
                  <span className="t-mono-micro text-ink-4">sha256 {i.hash.slice(0, 16)}</span>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </>
  );
}
