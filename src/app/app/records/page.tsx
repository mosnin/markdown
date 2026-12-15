import Link from "next/link";
import { randomUUID } from "node:crypto";
import { redirect, notFound } from "next/navigation";
import { requireAuthenticatedUser } from "@/server/auth/require_authenticated_user";
import { canWrite, requireWriteRole } from "@/server/auth/require_role";
import { history, append } from "@/server/services/records";
import { filter } from "@/lib/records";
import { Topbar, Breadcrumb } from "@/components/relay/topbar";
import { PageHeader } from "@/components/ui/page-header";

async function save(form: FormData) {
  "use server";
  const { workspace, user } = await requireWriteRole();
  if (workspace.id !== form.get("workspace")) throw Error("Workspace changed");
  const id = String(form.get("id"));
  try {
    await append(
      { workspaceId: workspace.id, userId: user.id, clientId: null },
      {
        id,
        request: form.get("request"),
        expected: Number(form.get("expected")),
        kind: form.get("kind"),
        subject: form.get("subject"),
        title: form.get("title"),
        payload: form.has("note")
          ? { note: String(form.get("note")).trim() }
          : JSON.parse(String(form.get("payload"))),
      },
    );
  } catch {
    redirect("/app/records?error=1");
  }
  redirect("/app/records?id=" + encodeURIComponent(id));
}
const field =
  "block w-full rounded-12 border border-hairline bg-transparent p-3";
export default async function Records({
  searchParams,
}: {
  searchParams: Promise<Record<string, string>>;
}) {
  const { workspace } = await requireAuthenticatedUser();
  const { error, ...params } = await searchParams;
  const parsed = filter.safeParse(
    Object.fromEntries(Object.entries(params).filter(([, v]) => v)),
  );
  if (!parsed.success) notFound();
  const f = parsed.data;
  const rows = await history(workspace.id, f);
  const head = f.id ? rows[0] : undefined;
  if (f.id && !head) notFound();
  const last = rows.at(-1);
  const simple =
    head &&
    Object.keys(head.payload).length === 1 &&
    typeof head.payload.note === "string";
  return (
    <>
      <Topbar breadcrumb={<Breadcrumb segments={[{ label: "Records" }]} />} />
      <div className="mx-auto flex w-full max-w-page flex-col gap-6 px-6 pb-16 text-ink">
        <PageHeader
          size="display"
          title={head?.title ?? "Records"}
          description={
            head
              ? head.subject
              : "Explore decisions, observations and process history across this workspace."
          }
        />
        <nav className="flex gap-5">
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
              <input
                className={field}
                name="subject"
                defaultValue={f.subject}
              />
            </label>
            <label>
              Record type
              <input className={field} name="kind" defaultValue={f.kind} />
            </label>
            <button className="underline py-3">Filter</button>
          </form>
        )}
        {canWrite(workspace.role) &&
          !f.before &&
          head?.origin !== "assurance" && (
            <details>
              <summary className="cursor-pointer">
                {head ? "Add revision" : "New record"}
              </summary>
              <form action={save} className="mt-4 grid gap-3">
                <input type="hidden" name="workspace" value={workspace.id} />
                <input
                  type="hidden"
                  name="id"
                  value={head?.id ?? randomUUID()}
                />
                <input type="hidden" name="request" value={randomUUID()} />
                <input type="hidden" name="expected" value={head?.seq ?? 0} />
                <label>
                  Title
                  <input
                    required
                    name="title"
                    maxLength={200}
                    defaultValue={head?.title}
                    className={field}
                  />
                </label>
                <label>
                  Record type
                  <input
                    required
                    name="kind"
                    readOnly={!!head}
                    defaultValue={head?.kind ?? "research.observation.v1"}
                    className={field}
                  />
                </label>
                <label>
                  Subject
                  <input
                    required
                    name="subject"
                    placeholder="A stable reference or name"
                    readOnly={!!head}
                    defaultValue={head?.subject ?? f.subject}
                    className={field}
                  />
                </label>
                {(!head || simple) && (
                  <label>
                    Notes
                    <textarea
                      name="note"
                      rows={5}
                      className={field}
                      required
                      defaultValue={head?.payload.note}
                    />
                  </label>
                )}
                {head && !simple && (
                  <label>
                    Fields as JSON
                    <textarea
                      className={field + " font-mono"}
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
                <button className="justify-self-start underline">
                  Save revision
                </button>
              </form>
            </details>
          )}
        <section>
          <h2>{head ? "Revision history" : "Latest 50 revisions"}</h2>
          {!rows.length && <p>No matching records.</p>}
          {rows.map((r) => (
            <article
              className="grid gap-1 border-b border-hairline py-4 break-all"
              key={r.origin + r.id + r.seq}
            >
              <Link
                className="underline"
                href={
                  r.origin === "assurance"
                    ? "/app/assurance?run=" + r.id
                    : "/app/records?id=" + r.id
                }
              >
                {r.title} · Revision {r.seq}
              </Link>
              <p>
                {r.kind} · {r.subject}
              </p>
              <p>
                {r.created_at} · {r.actor ?? "System"} {r.client_id}
              </p>
              {head && (
                <pre className="whitespace-pre-wrap">
                  {simple &&
                  typeof r.payload.note === "string" &&
                  Object.keys(r.payload).length === 1
                    ? r.payload.note
                    : JSON.stringify(r.payload, null, 2)}
                </pre>
              )}
            </article>
          ))}
          {head && last && last.seq > 1 && (
            <Link
              href={
                "/app/records?id=" +
                head.id +
                "&origin=" +
                head.origin +
                "&before=" +
                last.seq
              }
            >
              Earlier revisions
            </Link>
          )}
        </section>
      </div>
    </>
  );
}
