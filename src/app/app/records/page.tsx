import Link from "next/link";
import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { canWrite } from "@/server/auth/require_role";
import { history, append } from "@/server/services/records";
import { getRequestContext } from "@/server/auth/get_request_context";
import { RevisionForm } from "./revision-form";
import { sealDraft, openDraft } from "@/server/services/record_draft_envelope";
import type { DraftFields } from "./revision-draft";
import { z, ZodError } from "zod";
import { filter, RecordConflict } from "@/lib/records";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/ui/page-header";

export default async function Records({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspace, user } = await requireAuthenticatedUser();
  const { error, workspace: target, ...params } = await searchParams;
  if (target !== undefined && target !== workspace.id) notFound();
  const parsed = filter.safeParse(
    Object.fromEntries(Object.entries(params).filter(
      ([key, value]) => value !== "" || (key !== "subject" && key !== "kind"),
    )),
  );
  if (!parsed.success) notFound();
  const f = parsed.data;
  const rows = await history(workspace.id, f);
  const head = f.id ? rows[0] : undefined;
  if (f.id && !head) notFound();
  function recordHref(id: string, options: Record<string, string> = {}) {
    return "/app/records?" + new URLSearchParams({ id, ...options, workspace: workspace.id });
  }
  // Capture the identity of the edit once. Recheck current authority on every attempt.
  const workspaceId = workspace.id;
  const userId = user.id;
  const id = head?.id ?? randomUUID();
  const request = randomUUID();
  const expected = head?.seq ?? 0;
  // Both encryption and recovery are server-authorized; the browser holds
  // only ciphertext. A missing stable key fails closed, without plaintext.
  const draftScope = {workspace: workspaceId, actor: userId, record: id};
  async function protectDraft(input: { request: string; expected: number; fields: DraftFields }) {
    "use server";
    const ctx = await getRequestContext();
    if (!expected || !ctx.isAuthenticated || ctx.user?.id !== userId ||
        ctx.workspace?.id !== workspaceId || !canWrite(ctx.workspace.role)) return null;
    if (!input || !Number.isSafeInteger(input.expected) || input.expected < 1 || input.expected > expected) return null;
    try {
      return sealDraft({scope: draftScope, request: input.request, expected: input.expected, fields: input.fields},
        process.env.POGGLE_DRAFT_ENCRYPTION_KEY);
    } catch { return null; }
  }
  async function recoverDraft(envelope: string) {
    "use server";
    const ctx = await getRequestContext();
    if (!expected || !ctx.isAuthenticated || ctx.user?.id !== userId ||
        ctx.workspace?.id !== workspaceId || !canWrite(ctx.workspace.role)) return null;
    return openDraft(envelope, draftScope, process.env.POGGLE_DRAFT_ENCRYPTION_KEY);
  }
  async function save(form: FormData) {
    "use server";
    const ctx = await getRequestContext();
    if (!ctx.isAuthenticated || ctx.user?.id !== userId ||
        ctx.workspace?.id !== workspaceId || !canWrite(ctx.workspace.role)) {
      return { status: "denied" } as const;
    }
    try {
      let originalRequest: string = request;
      let originalExpected = expected;
      if (form.has("draft_request") || form.has("draft_expected")) {
        const revision = form.get("draft_expected");
        if (!expected || typeof revision !== "string" || !/^[1-9]\d{0,9}$/.test(revision) ||
            Number(revision) > expected) return {status: "invalid"} as const;
        originalRequest = z.uuid().parse(form.get("draft_request"));
        originalExpected = Number(revision);
      }
      await append(
        { workspaceId, userId, clientId: null },
        {
          id,
          // Existing record drafts can retry the original request and revision.
          // The record/actor/workspace remain server-bound. append validates
          // UUIDs, exact idempotency, immutable kind/subject and compare-and-swap.
          request: originalRequest,
          expected: originalExpected,
          kind: form.get("kind"),
          subject: form.get("subject"),
          title: form.get("title"),
          payload: form.has("note")
            ? { note: String(form.get("note")).trim() }
            : JSON.parse(String(form.get("payload"))),
        },
      );
    } catch (error) {
      if (error instanceof RecordConflict) return { status: "conflict" } as const;
      if (error instanceof SyntaxError || error instanceof ZodError)
        return { status: "invalid" } as const;
      return { status: "unknown" } as const;
    }
    const href = "/app/records?" + new URLSearchParams({ id, workspace: workspaceId });
    return { status: "saved", href } as const;
  }

  const last = rows.at(-1);
  const simple =
    head &&
    Object.keys(head.payload).length === 1 &&
    typeof head.payload.note === "string";
  return (
    <>
      <Topbar breadcrumb={<Breadcrumb segments={[{ label: "Records" }]} />} />
      <div className="mx-auto flex w-full min-w-0 max-w-page flex-col gap-6 px-6 pb-16 text-ink [overflow-wrap:anywhere]">
        <PageHeader
          size="display"
          kicker={f.revision && `Revision ${f.revision} · Read only`}
          title={head?.title ?? "Records"}
          description={
            head
              ? head.subject
              : "Explore decisions, observations and process history across this workspace."
          }
        />
        <nav aria-label="Records" className="flex flex-wrap gap-5">
          {f.revision && head && (
            <Link
              className="focus-ring-canvas underline"
              prefetch={false}
              href={recordHref(head.id, head.origin === "assurance" ? { origin: "assurance" } : {})}
            >
              View latest and history
            </Link>
          )}
          <Link className="underline" href="/app/records">
            All records
          </Link>
          <Link className="underline" href="/app/assurance">
            Process assurance
          </Link>
        </nav>
        {error && (
          <p role="alert">
            Revision refused. Check the record type, JSON and latest revision.
          </p>
        )}
        {!head && (
          <form className="flex flex-wrap items-end gap-3">
            <label>
              Subject
              <Input name="subject" defaultValue={f.subject} />
            </label>
            <label>
              Record type
              <Input name="kind" defaultValue={f.kind} />
            </label>
            <Button type="submit" variant="secondary">Filter</Button>
          </form>
        )}
        {canWrite(workspace.role) &&
          !f.revision &&
          !f.before &&
          head?.origin !== "assurance" && (
            <details>
              <summary className="cursor-pointer">
                {head ? "Add revision" : "New record"}
              </summary>
              <RevisionForm
                key={workspaceId + ":" + userId + ":" + (head?.id ?? "new")}
                saveAction={save}
                historyHref={head && recordHref(head.id)}
                draft={head ? {scope: draftScope, request, expected, protectDraft, recoverDraft} : undefined}
              >
                <label>
                  Title
                  <Input
                    required
                    name="title"
                    maxLength={200}
                    defaultValue={head?.title}
                  />
                </label>
                <label>
                  Record type
                  <Input
                    required
                    name="kind"
                    readOnly={!!head}
                    defaultValue={head?.kind ?? "research.observation.v1"}
                  />
                </label>
                <label>
                  Subject
                  <Input
                    required
                    name="subject"
                    placeholder="A stable reference or name"
                    readOnly={!!head}
                    defaultValue={head?.subject ?? f.subject}
                  />
                </label>
                {(!head || simple) && (
                  <label>
                    Notes
                    <Textarea
                      name="note"
                      rows={5}
                      required
                      defaultValue={head?.payload.note}
                    />
                  </label>
                )}
                {head && !simple && (
                  <label>
                    Fields as JSON
                    <Textarea
                      rows={6}
                      name="payload"
                      required
                      defaultValue={JSON.stringify(
                        head?.payload ?? { observation: "", source: "" },
                        null,
                        2,
                      )}
                    />
                  </label>
                )}
              </RevisionForm>
            </details>
          )}
        <section>
          <h2 className="t-body-strong">
            {f.revision ? "Recorded content" : head ? "Revision history" : "Latest 50 revisions"}
          </h2>
          {!rows.length && <p>No matching records.</p>}
          {rows.map((r) => (
            <article
              className="grid min-w-0 grid-cols-1 gap-2 border-b border-hairline py-4"
              key={r.origin + r.id + r.seq}
            >
              {!f.revision && (
                <Link
                  className="focus-ring-canvas t-body-medium justify-self-start underline"
                  prefetch={false}
                  href={
                    r.origin === "assurance"
                      ? "/app/assurance?run=" + r.id
                      : recordHref(r.id, { revision: String(r.seq) })
                  }
                >
                  {r.title} · Revision {r.seq}
                </Link>
              )}
              <p className="t-caption text-ink-2">
                {r.kind} · {f.revision ? r.id : r.subject}
              </p>
              <p className="t-caption text-ink-2">
                {r.created_at} · {r.actor ?? "Actor unknown"} {r.client_id}
              </p>
              {head && (
                <pre className="mt-2 whitespace-pre-wrap rounded-12 border border-hairline bg-raised p-4 t-mono-code">
                  {simple &&
                  typeof r.payload.note === "string" &&
                  Object.keys(r.payload).length === 1
                    ? r.payload.note
                    : JSON.stringify(r.payload, null, 2)}
                </pre>
              )}
            </article>
          ))}
          {!f.revision && head && last && last.seq > 1 && (
            <Link
              href={recordHref(head.id, { origin: head.origin, before: String(last.seq) })}
            >
              Earlier revisions
            </Link>
          )}
        </section>
      </div>
    </>
  );
}
