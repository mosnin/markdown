import { once } from "node:events";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { POST as events } from "@/app/api/v1/relay/events/route";
import { POST as sessions, GET as list } from "@/app/api/v1/relay/sessions/route";
import { POST as checkin } from "@/app/api/v1/relay/checkin/route";
import { POST as transcripts } from "@/app/api/v1/relay/transcripts/route";
import { POST as mcp } from "@/app/api/mcp/route";
import { openSession } from "@/server/repositories/agent_session_repository";

const f = vi.hoisted(() => ({
  workspace: "local", label: "alpha" as string | null, read: true, write: true,
  role: "member", invalid: false, race: false, writes: 0, lookups: 0, fail: false,
  notify: vi.fn(), broadcast: vi.fn(), schedule: vi.fn(),
  keys: new Set<string>(), project: { id: "p", workspace_id: "local", slug: "project" },
}));
vi.mock("@/server/auth/relay_auth", () => ({
  resolveRelayAuth: async () => f.invalid ? null : {
    workspaceId: "local", canWrite: f.write, canRead: f.read,
  },
}));
vi.mock("@/server/services/oauth_token_service", () => ({
  parseBearerAccessToken: () => ({}),
  resolveAccessToken: async () => f.invalid ? null : ({
    userId: "actor", workspaceId: "local", clientId: "fixture",
    scope: [...(f.write ? ["relay:write"] : []), ...(f.read ? ["relay:read"] : [])],
  }),
}));
vi.mock("@/server/repositories/workspace_membership_repository", () => ({
  getWorkspaceRole: async () => f.role,
}));
vi.mock("@/server/services/audit_service", () => ({ auditMcp: async () => { } }));
vi.mock("@/server/repositories/audit_event_repository", () => ({ createAuditEvent: async () => { } }));
vi.mock("@/server/services/content_webhook_service", () => ({ dispatchEvent: f.notify }));
vi.mock("@/server/services/admetos_bus_service", () => ({
  PUBLISHED_LOG_IMPORTANCE: 5, scheduleAdmetosEvent: f.schedule,
}));
vi.mock("@/server/services/coordination_service", () => ({
  checkIn: async () => ({ ok: true }), postNotice: async () => ({ id: "notice" }),
}));
vi.mock("@/server/services/transcript_service", () => ({
  ingestTranscriptChunk: async () => ({ next_offset: 1 }), MAX_TRANSCRIPT_CHUNK_BYTES: 1024,
}));
vi.mock("@/lib/realtime/topics", () => ({
  realtimeTopic: () => "local",
  privateChannel: () => ({ subscribe: async () => { }, send: f.broadcast, unsubscribe: async () => { } }),
}));
vi.mock("@/server/repositories/project_repository", async (original) => ({
  ...await original<Record<string, unknown>>(),
  ensureProject: async () => f.project,
  getProjectBySlug: async (_db: unknown, workspace: string, slug: string) =>
    workspace === f.project.workspace_id && slug === f.project.slug ? f.project : null,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db }));

const row = () => ({
  id: "local-session", project_id: "p", workspace_id: f.workspace, external_id: "runtime",
  account_label: f.label, event_count: fault === "stale" ? 0 : f.keys.size, status: "active",
});
const records = new Map<string, Record<string, unknown>>();
let fault = "";
const db = {
  from(table: string) {
    if (table === "session_events") {
      const filters: Record<string, string> = {};
      const query = {
        select: () => query,
        eq: (field: string, value: string) => {
          filters[field] = value;
          if (field === "client_event_id") return read([value]);
          return query;
        },
        in: (field: string, keys: string[]) => {
          expect(field).toBe("client_event_id");
          return read(keys);
        },
      };
      function read(keys: string[]) {
        expect(filters.workspace_id).toBe("local");
        expect(filters.session_id).toBe("local-session");
        if (fault === "throws") throw Error("private diagnostic");
        if (fault === "storage") return { error: { message: "private diagnostic" } };
        if (fault === "missing") return { data: [] };
        const data = keys.flatMap(key => records.has(key) ? [records.get(key)] : []);
        if (fault === "multiple") return { data: [...data, ...data] };
        return { data };
      }
      return query;
    }
    expect(table).toBe("agent_sessions");
    f.lookups++;
    const q = {
      select: () => q, eq: () => q,
      maybeSingle: async () => {
        if (f.fail) return { error: { message: "private diagnostic" } };
        if (f.race && f.lookups === 1) return { data: null };
        return { data: row() };
      },
      update: (delta: Record<string, unknown>) => {
        f.writes++;
        if ("account_label" in delta) f.label = String(delta.account_label);
        return q;
      },
      insert: () => q,
      single: async () => f.race ? { error: { code: "23505" } } : { data: row() },
    };
    return q;
  },
  rpc(name: string, input: {
    p_workspace_id: string; p_session_id: string;
    p_events: { client_event_id: string | null; summary: string; occurred_at?: string; incomplete: boolean }[];
  }) {
    expect(name).toBe("append_session_events_checked");
    expect(input.p_workspace_id).toBe("local");
    expect(input.p_session_id).toBe("local-session");
    if (fault.startsWith("rpc:")) {
      return { error: { code: fault.slice(4), message: "private diagnostic" } };
    }
    // Model a late summary conflict. SQL integration covers the other fields.
    for (const event of input.p_events) {
      expect(typeof event.incomplete).toBe("boolean");
      const saved = event.client_event_id && records.get(event.client_event_id);
      if (saved && saved.summary !== event.summary && !event.incomplete && !saved.redacted_at) {
        return { error: { code: "P4001" } };
      }
    }
    const data = [];
    for (const e of input.p_events) {
      const key = e.client_event_id ?? crypto.randomUUID();
      if (!f.keys.has(key)) {
        f.keys.add(key);
        const saved = { ...e, occurred_at: e.occurred_at ?? new Date().toISOString(),
          id: key, sequence: f.keys.size, redacted_at: null,
          workspace_id: f.workspace, session_id: input.p_session_id };
        records.set(key, structuredClone(saved));
        data.push(saved);
      }
    }
    return { data };
  },
};
const session = { project: "project", external_id: "runtime", account_label: "alpha" };
const batch = [{ event_type: "note", summary: "fixture", client_event_id: "event-one" }];
const post = (data: unknown) => new NextRequest("https://fixture.invalid/", {
  method: "POST", body: JSON.stringify(data), headers: { "content-type": "application/json" },
});
async function tool(args: object, name = "log_agent_event") {
  return (await mcp(post({
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: {
      name, arguments: {
        project: "project", session_external_id: "runtime",
        account_label: "alpha", ...(name === "log_agent_event" ? batch[0] : {}), ...args
      }
    }
  }))).json();
}
beforeEach(() => {
  Object.assign(f, {
    label: "alpha", workspace: "local", role: "member", invalid: false,
    read: true, write: true, writes: 0, lookups: 0, race: false, fail: false
  });
  vi.clearAllMocks();
  // Each channel retains its sender while previous async fanout drains.
  f.broadcast = vi.fn();
  f.keys.clear();
  records.clear();
  fault = "";
});

it.each([false, true])("keeps ownership even on an insert race (%s)", async (race) => {
  for (const [stored, requested, allowed] of [
    ["alpha", "alpha", true], [null, null, true], ["alpha", "beta", false],
    ["alpha", null, false], [null, "alpha", false],
  ] as const) {
    Object.assign(f, { race, label: stored, writes: 0, lookups: 0 });
    const result = openSession(db as unknown as Parameters<typeof openSession>[0], {
      project_id: "p", workspace_id: "local", external_id: "runtime", account_label: requested,
    });
    if (allowed) await expect(result).resolves.toMatchObject({ created: false, session: { account_label: stored } });
    else {
      await expect(result).rejects.toMatchObject({ code: "CONFLICT" });
      expect(f.writes).toBe(0);
    }
    expect(f.label).toBe(stored);
  }
});

it.each([events, sessions, checkin, transcripts])("refuses relabeling before any receiver side effect", async (route) => {
  const other = { ...session, account_label: "beta" };
  const response = await route(post(route === sessions ? other : { session: other, events: batch, content: "x" }));
  expect(response.status).toBe(409);
  expect(await response.text()).not.toMatch(/alpha|beta|private diagnostic/);
  expect(f.writes + f.keys.size).toBe(0);
});

it.each([events, checkin, transcripts])("rejects two competing session selectors", async (route) => {
  const response = await route(post({ session, session_id: "local-session", events: batch, content: "x" }));
  expect(response.status).toBe(400);
  expect(f.lookups + f.keys.size).toBe(0);
});

it("checks scope before attempted delivery, read or retry", async () => {
  f.write = false;
  f.read = false;
  expect((await events(post({ session, events: batch }))).status).toBe(401);
  expect((await list(new NextRequest("https://fixture.invalid/?project=project"))).status).toBe(401);
  expect((await tool({})).error.code).toBe(-32002);
  f.write = true;
  f.role = "viewer";
  expect((await tool({})).error.code).toBe(-32003);
  f.invalid = true;
  expect((await events(post({ session, events: batch }))).status).toBe(401);
  expect((await tool({})).error.code).toBe(-32001);
  expect(f.lookups + f.keys.size).toBe(0);
});

it("refuses a foreign workspace before refreshing a row", async () => {
  f.workspace = "different";
  expect((await events(post({ session, events: batch }))).status).toBe(409);
  expect(f.writes + f.keys.size).toBe(0);
});

it("rejects malformed, oversized or ambiguous work before opening sessions", async () => {
  const inputs = [null, { session, events: [null] }, { session, events: Array(201).fill(batch[0]) },
    { session, events: [{ client_event_id: "k".repeat(201) }] },
    ...[{ external_id: " " }, { external_id: 5 }, { external_id: "id " }, { external_id: "x".repeat(201) },
    { account_label: 3 }, { account_label: " " }, { project: 7 }]
      .map(delta => ({ session: { ...session, ...delta }, events: batch }))];
  for (const body of inputs) expect((await events(post(body))).status).toBe(400);
  expect(f.lookups + f.keys.size).toBe(0);
});

it("checks cached binding against the resolved session without refreshing it", async () => {
  const cached = { session_id: row().id, events: batch };
  for (const delta of [{ account_label: "beta" }, { external_id: "other" }, { project: "elsewhere" }]) {
    const response = await events(post({ ...cached, expected_session: { ...session, ...delta } }));
    expect(response.status).toBe(409);
  }
  expect(f.writes + f.keys.size).toBe(0);
  expect((await events(post({ ...cached, expected_session: session }))).status).toBe(202);
  expect(f.keys.size).toBe(1);
});

it("deduplicates an interrupted HTTP append on a matching hosted MCP retry", async () => {
  const saved = await events(post({ session, events: batch }));
  expect(saved.status).toBe(202);
  expect((await saved.json()).data.accepted).toBe(1);
  for (let i = 0; i < 2; i++) {
    const answer = await tool({});
    expect(answer.result?.structuredContent).toMatchObject({ logged: 0, duplicates: 1, sequence: 1 });
  }
  expect([...f.keys]).toEqual(["event-one"]);
});

it.each(["log_agent_event", "check_in", "post_notice"])("exposes safe conflict semantics in %s", async name => {
  const result = await tool({ account_label: "beta", body: "sample" }, name);
  expect(result.error?.code).toBe(-32009);
  expect(JSON.stringify(result)).not.toMatch(/alpha|beta/);
  expect(f.writes + f.keys.size).toBe(0);
});

it("does not leak a storage failure to a relay client", async () => {
  f.fail = true;
  for (const body of [await events(post({ session, events: batch })), await sessions(post(session))]) {
    expect(body.status).toBe(500);
    expect(await body.text()).not.toContain("private diagnostic");
  }
  expect(JSON.stringify(await tool({}))).not.toContain("private diagnostic");
});

it("advertises exactly the tested inputs to scoped callers without a network request", async () => {
  const { readFileSync } = await import("node:fs");
  const snapshot = JSON.parse(readFileSync("src/tests/mcp-surface/poggle.json", "utf8"));
  const listTools = async () => {
    const response = await mcp(post({ jsonrpc: "2.0", id: 7, method: "tools/list" }));
    return (await response.json()).result.tools as { name: string; inputSchema: unknown }[];
  };
  const full = await listTools();
  for (const name of ["log_agent_event", "check_in", "post_notice"]) {
    const expected = snapshot.tools.find((t: { name: string }) => t.name === name);
    const schema = full.find(t => t.name === name)?.inputSchema as { required: string[] };
    expect({ ...schema, required: [...schema.required].sort() }).toEqual(expected.inputSchema);
  }
  f.write = false;
  const visible = (await listTools()).map(t => t.name);
  expect(visible).toContain("list_agent_sessions");
  expect(visible).not.toContain("log_agent_event");
});

it("keeps each route usable for a matching original session", async () => {
  for (const route of [sessions, checkin, transcripts]) {
    const r = await route(post(route === sessions ? session : { session, content: "x" }));
    expect(r.status).toBe(route === transcripts ? 202 : 200);
  }
  expect(f.label).toBe("alpha");
  expect((await tool({ client_event_id: "new" })).result.structuredContent.logged).toBe(1);
  expect((await tool({ client_event_id: "new" })).result.structuredContent.duplicates).toBe(1);
  expect((await tool({ client_event_id: "bad " })).error.code).toBe(-32602);
  expect((await tool({ session_external_id: 123 })).error.code).toBe(-32602);
  expect(f.keys.size).toBe(1);
});

// Exercise the shipped CLI and route together. The database and authorization above remain fixtures.
it("recovers a lost response through the real HTTP handler after scope and identity holds", async () => {
  const { execFile } = await import("node:child_process");
  const { createServer } = await import("node:http");
  const { tmpdir } = await import("node:os");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const cwd = mkdtempSync(join(tmpdir(), "poggle-handler-"));
  const replies: number[] = [];
  let drop = true;
  const receiver = createServer(async (req, res) => {
    if (req.url !== "/api/v1/relay/events") return res.end("{}");
    let raw = "";
    for await (const part of req) raw += part;
    const response = await events(post(JSON.parse(raw)));
    replies.push(response.status);
    if (drop) {
      drop = false;
      return res.destroy();
    }
    res.writeHead(response.status, { "content-type": "application/json" });
    res.end(await response.text());
  });
  try {
    receiver.listen(0, "127.0.0.1");
    await once(receiver, "listening");
    const address = receiver.address();
    if (!address || typeof address === "string") throw Error("No local receiver");
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, NODE_ENV: "test", HOME: cwd, POGGLE_ACCOUNT: "alpha",
      POGGLE_PROJECT: "project", POGGLE_TOKEN: "synthetic",
      POGGLE_API_URL: "http://127.0.0.1:" + address.port,
    };
    const run = (...args: string[]) => new Promise<string>((resolve, reject) => {
      const child = execFile(process.execPath, [join(process.cwd(), "cli/poggle.mjs"), ...args],
        { env, cwd, timeout: 6000 }, (err, out) => err ? reject(err) : resolve(out));
      child.stdin?.end(JSON.stringify({ session_id: "runtime", tool_name: "Read" }));
    });
    const status = async (command = "status") => JSON.parse(await run(command, "--json"));

    await run("hook", "PreToolUse");
    await run("log", "note", "A");
    expect(f.keys.size).toBe(1);
    expect(await status()).toMatchObject({ pending: 1, state: "evidence_unknown" });
    f.write = false;
    expect(await status("retry")).toMatchObject({ pending: 1, state: "access" });
    await run("log", "note", "B");
    expect(replies).toEqual([202, 401]);
    f.write = true;
    f.label = "beta";
    expect(await status("retry")).toMatchObject({ pending: 2, state: "conflict" });
    expect(f.keys.size).toBe(1);
    f.label = "alpha";
    const committed = [...records.values()][0];
    const initial = committed.summary;
    committed.summary = "private earlier version";
    const held = await status("retry");
    expect(held).toMatchObject({ pending: 2, state: "evidence_conflict" });
    expect(JSON.stringify(held)).not.toContain("private earlier version");
    await run("end");
    expect(await status()).toMatchObject({ pending: 2, state: "evidence_conflict" });
    expect(f.keys.size).toBe(1);
    committed.summary = initial;
    fault = "storage";
    expect(await status("retry")).toMatchObject({ pending: 2, state: "evidence_unknown" });
    fault = "";
    expect(await status("retry")).toMatchObject({ pending: 0, session_id: "local-session" });
    expect(f.keys.size).toBe(2);
    f.label = "beta";
    await run("log", "note", "C");
    expect(await status()).toMatchObject({ pending: 1, state: "conflict" });
    f.label = "alpha";
    expect(await status("retry")).toMatchObject({ pending: 0, state: "empty" });
    expect(await status("retry")).toMatchObject({ pending: 0 });
    expect(replies).toEqual([202, 401, 409, 409, 409, 202, 409, 202]);
    expect(f.keys.size).toBe(3);
  } finally {
    receiver.closeAllConnections();
    receiver.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 20000);

it.each([checkin, transcripts])("checks cached identity before advancing a cursor", async (route) => {
  const cached = { session_id: row().id, content: "synthetic", expected_session: session };
  for (const delta of [{ account_label: "beta" }, { external_id: "other" }, { project: "elsewhere" }]) {
    expect((await route(post({ ...cached, expected_session: { ...session, ...delta } }))).status).toBe(409);
  }
  expect((await route(post({ ...cached, session_id: undefined, session }))).status).toBe(400);
  expect((await route(post(cached))).status).toBe(route === checkin ? 200 : 202);
  f.workspace = "other";
  expect((await route(post(cached))).status).toBe(400);
  expect(f.writes + f.keys.size).toBe(0);
});


const submit = (...items: object[]) => events(post({ session_id: row().id, events: items }));
const original = {
  ...batch[0], occurred_at: "2026-01-01T00:00:00Z",
  payload: { a: 1, b: [true, 2] }, files: ["first", "second"],
};

it("matches normalized evidence including nested keys and equivalent timestamps", async () => {
  for (const key of ["event-one", "id,with,commas", "a()b", "key with space"]) {
    expect((await submit({ ...original, client_event_id: key })).status).toBe(202);
    const replay = await submit({ ...original, client_event_id: key, summary: " fixture ",
      occurred_at: "2025-12-31T19:00:00-05:00", payload: { b: [true, 2], a: 1 } });
    expect((await replay.json()).data).toMatchObject({ accepted: 0, duplicates: 1 });
  }
  expect(records.size).toBe(4);
});

it.each([
  { summary: "private correction" }, { event_type: "decision" }, { files: ["second", "first"] },
  { payload: { a: 1, b: [true, 3] } }, { actor: "user" }, { tool_name: "Read" },
  { tokens_in: 10 }, { tokens_out: 11 }, { cost_usd: 0.5 }, { importance: 5 },
  { occurred_at: "2026-01-02T00:00:00Z" },
])("holds changed normalized evidence %j", async (delta) => {
  await submit(original);
  const saved = structuredClone(records.get("event-one"));
  const result = await submit({ ...original, ...delta });
  expect(result.status).toBe(409);
  const body = await result.json();
  expect(body.error_code).toBe("evidence_conflict");
  expect(JSON.stringify(body)).not.toMatch(/correction|fixture|event-one/);
  expect(records.get("event-one")).toEqual(saved);
  expect((await submit(original)).status).toBe(202);
});

it("uses the same hold across hosted MCP and HTTP without leaking either summary", async () => {
  await submit(batch[0]);
  const result = await tool({ summary: "private correction" });
  expect(result.error.code).toBe(-32009);
  expect(result.error.data.code).toBe("evidence_conflict");
  expect(result.error.message).toContain("evidence");
  expect(JSON.stringify(result)).not.toMatch(/correction|fixture|event-one/);
  expect((await tool({})).result.structuredContent.duplicates).toBe(1);
});

it.each(["missing", "storage", "throws", "multiple", "foreign", "scrubbed"])("holds uncertain receipts on %s", async (mode) => {
  await submit(batch[0]);
  fault = mode;
  const saved = records.get("event-one")!;
  if (mode === "foreign") saved.workspace_id = "elsewhere";
  if (mode === "scrubbed") saved.redacted_at = "2026-01-02T00:00:00Z";
  const reply = await submit(batch[0]);
  expect(reply.status).toBe(409);
  expect((await reply.json()).error_code).toBe("evidence_unknown");
  const result = await tool({});
  expect(result.error.code).toBe(-32009);
  expect(result.error.data.code).toBe("evidence_unknown");
  expect(JSON.stringify(result)).not.toContain("private diagnostic");
  expect(records.size).toBe(1);
});

it("holds the complete batch on an existing conflict and resumes after reconciliation", async () => {
  await submit(original);
  const other = { ...original, client_event_id: "two" };
  expect((await submit(other, { ...original, summary: "changed" })).status).toBe(409);
  expect(records.size).toBe(1);
  const result = await submit(other, original);
  expect((await result.json()).data).toMatchObject({ accepted: 1, duplicates: 1 });
  expect(records.size).toBe(2);
});

it.each([
  [{ summary: "x".repeat(1900) + "a" }, { summary: "x".repeat(1900) + "b" }],
  [{ tool_name: "q".repeat(201) }, { tool_name: "q".repeat(202) }],
  [{ files: Array(51).fill("a") }, { files: [...Array(50).fill("a"), "b"] }],
  [{ payload: { password: "one" } }, { payload: { password: "two" } }],
  [{ payload: { truncated: true } }, { payload: { truncated: true } }],
])("holds ambiguous comparisons after loss of detail", async (first, changed) => {
  expect((await submit({ ...original, ...first })).status).toBe(202);
  const reply = await submit({ ...original, ...changed });
  expect(reply.status).toBe(409);
  expect((await reply.json()).error_code).toBe("evidence_unknown");
  expect(records.size).toBe(1);
});

it("verifies every skipped key across a full batch without depending on row order", async () => {
  const items = Array.from({ length: 200 }, (_, i) => ({
    ...original, client_event_id: "item-" + i, summary: "observation " + i,
  }));
  expect((await submit(...items)).status).toBe(202);
  const replay = await submit(...items.reverse());
  expect((await replay.json()).data).toMatchObject({ accepted: 0, duplicates: 200 });
  items[199].summary = "different";
  expect((await submit(...items)).status).toBe(409);
  expect(records.size).toBe(200);
});

it("keeps the proven event sequence when the session summary lags the append", async () => {
  await submit(original);
  fault = "stale";
  const replay = await submit(original);
  expect((await replay.json()).data).toMatchObject({ duplicates: 1, last_sequence: 1 });
  records.get("event-one")!.sequence = 0;
  expect((await submit(original)).status).toBe(409);
});

it.each(["P4001", "P4002", "PGRST202", "42883", "42501"])(
  "holds a rejected append (%s) without fanout or fallback and recovers once", async code => {
    fault = "rpc:" + code;
    const reason = code === "P4001" ? "evidence_conflict" : "evidence_unknown";
    const sibling = { ...original, client_event_id: "sibling", importance: 5 };
    const response = await submit(sibling, original);
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error_code).toBe(reason);
    expect(JSON.stringify(body)).not.toContain("private diagnostic");
    const result = await tool({});
    expect(result.error).toMatchObject({ code: -32009, data: { code: reason } });
    expect(JSON.stringify(result)).not.toContain("private diagnostic");
    expect(records.size).toBe(0);
    expect(f.notify).not.toHaveBeenCalled();
    expect(f.broadcast).not.toHaveBeenCalled();
    expect(f.schedule).not.toHaveBeenCalled();

    fault = "";
    expect((await (await submit(sibling)).json()).data.accepted).toBe(1);
    expect((await (await submit(sibling)).json()).data.duplicates).toBe(1);
    expect(f.notify).toHaveBeenCalledTimes(2); // session.event and session.attention
    expect(f.broadcast).toHaveBeenCalledTimes(1);
    expect(f.schedule).toHaveBeenCalledTimes(1);
  },
);

it("validates receipt requests and correlates retries without creating new effects", async () => {
  const nonce = "61cda508-8307-41d0-96a4-60ca97fa9df6";
  for (const receipt_nonce of [null, {}, "invalid", nonce + "0"]) {
    expect((await events(post({ session, events: batch, receipt_nonce }))).status).toBe(400);
  }
  expect((await events(post({ session, events: [{}], receipt_nonce: nonce }))).status).toBe(400);
  expect(f.lookups + f.keys.size).toBe(0);
  const send = async (receipt_nonce?: string) =>
    (await (await events(post({ session, events: batch, receipt_nonce }))).json()).data;
  const first = await send(nonce);
  expect(first.receipt).toMatch(/^v1:[a-f0-9]{64}$/);
  const again = await send(nonce.slice(0, -1) + "7");
  expect(again.duplicates).toBe(1);
  expect(again.receipt).not.toBe(first.receipt);
  expect(await send()).not.toHaveProperty("receipt");
  expect(f.keys.size).toBe(1);
});
