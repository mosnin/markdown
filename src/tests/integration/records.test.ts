import { it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import * as records from "@/app/api/v1/records/route";
import * as assurance from "@/app/api/v1/assurance/route";

const { workspace, tables, transport } = vi.hoisted(() => ({
  workspace: crypto.randomUUID(),
  transport: { loseReply: false },
  tables: new Map<string, Record<string, unknown>[]>(),
}));
vi.mock("@/server/auth/eval_api_auth", () => ({
  evalApiActor: async () => ({
    ok: true,
    actor: { workspaceId: workspace, userId: "writer", clientId: "app" },
  }),
}));
vi.mock("@/server/services/admetos_bus_service", () => ({
  admetosOrgForWorkspace: async () => "fixture",
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(name: string) {
      const table = name === "record_history" ? "record_entries" : name;
      if (!tables.has(table)) tables.set(table, []);
      const rows = tables.get(table)!;
      let hits =
        name === "record_history"
          ? rows.map((r) => ({ ...r, origin: "custom" }))
          : rows;
      const q = {
        select: () => q,
        insert: (row: Record<string, unknown>) => {
          rows.push(row);
          hits = [row];
          return q;
        },
        eq: (k: string, v: unknown) => {
          hits = hits.filter((r) => r[k] === v);
          return q;
        },
        lt: (k: string, n: number) => {
          hits = hits.filter((r) => Number(r[k]) < n);
          return q;
        },
        order: () => q,
        limit: () => q,
        maybeSingle: async () => ({ data: hits[0] ?? null }),
        single: async () => {
          if (transport.loseReply) {
            transport.loseReply = false;
            return { data: null, error: new Error("private diagnostic") };
          }
          return { data: hits[0] };
        },
        then: (resolve: (v: unknown) => void) => resolve({ data: hits }),
      };
      return q;
    },
  }),
}));
function req(path: string, body?: unknown, target = workspace) {
  return new NextRequest("https://poggle.xyz/api/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: { "X-Poggle-Workspace": target },
    body: body ? JSON.stringify(body) : undefined,
  });
}
it("binds workspace preflight and rejects misrouted writes before insertion", async () => {
  expect(
    (await (await records.GET(req("records?workspace=identity"))).json()).data,
  ).toEqual({ workspace });
  for (const handler of [records, assurance]) {
    expect(
      (await handler.POST(req("endpoint", {}, crypto.randomUUID()))).status,
    ).toBe(400);
  }
  expect(tables.size).toBe(0);
});
it("reads back one immutable record and one independent process, including retries", async () => {
  const packet = {
    run: crypto.randomUUID(),
    request: crypto.randomUUID(),
    expected: 0,
    action: "open",
    contract: {
      org: "fixture",
      company: "demo",
      companyProduct: "review",
      product: "poggle",
      title: "Decision",
      revision: "a".repeat(64),
      build: "b",
      task: "urn:admetos:operate:task:example",
      sources: [],
      steps: ["Check"],
      done: "Checked",
      budgetCents: 1000,
      maxErrorBps: 100,
      maxLatencyMs: 500,
      maxExposureBps: 500,
      minSamples: 100,
      freshnessSeconds: 600,
    },
  };
  const entry = {
    id: crypto.randomUUID(),
    request: crypto.randomUUID(),
    expected: 0,
    kind: "productpro.capability.v1",
    title: "Review",
    subject: "productpro:poggle:decide",
    payload: { promise: "Review" },
  };

  for (const [handler, body, path] of [
    [records, entry, "records?id=" + entry.id],
    [assurance, packet, "assurance?run=" + packet.run],
  ] as const) {
    const first = await handler.POST(req(path, body));
    expect(first.status).toBe(200);
    const saved = (await first.json()).data;
    const again = await handler.POST(req(path, body));
    expect((await again.json()).data).toEqual(saved);
    const page = (await (await handler.GET(req(path + "&before=2"))).json())
      .data;
    const rows = page.rows ?? page;
    expect(rows).toHaveLength(1);
    expect(rows[0].seq).toBe(1);
  }

  const foreign = {
    ...packet,
    run: crypto.randomUUID(),
    request: crypto.randomUUID(),
    contract: { ...packet.contract, org: "other" },
  };
  expect((await assurance.POST(req("assurance", foreign))).status).toBe(400);
  expect(tables.get("assurance_events")).toHaveLength(1);
});

it("separates conflicts from input errors and retries only the exact request", async () => {
  const draft = {
    id: crypto.randomUUID(), request: crypto.randomUUID(), expected: 0,
    kind: "review.note.v1", title: "Review", subject: "handoff", payload: { note: "Ready" },
  };
  const post = (delta = {}) => records.POST(req("records", { ...draft, ...delta }));
  expect((await post({ expected: -1 })).status).toBe(400);
  transport.loseReply = true;
  const missing = await post();
  expect(missing.status).toBe(503);
  const error = await missing.json();
  expect(error.error_code).toBe("save_unconfirmed");
  expect(error.message).not.toContain("private diagnostic");
  for (const delta of [{ title: "Changed" }, { request: crypto.randomUUID() }]) {
    const conflict = await post(delta);
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error_code).toBe("record_conflict");
  }
  expect((await (await post()).json()).data.seq).toBe(1);
  const response = await records.GET(req("records?id=" + draft.id));
  expect((await response.json()).data).toEqual([expect.objectContaining({ seq: 1, payload: draft.payload })]);
});
