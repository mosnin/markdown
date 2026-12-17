import Link from "next/link";
import { randomUUID } from "node:crypto";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { canWrite } from "@/server/auth/require_role";
import { inspect, recent } from "@/server/services/assurance";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { PageHeader } from "@/components/ui/page-header";
import { checkpoint } from "./actions";

export default async function Assurance({
  searchParams,
}: {
  searchParams: Promise<{ run?: string; error?: string; before?: string }>;
}) {
  const { workspace, user } = await requireAuthenticatedUser();
  const { run, error, before } = await searchParams;
  const detail = run
    ? await inspect(workspace.id, run, before ? Number(before) : undefined)
    : null;
  const list = detail ? [] : await recent(workspace.id);
  const head = detail?.rows[0],
    s = head?.snapshot;
  const controls = s
    ? {
        running: [s.step < s.contract.steps.length ? "step" : "submit"],
        review: s.contributors.includes(user.id)
          ? ["reject"]
          : ["approve", "reject"],
        approved: ["canary"],
        canary: ["complete"],
        halted: ["resume"],
        complete: [],
      }[s.stage]
    : [];
  if (s && !["halted", "complete"].includes(s.stage)) controls.push("stop");
  const last = detail?.rows.at(-1);
  return (
    <>
      <Topbar breadcrumb={<Breadcrumb segments={[{ label: "Assurance" }]} />} />
      <div className="mx-auto flex w-full max-w-page flex-col gap-6 px-6 pb-16 text-ink">
        <PageHeader
          size="display"
          title={s?.contract.title ?? "Assurance"}
          description={
            s
              ? "Process evidence and review history"
              : "Track quality checks alongside Operate tasks."
          }
        />
        <Link
          className="underline"
          href={run ? "/app/assurance" : "/app/checks"}
        >
          {run ? "All processes" : "State checks"}
        </Link>
        {error && (
          <p role="alert">
            No checkpoint saved. Check the contract, latest sequence and
            reviewer.
          </p>
        )}
        {!run && canWrite(workspace.role) && (
          <form action={checkpoint} className="grid gap-3">
            <input type="hidden" name="workspace" value={workspace.id} />
            <input type="hidden" name="request" value={randomUUID()} />
            <label>
              Product Pro contract
              <textarea
                required
                name="contract"
                rows={5}
                className="block w-full rounded-12 border border-hairline bg-transparent p-3 font-mono"
              />
            </label>
            <button
              className="justify-self-start underline"
              name="action"
              value="open"
            >
              Start process
            </button>
          </form>
        )}
        {!run && (
          <section>
            <h2>Recently updated</h2>
            {list.length === 0 && <p>No processes yet.</p>}
            {list.map((r) => (
              <Link
                key={r.run}
                className="flex flex-wrap justify-between gap-2 border-b border-hairline py-4"
                href={"/app/assurance?run=" + r.run}
              >
                <span>{r.snapshot.contract.title}</span>
                <span>
                  {r.snapshot.stage} · {r.snapshot.step} of{" "}
                  {r.snapshot.contract.steps.length}
                </span>
              </Link>
            ))}
          </section>
        )}
        {run && !head && <p>No matching checkpoints.</p>}
        {head && s && detail && (
          <>
            <section className="grid gap-2 break-words">
              <h2>
                {before ? "Historical checkpoint" : s.stage} · Revision{" "}
                {head.seq}
              </h2>
              <p>
                {s.contract.company} / {s.contract.product} · {s.contract.build}
              </p>
              <p>Run {head.run}</p>
              <p>{s.contract.task}</p>
              <p>
                Budget used {s.spent} of {s.contract.budgetCents} cents
              </p>
              {!before && detail.hold && <p role="alert">{detail.hold}</p>}
              <h2 className="mt-4">Procedure</h2>
              {s.contract.steps.map((a, i) => (
                <p key={i}>
                  {i < s.step ? "Checked" : i + 1}. {a}
                </p>
              ))}
              <h2 className="mt-4">Definition of done</h2>
              <p>{s.contract.done}</p>
              <p>Current task check {detail.check?.result ?? "missing"}</p>
              {s.sample && (
                <p>
                  {s.sample.errors} errors in {s.sample.samples} samples ·{" "}
                  {s.sample.latencyMs} ms · {s.sample.exposureBps / 100}%
                  exposure
                </p>
              )}
              <details>
                <summary>Contract and linked records</summary>
                <pre className="whitespace-pre-wrap break-all">
                  {JSON.stringify(s.contract, null, 2)}
                </pre>
              </details>
            </section>
            {!before && controls.length > 0 && canWrite(workspace.role) && (
              <form action={checkpoint} className="grid gap-3">
                <input type="hidden" name="workspace" value={workspace.id} />
                <input type="hidden" name="expected" value={head.seq} />
                <input type="hidden" name="request" value={randomUUID()} />
                <input type="hidden" name="run" value={run} />
                <label>
                  Evidence or reason
                  <input
                    required
                    name="evidence"
                    maxLength={500}
                    className="block w-full rounded-12 border border-hairline bg-transparent p-3"
                  />
                </label>
                <div className="flex flex-wrap gap-4">
                  <button
                    className="underline"
                    name="action"
                    value="verify"
                    formNoValidate
                  >
                    Check Operate task
                  </button>
                  {controls.map((a) => (
                    <button
                      key={a}
                      name="action"
                      value={a}
                      className="underline"
                    >
                      {a === "step"
                        ? "Confirm next step"
                        : a === "canary"
                          ? "Record canary start"
                          : a === "complete"
                            ? "Close review"
                            : a}
                    </button>
                  ))}
                </div>
              </form>
            )}
            <section>
              <h2>Audit history</h2>
              {detail.rows.map((r) => (
                <details className="border-b border-hairline py-3" key={r.seq}>
                  <summary>
                    {r.seq} · {r.command.action} · {r.created_at}
                  </summary>
                  <pre className="whitespace-pre-wrap break-all">
                    {JSON.stringify(r, null, 2)}
                  </pre>
                </details>
              ))}
              {last && last.seq > 1 && (
                <Link
                  href={`/app/assurance?run=${head.run}&before=${last.seq}`}
                >
                  Older checkpoints
                </Link>
              )}
            </section>
          </>
        )}
      </div>
    </>
  );
}
