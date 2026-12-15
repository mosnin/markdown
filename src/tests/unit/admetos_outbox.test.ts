import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/inngest/client", () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { BusTokenCache, admetosBusConfig, busEventId } from "@/lib/admetos/bus";
import { poggleUrn } from "@/lib/admetos/objects";
import { inngest } from "@/lib/inngest/client";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  PUBLISHED_LOG_IMPORTANCE,
  scheduleAdmetosEvent,
} from "@/server/services/admetos_bus_service";
import {
  OUTBOX_BACKOFF_BASE_MS,
  OUTBOX_LEASE_MS,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_RETENTION_MS,
  drainAdmetosOutbox,
  outboxBackoffMs,
  outboxErrorText,
  outboxKey,
  pruneAdmetosOutbox,
  publishFromOutbox,
  type OutboxDeps,
  type OutboxRow,
} from "@/server/services/admetos_outbox_service";

/**
 * The Admetos outbox, offline: a fake PostgREST client over in-memory tables
 * that applies each update's filters in one step (as one UPDATE statement
 * does), a fake token endpoint and bus, and a clock the test moves.
 */

const WS = "55555555-5555-4555-8555-555555555555";
const OWNER = "66666666-6666-4666-8666-666666666666";
const NOTE = "44444444-4444-4444-8444-444444444444";
const NOTE_2 = "77777777-7777-4777-8777-777777777777";
const CREATED = Date.parse("2026-12-07T08:00:00.000Z");
const T0 = Date.parse("2026-12-07T08:00:01.000Z");

const BUS_ENV = {
  ADMETOS_EVENTS_URL: "https://events.admetos.test",
  ADMETOS_ISSUER: "https://accounts.admetos.test",
  ADMETOS_CLIENT_ID: "poggle-web",
  ADMETOS_CLIENT_SECRET: "placeholder",
};

// ─── A fake PostgREST client ────────────────────────────────────────────────

type Row = Record<string, unknown>;
type Pred = (r: Row) => boolean;

function cmp(a: unknown, b: unknown): number {
  return typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
}

function fakeDb(tables: Record<string, Row[]>) {
  let seq = 0;
  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const preds: Pred[] = [];
    let op: { kind: "select" } | { kind: "update"; patch: Row } | { kind: "delete" } = { kind: "select" };
    let order: { col: string; asc: boolean } | null = null;
    let limit = Infinity;
    const run = (): Row[] => {
      const hit = rows.filter((r) => preds.every((p) => p(r)));
      if (op.kind === "update") {
        for (const r of hit) Object.assign(r, op.patch);
        return hit.map((r) => ({ ...r }));
      }
      if (op.kind === "delete") {
        for (const r of hit) rows.splice(rows.indexOf(r), 1);
        return hit;
      }
      const sorted = order ? [...hit].sort((a, b) => (order!.asc ? 1 : -1) * cmp(a[order!.col], b[order!.col])) : hit;
      return sorted.slice(0, limit).map((r) => structuredClone(r));
    };
    const q = {
      select: () => q,
      update: (patch: Row) => ((op = { kind: "update", patch }), q),
      delete: () => ((op = { kind: "delete" }), q),
      eq: (c: string, v: unknown) => (preds.push((r) => r[c] === v), q),
      is: (c: string, v: null) => (preds.push((r) => (r[c] ?? null) === v), q),
      not: (c: string, _op: "is", v: null) => (preds.push((r) => (r[c] ?? null) !== v), q),
      lt: (c: string, v: unknown) => (preds.push((r) => r[c] != null && cmp(r[c], v) < 0), q),
      lte: (c: string, v: unknown) => (preds.push((r) => r[c] != null && cmp(r[c], v) <= 0), q),
      order: (col: string, o: { ascending: boolean }) => ((order = { col, asc: o.ascending }), q),
      limit: (n: number) => ((limit = n), q),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (resolve: (v: { data: Row[]; error: null }) => unknown, reject?: (e: unknown) => unknown) => {
        try {
          return Promise.resolve({ data: run(), error: null }).then(resolve, reject);
        } catch (e) {
          return Promise.reject(e).then(resolve, reject);
        }
      },
    };
    return q;
  };
  const insertOutbox = (event: "note.created" | "revision.recorded", recordId: string, at: number, now: number, over: Partial<OutboxRow> = {}) => {
    // What the trigger writes, in the same transaction as the change.
    const row: OutboxRow = {
      id: `ob-${++seq}`,
      org_id: "org_1",
      type: event,
      subject: poggleUrn(event === "note.created" ? "note" : "revision", recordId),
      data: { workspaceId: WS, event, recordId, at },
      traceparent: null,
      idempotency_key: outboxKey(event, recordId, at),
      attempts: 0,
      next_attempt_at: new Date(now + 60_000).toISOString(),
      sent_at: null,
      last_error: null,
      created_at: new Date(now).toISOString(),
      ...over,
    };
    tables.admetos_outbox!.push(row as unknown as Row);
    return row;
  };
  return { client: { from } as never, tables, insertOutbox };
}

function world() {
  return fakeDb({
    workspaces: [{ id: WS, owner_id: OWNER }],
    admetos_identities: [{ user_id: OWNER, org_id: "org_1" }],
    notes: [
      { id: NOTE, title: "Runbook", status: "active", created_at: new Date(CREATED).toISOString(), boxes: { workspace_id: WS } },
      { id: NOTE_2, title: "Plan", status: "active", created_at: new Date(CREATED).toISOString(), boxes: { workspace_id: WS } },
    ],
    admetos_outbox: [],
  });
}

function outbox(db: ReturnType<typeof world>): OutboxRow[] {
  return db.tables.admetos_outbox as unknown as OutboxRow[];
}

// ─── A fake issuer and bus ──────────────────────────────────────────────────

function fakeBus(statuses: number[] = []) {
  const posts: Array<{ id: string; type: string; traceparent: string | null }> = [];
  let clock = T0;
  const busFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    await Promise.resolve(); // let concurrent senders interleave
    if (req.url.endsWith("/oauth2/token")) return Response.json({ access_token: "machine", expires_in: 3600 });
    const env = JSON.parse(await req.text()).events[0];
    posts.push({ id: env.id, type: env.type, traceparent: req.headers.get("traceparent") });
    const status = statuses.length ? statuses.shift()! : 202;
    return status === 202 ? new Response(null, { status }) : new Response("upstream SECRET detail", { status });
  }) as typeof fetch;
  const deps = (): OutboxDeps => ({
    cfg: admetosBusConfig(BUS_ENV)!,
    fetch: busFetch,
    now: () => clock,
    cache: new BusTokenCache(),
  });
  return {
    posts,
    deps,
    at: (ms: number) => {
      clock = ms;
    },
    now: () => clock,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("outbox recovery", () => {
  it("sends a change whose process died after the commit, before any send", async () => {
    const db = world();
    const bus = fakeBus();
    db.insertOutbox("note.created", NOTE, CREATED, T0); // committed; the request never got further
    const deps = bus.deps();

    // Inside the fast path's minute the drain leaves it alone.
    expect((await drainAdmetosOutbox(db.client, deps, bus.now)).claimed).toBe(0);
    expect(bus.posts).toHaveLength(0);

    bus.at(T0 + 61_000);
    const result = await drainAdmetosOutbox(db.client, deps, bus.now);
    expect(result).toMatchObject({ claimed: 1, published: 1 });
    expect(bus.posts.map(({ id, type }) => ({ id, type }))).toEqual([
      { id: await busEventId(CREATED, "note.created", NOTE), type: "com.admetos.poggle.note.created" },
    ]);
    const [row] = outbox(db);
    expect(row!.sent_at).toBe(new Date(T0 + 61_000).toISOString());
    expect(row!.attempts).toBe(1);
    expect(row!.last_error).toBeNull();

    // Nothing left to send.
    bus.at(T0 + 10 * 60_000);
    expect((await drainAdmetosOutbox(db.client, deps, bus.now)).claimed).toBe(0);
    expect(bus.posts).toHaveLength(1);
  });

  it("continues the trace stored on the row", async () => {
    const db = world();
    const bus = fakeBus();
    const parent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    db.insertOutbox("note.created", NOTE, CREATED, T0, { traceparent: parent });
    bus.at(T0 + 61_000);
    await drainAdmetosOutbox(db.client, bus.deps(), bus.now);
    expect(bus.posts[0]!.traceparent).toBe(parent);
  });
});

describe("claims", () => {
  it("two drains running at once send each row once", async () => {
    const db = world();
    const bus = fakeBus();
    db.insertOutbox("note.created", NOTE, CREATED, T0);
    db.insertOutbox("note.created", NOTE_2, CREATED, T0);
    bus.at(T0 + 61_000);
    const [a, b] = await Promise.all([
      drainAdmetosOutbox(db.client, bus.deps(), bus.now),
      drainAdmetosOutbox(db.client, bus.deps(), bus.now),
    ]);
    expect(a.claimed + b.claimed).toBe(2);
    expect(bus.posts).toHaveLength(2);
    expect(new Set(bus.posts.map((p) => p.id)).size).toBe(2);
    expect(outbox(db).every((r) => r.attempts === 1 && r.sent_at)).toBe(true);
  });

  it("the fast path and the drain racing for one row send it once", async () => {
    const db = world();
    const bus = fakeBus();
    db.insertOutbox("note.created", NOTE, CREATED, T0, { next_attempt_at: new Date(T0).toISOString() });
    const [fast, drained] = await Promise.all([
      publishFromOutbox(db.client, { workspaceId: WS, event: "note.created", recordId: NOTE }, bus.deps()),
      drainAdmetosOutbox(db.client, bus.deps(), bus.now),
    ]);
    expect([fast === "published" ? 1 : 0, drained.published].reduce((x, y) => x + y)).toBe(1);
    expect(bus.posts).toHaveLength(1);
  });

  it("a held claim keeps the drain off the row until its lease ends", async () => {
    const db = world();
    const bus = fakeBus();
    // A sender claimed it and died mid-send.
    db.insertOutbox("note.created", NOTE, CREATED, T0, {
      attempts: 1,
      next_attempt_at: new Date(T0 + OUTBOX_LEASE_MS).toISOString(),
    });
    expect((await drainAdmetosOutbox(db.client, bus.deps(), bus.now)).claimed).toBe(0);
    bus.at(T0 + OUTBOX_LEASE_MS);
    expect((await drainAdmetosOutbox(db.client, bus.deps(), bus.now)).published).toBe(1);
    expect(outbox(db)[0]!.attempts).toBe(2);
  });

  it("the fast path only takes a row nobody has tried", async () => {
    const db = world();
    const bus = fakeBus();
    db.insertOutbox("note.created", NOTE, CREATED, T0, { attempts: 1, next_attempt_at: new Date(T0).toISOString() });
    expect(await publishFromOutbox(db.client, { workspaceId: WS, event: "note.created", recordId: NOTE }, bus.deps())).toBe("skipped");
    expect(await publishFromOutbox(db.client, { workspaceId: "other", event: "note.created", recordId: NOTE_2 }, bus.deps())).toBe("skipped");
    expect(bus.posts).toHaveLength(0);
  });
});

describe("backoff and dead letters", () => {
  it("backs off exponentially and keeps the row as a dead letter after the last attempt", async () => {
    const db = world();
    const bus = fakeBus(Array(OUTBOX_MAX_ATTEMPTS + 2).fill(503));
    const error = vi.spyOn(logger, "error").mockImplementation(() => undefined as never);
    const row = db.insertOutbox("note.created", NOTE, CREATED, T0);
    let clock = T0 + 61_000;
    const waits: number[] = [];
    for (let attempt = 1; attempt <= OUTBOX_MAX_ATTEMPTS; attempt++) {
      bus.at(clock);
      const r = await drainAdmetosOutbox(db.client, bus.deps(), bus.now);
      expect(r.claimed).toBe(1);
      const now = outbox(db)[0]!;
      expect(now.attempts).toBe(attempt);
      expect(now.sent_at).toBeNull();
      expect(now.last_error).toBe("bus answered HTTP 503");
      if (attempt < OUTBOX_MAX_ATTEMPTS) {
        const next = Date.parse(now.next_attempt_at!);
        waits.push(next - clock);
        // Not due a millisecond early.
        bus.at(next - 1);
        expect((await drainAdmetosOutbox(db.client, bus.deps(), bus.now)).claimed).toBe(0);
        clock = next;
      } else {
        expect(now.next_attempt_at).toBeNull();
        expect(r.dead).toBe(1);
      }
    }
    expect(waits).toEqual(Array.from({ length: OUTBOX_MAX_ATTEMPTS - 1 }, (_, i) => OUTBOX_BACKOFF_BASE_MS * 2 ** i));
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ outboxId: row.id, attempts: OUTBOX_MAX_ATTEMPTS }),
      "admetos outbox: dead letter, no more attempts",
    );

    // A dead letter is never claimed again.
    bus.at(clock + 30 * 24 * 60 * 60_000);
    expect((await drainAdmetosOutbox(db.client, bus.deps(), bus.now)).claimed).toBe(0);
    expect(bus.posts).toHaveLength(OUTBOX_MAX_ATTEMPTS);
    expect(outbox(db)).toHaveLength(1);
  });

  it("dead-letters a row whose last sender never answered", async () => {
    const db = world();
    const bus = fakeBus();
    const error = vi.spyOn(logger, "error").mockImplementation(() => undefined as never);
    const row = db.insertOutbox("note.created", NOTE, CREATED, T0, {
      attempts: OUTBOX_MAX_ATTEMPTS,
      next_attempt_at: new Date(T0).toISOString(),
      last_error: "bus answered HTTP 503",
    });
    const r = await drainAdmetosOutbox(db.client, bus.deps(), bus.now);
    expect(r).toMatchObject({ claimed: 0, dead: 1 });
    expect(bus.posts).toHaveLength(0);
    expect(outbox(db)[0]).toMatchObject({ next_attempt_at: null, sent_at: null });
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ outboxId: row.id }), expect.any(String));
  });

  it("the backoff is capped", () => {
    expect(outboxBackoffMs(1)).toBe(OUTBOX_BACKOFF_BASE_MS);
    expect(outboxBackoffMs(40)).toBe(6 * 60 * 60_000);
  });

  it("settles a refusal without retrying, in its own words", async () => {
    const db = world();
    const bus = fakeBus([400]);
    vi.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    db.insertOutbox("note.created", NOTE, CREATED, T0);
    bus.at(T0 + 61_000);
    expect((await drainAdmetosOutbox(db.client, bus.deps(), bus.now)).settled).toBe(1);
    const row = outbox(db)[0]!;
    expect(row.sent_at).not.toBeNull();
    expect(row.last_error).toBe("not published: bus refused with HTTP 400");
    expect(JSON.stringify(outbox(db))).not.toContain("SECRET");
    expect(outboxErrorText({ kind: "retry", reason: "bus unreachable: getaddrinfo ENOTFOUND internal.host" })).toBe("bus unreachable");
  });

  it("settles a row for a record that is gone, and every due row while the bus is off", async () => {
    const db = world();
    const bus = fakeBus();
    db.tables.notes = db.tables.notes!.filter((n) => n.id !== NOTE);
    db.insertOutbox("note.created", NOTE, CREATED, T0);
    db.insertOutbox("note.created", NOTE_2, CREATED, T0);
    bus.at(T0 + 61_000);
    await drainAdmetosOutbox(db.client, null, bus.now);
    expect(outbox(db).map((r) => r.last_error)).toEqual([
      "not published: bus not configured",
      "not published: bus not configured",
    ]);
    const other = world();
    other.tables.notes = other.tables.notes!.filter((n) => n.id !== NOTE);
    other.insertOutbox("note.created", NOTE, CREATED, T0);
    await drainAdmetosOutbox(other.client, bus.deps(), () => T0 + 61_000);
    expect(outbox(other)[0]!.last_error).toBe("not published: record gone or not publishable");
    expect(bus.posts).toHaveLength(0);
  });
});

describe("idempotency", () => {
  it("a resend carries the same key and CloudEvents id, even after the record changed", async () => {
    const db = world();
    const bus = fakeBus([503]);
    const row = db.insertOutbox("note.created", NOTE, CREATED, T0);
    expect(row.idempotency_key).toBe(`note.created:${NOTE}:${CREATED}`);
    bus.at(T0 + 61_000);
    await drainAdmetosOutbox(db.client, bus.deps(), bus.now);
    // The record changes between the two sends.
    Object.assign(db.tables.notes!.find((n) => n.id === NOTE)!, { title: "Renamed", created_at: "2026-12-08T00:00:00.000Z" });
    bus.at(Date.parse(outbox(db)[0]!.next_attempt_at!));
    await drainAdmetosOutbox(db.client, bus.deps(), bus.now);
    expect(bus.posts).toHaveLength(2);
    expect(bus.posts[1]!.id).toBe(bus.posts[0]!.id);
    expect(bus.posts[0]!.id).toBe(await busEventId(CREATED, "note.created", NOTE));
    expect(outbox(db)[0]!.idempotency_key).toBe(row.idempotency_key);
    expect(outbox(db)[0]!.sent_at).not.toBeNull();
  });
});

describe("retention", () => {
  it("prunes rows sent more than seven days ago and keeps every unsent row", async () => {
    const db = world();
    const now = T0 + 30 * 24 * 60 * 60_000;
    const day = 24 * 60 * 60_000;
    db.insertOutbox("note.created", NOTE, CREATED, T0, { sent_at: new Date(now - OUTBOX_RETENTION_MS - 1).toISOString(), next_attempt_at: null });
    const recent = db.insertOutbox("note.created", NOTE, CREATED + 1, T0, { sent_at: new Date(now - day).toISOString(), next_attempt_at: null });
    const pending = db.insertOutbox("note.created", NOTE, CREATED + 2, T0, { created_at: new Date(T0 - 60 * day).toISOString() });
    const dead = db.insertOutbox("note.created", NOTE_2, CREATED, T0, { attempts: OUTBOX_MAX_ATTEMPTS, next_attempt_at: null, last_error: "bus answered HTTP 503" });
    expect(await pruneAdmetosOutbox(db.client, now)).toBe(1);
    expect(outbox(db).map((r) => r.id).sort()).toEqual([recent.id, pending.id, dead.id].sort());
  });
});

describe("scheduleAdmetosEvent", () => {
  const send = vi.mocked(inngest.send);
  const parent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
  let db: ReturnType<typeof world>;

  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue({ ids: [] } as never);
    db = world();
    vi.mocked(createAdminClient).mockReturnValue(db.client);
    for (const [k, v] of Object.entries(BUS_ENV)) vi.stubEnv(k, v);
  });

  it("is inert while the bus is off", async () => {
    vi.stubEnv("ADMETOS_EVENTS_URL", "");
    db.insertOutbox("note.created", NOTE, CREATED, T0);
    expect(await scheduleAdmetosEvent({ workspaceId: WS, event: "note.created", recordId: NOTE })).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the request's trace on the queued row and hands it to Inngest", async () => {
    db.insertOutbox("note.created", NOTE, CREATED, T0);
    expect(await scheduleAdmetosEvent({ workspaceId: WS, event: "note.created", recordId: NOTE, traceparent: parent })).toBe(true);
    expect(outbox(db)[0]!.traceparent).toBe(parent);
    expect(send).toHaveBeenCalledWith({
      name: "admetos/publish",
      data: { workspaceId: WS, event: "note.created", recordId: NOTE, traceparent: parent },
    });
  });

  it("still counts the change as queued when Inngest is down", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    send.mockRejectedValue(new Error("ingest down"));
    db.insertOutbox("note.created", NOTE, CREATED, T0);
    expect(await scheduleAdmetosEvent({ workspaceId: WS, event: "note.created", recordId: NOTE })).toBe(true);
    expect(outbox(db)[0]!.sent_at).toBeNull(); // the drain sends it
  });

  it("does nothing when the change was not queued, and never throws", async () => {
    expect(await scheduleAdmetosEvent({ workspaceId: WS, event: "note.created", recordId: NOTE })).toBe(false);
    expect(send).not.toHaveBeenCalled();
    vi.spyOn(logger, "error").mockImplementation(() => undefined as never);
    vi.mocked(createAdminClient).mockImplementation(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
    });
    expect(await scheduleAdmetosEvent({ workspaceId: WS, event: "note.created", recordId: NOTE })).toBe(false);
  });
});

// ─── The migration ──────────────────────────────────────────────────────────

describe("outbox migration", () => {
  const DIR = path.resolve(process.cwd(), "supabase/migrations");
  const sql = fs.readFileSync(path.join(DIR, "20261211000001_admetos_outbox.sql"), "utf8");

  it("runs after the Admetos migrations it builds on", () => {
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
    const at = files.indexOf("20261211000001_admetos_outbox.sql");
    expect(at).toBeGreaterThan(files.indexOf("20261210000001_admetos_person_erased.sql"));
    expect(files.indexOf("20261210000001_admetos_person_erased.sql")).toBeGreaterThan(-1);
  });

  it("declares the outbox closed to end users, keyed on the change", () => {
    for (const col of ["org_id", "type", "subject", "data", "traceparent", "idempotency_key", "attempts", "next_attempt_at", "sent_at", "last_error", "created_at"]) {
      expect(sql).toMatch(new RegExp(`\\n  ${col}\\s+`));
    }
    expect(sql).toMatch(/idempotency_key text\s+NOT NULL UNIQUE/);
    expect(sql).toContain("REVOKE ALL ON public.admetos_outbox FROM anon, authenticated;");
    expect(sql).toContain("apply_identity_gate('public.admetos_outbox'::regclass)");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.admetos_outbox_enqueue(uuid, text, text, uuid, timestamptz)");
  });

  it("writes the same key, subject and threshold as the app", () => {
    expect(sql).toContain("p_type || ':' || p_record_id::text || ':' || v_at::text");
    expect(outboxKey("note.created", NOTE, CREATED)).toBe(`note.created:${NOTE}:${CREATED}`);
    expect(sql).toContain("'urn:admetos:poggle:' || p_kind || ':' || p_record_id::text");
    expect(poggleUrn("note", NOTE)).toBe(`urn:admetos:poggle:note:${NOTE}`);
    expect(sql).toContain(`WHEN (NEW.importance >= ${PUBLISHED_LOG_IMPORTANCE})`);
    expect(sql).toContain("ON CONFLICT (idempotency_key) DO NOTHING");
  });

  it("queues inside the change's transaction and never fails it", () => {
    for (const t of ["agent_sessions_admetos_started", "agent_sessions_admetos_ended", "session_events_admetos_created", "notes_admetos_created"]) {
      expect(sql).toContain(`CREATE TRIGGER ${t}`);
    }
    const enqueue = sql.slice(sql.indexOf("FUNCTION public.admetos_outbox_enqueue("), sql.indexOf("$$;", sql.indexOf("FUNCTION public.admetos_outbox_enqueue(")));
    expect(enqueue).toMatch(/EXCEPTION WHEN OTHERS THEN\s+--[^\n]*\n[^\n]*\n\s+RAISE WARNING/);
    expect(enqueue).toContain("now() + interval '1 minute'");
  });
});

describe("workspace journal delivery", () => {
  it.each(["active", "revoked", "moved"] as const)("publishes only authorized metadata when %s", async (mode) => {
    const db = world();
    const bus = fakeBus();
    db.tables.record_notices = [{ id: NOTE, workspace_id: WS, org_id: "org_1", origin: "custom",
      seq: 2, created_at: new Date(CREATED).toISOString(), stream: "private-stream", title: "secret" }];
    db.tables.record_publications = mode === "revoked" ? [] :
      [{workspace_id: WS, org_id:"org_1", origin:"custom"}];
    db.insertOutbox("revision.recorded", NOTE, CREATED, T0);
    if (mode === "moved") db.tables.admetos_identities![0]!.org_id = "org_2";
    bus.at(T0 + 61000);
    const result = await drainAdmetosOutbox(db.client, bus.deps(), bus.now);
    expect(result.published).toBe(mode === "active" ? 1 : 0);
    expect(bus.posts).toHaveLength(result.published);
    if (mode === "active") {
      expect(bus.posts[0]?.type).toBe("com.admetos.poggle.revision.recorded");
      expect(JSON.stringify(bus.posts)).not.toMatch(/private-stream|secret/);
    }
  });
});
