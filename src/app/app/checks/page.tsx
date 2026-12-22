import Link from "next/link";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { createAdminClient } from "@/lib/supabase/admin";
import { listChecks } from "@/server/services/context_ledger_service";
import { ReadUnavailable } from "@/components/evals/read-unavailable";
import { PageHeader } from "@/components/ui/page-header";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { relative } from "@/components/evals/verdict";
import { EFFECT_LABEL, StateResultWord } from "@/components/evals/drift";

export const dynamic = "force-dynamic";

/** State checks: effects agents claimed, and whether Poggle found them real. */
export default async function ChecksPage() {
  const ctx = await requireAuthenticatedUser();
  const checks = await listChecks(createAdminClient(), {
    workspaceId: ctx.workspace.id,
    userId: ctx.user.id,
    clientId: null,
  }).catch(() => null);
  const refuted = checks?.filter((c) => c.result === "refuted").length;

  return (
    <>
      <Topbar breadcrumb={<Breadcrumb segments={[{ label: "Checks" }]} />} />
      <div className="mx-auto flex w-full max-w-page flex-col px-6 pb-16">
        <Link className="mt-4 underline" href="/app/assurance">Process assurance</Link>
        <PageHeader
          size="display"
          title="Checks"
          description={
            checks === null
              ? "Check count unavailable."
              : checks.length === 0
                ? "No checks yet."
                : `${checks.length} recent check${checks.length === 1 ? "" : "s"}. ${refuted} refuted.`
          }
        />

        {checks === null ? (
          <ReadUnavailable message="Checks could not be loaded." />
        ) : checks.length === 0 ? (
          <div className="rounded-12 border border-dashed border-hairline px-6 py-10 text-center">
            <p className="t-caption text-ink-3">
              Agents check their effects with <span className="t-mono-micro text-ink-2">verify_state</span> and{" "}
              <span className="t-mono-micro text-ink-2">verify_url</span>.
            </p>
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
            {checks.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/app/checks/${c.id}`}
                  className="focus-ring-canvas flex flex-col gap-1 px-6 py-3 outline-none transition-colors hover:bg-state-hover"
                >
                  <div className="flex items-center gap-3">
                    <span className="t-body min-w-0 truncate text-ink">{EFFECT_LABEL[c.effect] ?? c.effect}</span>
                    <span className="ml-auto shrink-0">
                      <StateResultWord result={c.result} />
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="t-mono-micro min-w-0 truncate text-ink-4">{c.subject}</span>
                    {c.agent_ref ? <span className="t-mono-micro text-ink-4">{c.agent_ref}</span> : null}
                    <span className="t-mono-micro text-ink-4">{relative(c.created_at)}</span>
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
