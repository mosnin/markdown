import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import Records from "@/app/app/records/page";
import { GET } from "@/app/api/v1/records/route";

const fixture = vi.hoisted(() => ({
  id: "6231f23b-e0a3-4199-a2bf-2eabaecd521c",
  scopes: ["records:read"],
  offline: false,
  reads: 0,
}));
vi.mock("@/server/auth/mcp_auth_adapter", async (original) => ({
  ...(await original<typeof import("@/server/auth/mcp_auth_adapter")>()),
  resolveMcpRequestAuth: async () => ({
    source: "oauth", workspaceId: "local", scopes: fixture.scopes,
  }),
}));
vi.mock("@/server/auth/require_authenticated_user", () => ({
  requireAuthenticatedUser: async () => ({ user: { id: "writer" }, workspace: { id: "local", role: "member" } }),
}));
vi.mock("@/components/relay/topbar", () => ({ Topbar: () => null, Breadcrumb: () => null }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      expect(table).toBe("record_history");
      fixture.reads++;
      const base = { id: fixture.id, workspace_id: "local", origin: "custom",
        title: "Review", subject: "study", kind: "study.v1", seq: 1 };
      let rows: Record<string, unknown>[] = [
        { ...base, seq: 2, payload: { note: "Current result" } },
        { ...base, payload: { note: "Original finding" } },
        { ...base, origin: "assurance", payload: { note: "Other origin" } },
        { ...base, workspace_id: "other", payload: { note: "Private record" } },
        { ...base, id: crypto.randomUUID(), payload: { note: "Unrelated" } },
      ];
      const q = {
        select: () => q,
        eq(key: string, value: unknown) {
          rows = rows.filter((r) => r[key] === value);
          return q;
        },
        order: () => q,
        limit: (n: number) => fixture.offline
          ? { error: new Error("private database detail") }
          : { data: rows.slice(0, n) },
      };
      return q;
    },
  }),
}));

const id = fixture.id;
const read = (query: string, workspace = "local") =>
  GET(new NextRequest("https://poggle.invalid/api/v1/records?" + query, {
    headers: { "X-Poggle-Workspace": workspace },
  }));
const render = async (params: Record<string, string>) =>
  renderToStaticMarkup(await Records({ searchParams: Promise.resolve(params) }));

beforeEach(() => {
  fixture.offline = false;
  fixture.scopes = ["records:read"];
  fixture.reads = 0;
});

it("opens the linked historical revision as read only and lets a writer return to history", async () => {
  const html = await render({ id });
  expect(html).toContain("Add revision");
  expect(html).toContain(`href="/app/records?id=${id}&amp;revision=1&amp;workspace=local"`);
  const pinned = await render({ id, revision: "1" });
  expect(pinned).toContain("Original finding");
  expect(pinned).toContain("Read only");
  expect(pinned).toContain(`href="/app/records?id=${id}&amp;workspace=local"`);
  expect(pinned).not.toMatch(/Current result|Private record|Other origin|Add revision|Save revision/);
});

it("returns the same exact snapshot on retry even when a newer one exists", async () => {
  for (let i = 0; i < 2; i++) {
    const response = await read(`id=${id}&revision=1`);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([
      expect.objectContaining({ id, seq: 1, payload: { note: "Original finding" } }),
    ]);
  }
  const latest = await read(`id=${id}`);
  expect((await latest.json()).data.map((r: { seq: number }) => r.seq)).toEqual([2, 1]);
});

it("never substitutes a different revision or another workspace for missing evidence", async () => {
  const response = await read(`id=${id}&revision=3`);
  expect(response.status).toBe(404);
  expect((await response.json()).error_code).toBe("not_found");
  await expect(render({ id, revision: "3" })).rejects.toThrow(/404/);
});

it("refuses a copied link after a workspace switch before loading a matching id", async () => {
  await expect(render({ id, revision: "1", workspace: "other" })).rejects.toThrow(/404/);
  expect(fixture.reads).toBe(0);
  expect(await render({ id, revision: "1", workspace: "local" })).toContain("Original finding");
});

it("refuses a missing scope or wrong target before querying any records", async () => {
  expect((await read(`id=${id}&revision=1`, "other")).status).toBe(400);
  fixture.scopes = ["records:write"];
  expect((await read(`id=${id}&revision=1`)).status).toBe(401);
  expect(fixture.reads).toBe(0);
});

it("rejects ambiguous selectors without falling back to a broader read", async () => {
  for (const query of ["revision=1", ...["", "0", "01", "1.5", "1e0", "2147483648",
    "1&before=2", "1&revision=2", "1&id=" + id].map((v) => `id=${id}&revision=${v}`)]) {
    expect((await read(query)).status, query).toBe(400);
  }
  await expect(render({ id, revision: "" })).rejects.toThrow(/404/);
  expect(fixture.reads).toBe(0);
});

it("distinguishes an unavailable store from missing evidence and permits retry", async () => {
  fixture.offline = true;
  const query = `id=${id}&revision=1`;
  const response = await read(query);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("private database detail");
  fixture.offline = false;
  expect((await read(query)).status).toBe(200);
});

it("refuses a read only caller before storing a draft", async () => {
  const { POST } = await import("@/app/api/v1/records/route");
  const response = await POST(new NextRequest("https://poggle.invalid/api/v1/records", {
    method: "POST", body: "{}",
  }));
  expect(response.status).toBe(401);
  expect(fixture.reads).toBe(0);
});
