import { notFound } from "next/navigation";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStateCheckDetail } from "@/server/services/context_ledger_service";
import { NotFoundError } from "@/server/domain/errors";
import { PageHeader } from "@/components/ui/page-header";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { relative } from "@/components/evals/verdict";
import { EFFECT_LABEL, StateResultWord } from "@/components/evals/drift";

export const dynamic = "force-dynamic";

function shown(v: unknown): string {
  return typeof v === "string" ? v : JSON.stringify(v);
}

/** One state check: the effect claimed, the answer, and what was seen. */
export default async function CheckPage({ params }: { params: Promise<{ checkId: string }> }) {
  const { checkId } = await params;
  const ctx = await requireAuthenticatedUser();
  const check = await getStateCheckDetail(
    createAdminClient(),
    { workspaceId: ctx.workspace.id, userId: ctx.user.id, clientId: null },
    checkId,
  ).catch((err) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });
  const claimed = Object.entries(check.claimed).filter(([k]) => k !== "effect");

  return (
    <>
      <Topbar
        breadcrumb={<Breadcrumb segments={[{ label: "Checks", href: "/app/checks" }, { label: EFFECT_LABEL[check.effect] ?? check.effect }]} />}
      />
      <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-6 pb-16">
        <PageHeader
          title={<StateResultWord result={check.result} inherit />}
          description={check.evidence[0]?.detail}
          meta={
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="t-mono-micro text-ink-3">{EFFECT_LABEL[check.effect] ?? check.effect}</span>
              <span className="t-mono-micro min-w-0 break-all text-ink-2">{check.subject}</span>
              {check.agent_ref ? <span className="t-mono-micro text-ink-4">{check.agent_ref}</span> : null}
              <span className="t-mono-micro text-ink-4">{relative(check.created_at)}</span>
            </div>
          }
        />

        <section className="flex flex-col gap-3">
          <h2 className="t-group-label text-ink-3">Claimed</h2>
          <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
            {claimed.map(([k, v]) => (
              <li key={k} className="flex items-center gap-4 px-6 py-3">
                <span className="t-mono-micro shrink-0 text-ink-3">{k}</span>
                <span className="t-mono-micro min-w-0 break-all text-ink">{shown(v)}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="t-group-label text-ink-3">Evidence</h2>
          <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
            {check.evidence.map((e, n) => (
              <li key={n} className="flex flex-col gap-1 px-6 py-3">
                <div className="flex items-center gap-4">
                  <span className="t-mono-micro text-ink-3">{e.source === "graph" ? "Graph" : "Fetch"}</span>
                </div>
                <p className="t-caption text-ink-2">{e.detail}</p>
                {e.observed
                  ? Object.entries(e.observed).map(([k, v]) => (
                      <span key={k} className="t-mono-micro break-all text-ink-4">
                        {k}: {shown(v)}
                      </span>
                    ))
                  : null}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}
