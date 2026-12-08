import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/inngest/client", () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import {
  OUTBOX_LEASE_MS,
  OUTBOX_RETENTION_MS,
  claimOutboxRow,
  outboxKey,
  pendingOutboxRow,
  pruneAdmetosOutbox,
  type OutboxRow,
} from "@/server/services/admetos_outbox_service";
import {
  connect,
  databaseUrl,
  endSession,
  insertLogEntry,
  insertNote,
  insertSession,
  makeWorld,
  outboxFor,
  outboxTotal,
  postgrest,
  type World,
} from "./helpers";

/**
 * supabase/migrations/20261211000001_admetos_outbox.sql against a real
 * PostgreSQL 16 with every migration applied: the triggers, their
 * transaction, the claim the drain and the fast path share, and retention.
 */

const ORG = "org_outbox_test";

describe.skipIf(!databaseUrl())("admetos outbox (PostgreSQL)", () => {
  let a: Client;
  let b: Client;
  let world: World;

  beforeAll(async () => {
    a = await connect();
    b = await connect();
    world = await makeWorld(a, ORG);
  });

  afterAll(async () => {
    await a?.end();
    await b?.end();
  });

  describe("triggers", () => {
    it("queues session.started in the transaction that inserts the session", async () => {
      const before = await outboxTotal(a);
      await a.query("BEGIN");
      const id = await insertSession(a, world);
      const inside = await outboxFor(a, id);
      expect(await outboxTotal(a)).toBe(before + 1);
      // Another connection cannot see it until the session commits.
      expect(await outboxFor(b, id)).toHaveLength(0);
      await a.query("COMMIT");

      expect(inside).toHaveLength(1);
      const row = inside[0]!;
      const { rows } = await a.query<{ at: string }>(
        "SELECT floor(extract(epoch FROM started_at) * 1000)::bigint::text AS at FROM public.agent_sessions WHERE id = $1",
        [id],
      );
      const at = Number(rows[0]!.at);
      expect(row).toMatchObject({
        org_id: ORG,
        type: "session.started",
        subject: `urn:admetos:poggle:session:${id}`,
        data: { workspaceId: world.workspaceId, event: "session.started", recordId: id, at },
        idempotency_key: outboxKey("session.started", id, at),
        traceparent: null,
        attempts: 0,
        sent_at: null,
        last_error: null,
      });
      // Due a minute out: the request's fast path goes first.
      expect(row.next_attempt_at!.getTime() - row.created_at.getTime()).toBe(60_000);
      expect(await outboxFor(b, id)).toHaveLength(1);
    });

    it("queues session.ended once, when the session ends", async () => {
      const id = await insertSession(a, world);
      await a.query("UPDATE public.agent_sessions SET status = 'idle' WHERE id = $1", [id]);
      expect((await outboxFor(a, id)).map((r) => r.type)).toEqual(["session.started"]);

      const before = await outboxTotal(a);
      await a.query("BEGIN");
      await endSession(a, id);
      expect(await outboxTotal(a)).toBe(before + 1);
      const inside = (await outboxFor(a, id)).filter((r) => r.type === "session.ended");
      expect(inside).toHaveLength(1);
      expect((await outboxFor(b, id)).filter((r) => r.type === "session.ended")).toHaveLength(0);
      await a.query("COMMIT");

      // A later update of an ended session queues nothing more.
      await a.query("UPDATE public.agent_sessions SET status = 'ended', title = 'Renamed' WHERE id = $1", [id]);
      expect(await outboxTotal(a)).toBe(before + 1);
      const rows = await outboxFor(a, id);
      expect(rows.map((r) => r.type).sort()).toEqual(["session.ended", "session.started"]);
      expect(rows.find((r) => r.type === "session.ended")!.subject).toBe(`urn:admetos:poggle:session:${id}`);
    });

    it("queues log_entry.created for importance 5 only, in the same transaction", async () => {
      const session = await insertSession(a, world);
      const before = await outboxTotal(a);
      await a.query("BEGIN");
      const published = await insertLogEntry(a, world, session, 5, 1);
      const quiet = await insertLogEntry(a, world, session, 4, 2);
      const inside = await outboxFor(a, published);
      expect(await outboxTotal(a)).toBe(before + 1);
      expect(await outboxFor(b, published)).toHaveLength(0);
      await a.query("COMMIT");

      expect(inside).toHaveLength(1);
      expect(inside[0]).toMatchObject({
        type: "log_entry.created",
        subject: `urn:admetos:poggle:log_entry:${published}`,
        org_id: ORG,
      });
      expect(await outboxFor(a, quiet)).toHaveLength(0);
    });

    it("queues note.created in the same transaction", async () => {
      const before = await outboxTotal(a);
      await a.query("BEGIN");
      const id = await insertNote(a, world);
      const inside = await outboxFor(a, id);
      expect(await outboxTotal(a)).toBe(before + 1);
      expect(await outboxFor(b, id)).toHaveLength(0);
      await a.query("COMMIT");

      expect(inside).toHaveLength(1);
      expect(inside[0]).toMatchObject({
        type: "note.created",
        subject: `urn:admetos:poggle:note:${id}`,
        org_id: ORG,
        data: { workspaceId: world.workspaceId, recordId: id },
      });
    });

    it("queues nothing for a workspace whose owner has no Admetos org", async () => {
      for (const org of [undefined, null]) {
        const before = await outboxTotal(a);
        const w = await makeWorld(a, org);
        const session = await insertSession(a, w);
        const entry = await insertLogEntry(a, w, session, 5);
        await endSession(a, session);
        const note = await insertNote(a, w);
        for (const id of [session, entry, note]) expect(await outboxFor(a, id)).toHaveLength(0);
        expect(await outboxTotal(a)).toBe(before);
      }
    });

    it("leaves no row when the change rolls back", async () => {
      const before = await outboxTotal(a);
      const id = randomUUID();
      await a.query("BEGIN");
      await insertSession(a, world, id);
      expect(await outboxFor(a, id)).toHaveLength(1);
      await a.query("ROLLBACK");
      expect(await outboxFor(a, id)).toHaveLength(0);

      // A statement that fails later in the transaction takes the row with it.
      const note = randomUUID();
      await a.query("BEGIN");
      await a.query("INSERT INTO public.notes (id, box_id, title, slug, path_cache) VALUES ($1, $2, 'N', 'n-rb', 'box/n-rb')", [
        note,
        world.boxId,
      ]);
      await expect(a.query("SELECT 1 / 0")).rejects.toThrow(/division by zero/);
      await a.query("ROLLBACK");
      expect(await outboxFor(a, note)).toHaveLength(0);
      expect(await outboxTotal(a)).toBe(before);
      const { rows } = await a.query("SELECT 1 FROM public.notes WHERE id = $1", [note]);
      expect(rows).toHaveLength(0);
    });

    it("commits the change without its event when queueing fails", async () => {
      const warnings: string[] = [];
      const onNotice = (n: { severity?: string; message?: string }) => {
        if (n.severity === "WARNING" && n.message) warnings.push(n.message);
      };
      a.on("notice", onNotice);
      await a.query(`
        CREATE FUNCTION pg_temp.outbox_refuses() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'outbox unavailable'; END $$`);
      await a.query(
        "CREATE TRIGGER outbox_refuses BEFORE INSERT ON public.admetos_outbox FOR EACH ROW EXECUTE FUNCTION pg_temp.outbox_refuses()",
      );
      let session = "";
      let note = "";
      try {
        session = await insertSession(a, world);
        note = await insertNote(a, world);
      } finally {
        await a.query("DROP TRIGGER outbox_refuses ON public.admetos_outbox");
        a.off("notice", onNotice);
      }

      // Both changes committed (autocommit), seen from another connection.
      const { rows } = await b.query(
        "SELECT (SELECT count(*) FROM public.agent_sessions WHERE id = $1)::int AS s, (SELECT count(*) FROM public.notes WHERE id = $2)::int AS n",
        [session, note],
      );
      expect(rows[0]).toEqual({ s: 1, n: 1 });
      expect(await outboxFor(b, session)).toHaveLength(0);
      expect(await outboxFor(b, note)).toHaveLength(0);
      expect(warnings).toEqual([
        `admetos outbox: session.started for session ${session} not queued (P0001)`,
        `admetos outbox: note.created for note ${note} not queued (P0001)`,
      ]);
    });

    it("keeps a valid PostgREST traceparent and ignores an unreadable header", async () => {
      await a.query("BEGIN");
      await a.query("SELECT set_config('request.headers', $1, true)", [
        JSON.stringify({ traceparent: "00-0AF7651916CD43DD8448EB211C80319C-B7AD6B7169203331-01" }),
      ]);
      const traced = await insertNote(a, world);
      await a.query("COMMIT");
      expect((await outboxFor(a, traced))[0]!.traceparent).toBe(
        "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
      );

      await a.query("BEGIN");
      await a.query("SELECT set_config('request.headers', 'not json', true)");
      const unreadable = await insertNote(a, world);
      await a.query("COMMIT");
      const rows = await outboxFor(a, unreadable);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.traceparent).toBeNull();
    });

    it("queues for a signed-in user who cannot read the outbox", async () => {
      await a.query("INSERT INTO public.workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')", [
        world.workspaceId,
        world.ownerId,
      ]);
      const id = randomUUID();
      await a.query("BEGIN");
      await a.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: world.ownerId, role: "authenticated" }),
      ]);
      await a.query("SET LOCAL ROLE authenticated");
      await a.query("INSERT INTO public.notes (id, box_id, title, slug, path_cache) VALUES ($1, $2, 'Mine', 'mine', 'box/mine')", [
        id,
        world.boxId,
      ]);
      await a.query("SAVEPOINT read_outbox");
      await expect(a.query("SELECT 1 FROM public.admetos_outbox LIMIT 1")).rejects.toThrow(/permission denied/);
      await a.query("ROLLBACK TO SAVEPOINT read_outbox");
      await a.query("COMMIT");
      expect(await outboxFor(a, id)).toHaveLength(1);
    });
  });

  describe("claim", () => {
    async function freshRow(): Promise<OutboxRow> {
      const id = await insertNote(a, world);
      const row = await pendingOutboxRow(postgrest(a), {
        workspaceId: world.workspaceId,
        event: "note.created",
        recordId: id,
      });
      expect(row).not.toBeNull();
      return row!;
    }

    it("lets one of two concurrent claimers win, on two connections", async () => {
      const row = await freshRow();
      const now = Date.now();
      const { rows: pid } = await b.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");

      await a.query("BEGIN");
      const first = await claimOutboxRow(postgrest(a), row, now, { fresh: true });
      expect(first).not.toBeNull();
      expect(first!.attempts).toBe(1);

      // The second claimer read the same row and now waits on the first's lock.
      const second = claimOutboxRow(postgrest(b), row, now, { fresh: true });
      await expect
        .poll(
          async () =>
            (
              await a.query<{ waiting: boolean }>(
                "SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid = $1",
                [pid[0]!.pid],
              )
            ).rows[0]?.waiting,
          { timeout: 5_000, interval: 20 },
        )
        .toBe(true);
      await a.query("COMMIT");

      expect(await second).toBeNull();
      const [after] = await outboxFor(a, row.data.recordId);
      expect(after!.attempts).toBe(1);
      expect(after!.next_attempt_at!.getTime()).toBe(new Date(now + OUTBOX_LEASE_MS).getTime());
    });

    it("lets exactly one of many claimers win", async () => {
      const row = await freshRow();
      const clients = await Promise.all(Array.from({ length: 6 }, () => connect()));
      try {
        const now = Date.now();
        const results = await Promise.all(clients.map((c) => claimOutboxRow(postgrest(c), row, now, { fresh: true })));
        expect(results.filter((r) => r !== null)).toHaveLength(1);
      } finally {
        await Promise.all(clients.map((c) => c.end()));
      }
      expect((await outboxFor(a, row.data.recordId))[0]!.attempts).toBe(1);
    });

    it("claims for the drain only once a row is due", async () => {
      const row = await freshRow();
      const due = new Date(row.next_attempt_at!).getTime();
      // PostgREST hands back milliseconds; the column keeps microseconds.
      expect(await claimOutboxRow(postgrest(a), row, due - 1)).toBeNull();
      const claimed = await claimOutboxRow(postgrest(a), row, due + 1);
      expect(claimed?.attempts).toBe(1);
      // The read it was based on is stale now.
      expect(await claimOutboxRow(postgrest(a), row, due + OUTBOX_LEASE_MS)).toBeNull();
    });
  });

  describe("prune", () => {
    it("deletes only rows sent more than seven days ago", async () => {
      const now = Date.now();
      const day = 24 * 60 * 60_000;
      const insert = async (label: string, sentAt: number | null, nextAt: number | null, createdAt: number) => {
        const recordId = randomUUID();
        const { rows } = await a.query<{ id: string }>(
          `INSERT INTO public.admetos_outbox
             (org_id, type, subject, data, idempotency_key, attempts, sent_at, next_attempt_at, created_at)
           VALUES ($1, 'note.created', $2, $3, $4, 1, $5, $6, $7)
           RETURNING id`,
          [
            ORG,
            `urn:admetos:poggle:note:${recordId}`,
            JSON.stringify({ workspaceId: world.workspaceId, event: "note.created", recordId, at: createdAt }),
            `prune-${label}-${recordId}`,
            sentAt === null ? null : new Date(sentAt),
            nextAt === null ? null : new Date(nextAt),
            new Date(createdAt),
          ],
        );
        return rows[0]!.id;
      };
      const oldSent = await insert("old-sent", now - OUTBOX_RETENTION_MS - 60_000, null, now - 9 * day);
      const recentSent = await insert("recent-sent", now - OUTBOX_RETENTION_MS + 60_000, null, now - 8 * day);
      const oldDead = await insert("old-dead", null, null, now - 30 * day);
      const oldPending = await insert("old-pending", null, now - 20 * day, now - 30 * day);

      const deleted = await pruneAdmetosOutbox(postgrest(a), now);
      expect(deleted).toBe(1);

      const { rows } = await a.query<{ id: string }>("SELECT id FROM public.admetos_outbox WHERE id = ANY($1)", [
        [oldSent, recentSent, oldDead, oldPending],
      ]);
      expect(rows.map((r) => r.id).sort()).toEqual([recentSent, oldDead, oldPending].sort());
    });
  });
});
