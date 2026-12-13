import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, databaseUrl, makeWorld, outboxFor, type World } from "./helpers";

/**
 * supabase/migrations/20261215000001_context_ledger.sql against a real
 * PostgreSQL 16: a record and its beliefs are written in one call, a drift
 * check queues drift.detected once, and only the workspace's owner reads.
 */

const ORG = "org_ledger_test";
const URN = "urn:admetos:operate:task:t1";

async function recordContext(db: Client, w: World, items: unknown[] = []): Promise<string> {
  const record = {
    workspace_id: w.workspaceId,
    agent_ref: "planner",
    run_ref: "run-1",
    decision: "Close the task",
    subject_urn: URN,
    decided_at: "2026-12-13T10:00:00Z",
    created_by: null,
    client_id: null,
  };
  const beliefs = items.length
    ? items
    : [
        { kind: "tool_result", ref: "get_task", urn: URN, hash: "a".repeat(64), excerpt: "open", observed_at: "2026-12-13T09:59:00Z", facts: { state: "open" } },
        { kind: "memory", ref: "mem", urn: null, hash: "b".repeat(64), excerpt: "", observed_at: null, facts: null },
      ];
  const { rows } = await db.query<{ id: string }>("SELECT public.record_context($1::jsonb, $2::jsonb) AS id", [
    JSON.stringify(record),
    JSON.stringify(beliefs),
  ]);
  return rows[0]!.id;
}

async function itemIds(db: Client, recordId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>("SELECT id FROM public.context_items WHERE record_id = $1 ORDER BY position", [recordId]);
  return rows.map((r) => r.id);
}

async function saveDrift(db: Client, recordId: string, status: string, results: string[]): Promise<string> {
  const ids = await itemIds(db, recordId);
  const counts = { consistent: 0, stale: 0, contradicted: 0, missing: 0, unchecked: 0 } as Record<string, number>;
  for (const r of results) counts[r] = (counts[r] ?? 0) + 1;
  const { rows } = await db.query<{ s: string }>("SELECT public.record_context_drift($1, $2::jsonb, $3::jsonb) AS s", [
    recordId,
    JSON.stringify({ status, ...counts }),
    JSON.stringify(results.map((result, i) => ({ id: ids[i], result, detail: `d${i}`, evidence: { i } }))),
  ]);
  return rows[0]!.s;
}

describe.skipIf(!databaseUrl())("context ledger (PostgreSQL)", () => {
  let db: Client;
  let world: World;

  beforeAll(async () => {
    db = await connect();
    world = await makeWorld(db, ORG);
  });

  afterAll(async () => {
    await db?.end();
  });

  it("writes the record and its beliefs in order", async () => {
    const id = await recordContext(db, world);
    const rec = await db.query("SELECT items_total, drift_status FROM public.context_records WHERE id = $1", [id]);
    expect(rec.rows[0]).toEqual({ items_total: 2, drift_status: null });
    const { rows } = await db.query("SELECT kind, position, facts FROM public.context_items WHERE record_id = $1 ORDER BY position", [id]);
    expect(rows).toEqual([
      { kind: "tool_result", position: 0, facts: { state: "open" } },
      { kind: "memory", position: 1, facts: null },
    ]);
  });

  it("refuses a belief whose hash is not a sha256 and writes nothing", async () => {
    const before = await db.query("SELECT count(*)::int AS n FROM public.context_records");
    await expect(recordContext(db, world, [{ kind: "memory", ref: "m", hash: "not-a-hash", excerpt: "" }])).rejects.toThrow();
    const after = await db.query("SELECT count(*)::int AS n FROM public.context_records");
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("saves the results, and queues drift.detected only the first time a record drifts", async () => {
    const clean = await recordContext(db, world);
    expect(await saveDrift(db, clean, "clean", ["consistent", "unchecked"])).toBe("clean");
    expect(await outboxFor(db, clean)).toHaveLength(0);

    const id = await recordContext(db, world);
    expect(await saveDrift(db, id, "drifted", ["stale", "unchecked"])).toBe("drifted");
    const items = await db.query("SELECT result, detail FROM public.context_items WHERE record_id = $1 ORDER BY position", [id]);
    expect(items.rows).toEqual([
      { result: "stale", detail: "d0" },
      { result: "unchecked", detail: "d1" },
    ]);
    const rec = await db.query("SELECT drift_status, stale, unchecked, checked_at IS NOT NULL AS checked FROM public.context_records WHERE id = $1", [id]);
    expect(rec.rows[0]).toEqual({ drift_status: "drifted", stale: 1, unchecked: 1, checked: true });

    await saveDrift(db, id, "unchecked", ["unchecked", "unchecked"]);
    await saveDrift(db, id, "drifted", ["contradicted", "unchecked"]);
    const snap = await db.query("SELECT drift_status, drift_snapshot, drifted_at IS NOT NULL AS at FROM public.context_records WHERE id = $1", [id]);
    // The snapshot is what the first drifting check saw; later checks never change it.
    expect(snap.rows[0]).toEqual({
      drift_status: "drifted",
      drift_snapshot: { stale: 1, contradicted: 0, missing: 0, beliefs: 2, urns: ["urn:admetos:operate:task:t1"] },
      at: true,
    });
    expect(await outboxFor(db, id)).toEqual([
      expect.objectContaining({ type: "drift.detected", subject: `urn:admetos:poggle:context_record:${id}`, org_id: ORG }),
    ]);
  });

  it("queues nothing for a workspace whose owner has no Admetos org", async () => {
    const w = await makeWorld(db, undefined);
    const id = await recordContext(db, w);
    await saveDrift(db, id, "drifted", ["missing", "unchecked"]);
    expect(await outboxFor(db, id)).toHaveLength(0);
  });

  it("lets the owner read and nobody write; other people read nothing", async () => {
    const id = await recordContext(db, world);
    const other = await makeWorld(db, null);
    // A workspace is read by its members; the owner holds the admin membership.
    await db.query("INSERT INTO public.workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')", [
      world.workspaceId,
      world.ownerId,
    ]);
    const read = async (sub: string) => {
      await db.query("BEGIN");
      await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub, role: "authenticated" })]);
      await db.query("SET LOCAL ROLE authenticated");
      const recs = await db.query("SELECT id FROM public.context_records WHERE id = $1", [id]);
      const items = await db.query("SELECT id FROM public.context_items WHERE record_id = $1", [id]);
      await db.query("SAVEPOINT w");
      const write = await db.query("UPDATE public.context_records SET decision = 'x' WHERE id = $1", [id]).then(
        () => "ok",
        (e: Error) => e.message,
      );
      await db.query("ROLLBACK TO SAVEPOINT w");
      await db.query("ROLLBACK");
      return { records: recs.rowCount, items: items.rowCount, write };
    };
    expect(await read(world.ownerId)).toEqual({ records: 1, items: 2, write: expect.stringMatching(/permission denied/) });
    expect(await read(other.ownerId)).toEqual({ records: 0, items: 0, write: expect.stringMatching(/permission denied/) });
  });

  it("keeps state checks to the owner too", async () => {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO public.state_checks (workspace_id, effect, subject, claimed, result, evidence)
       VALUES ($1, 'record_exists', $2, '{}'::jsonb, 'unknown', '{}'::jsonb) RETURNING id`,
      [world.workspaceId, URN],
    );
    const other = await makeWorld(db, null);
    await db.query("BEGIN");
    await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: other.ownerId, role: "authenticated" })]);
    await db.query("SET LOCAL ROLE authenticated");
    const seen = await db.query("SELECT id FROM public.state_checks WHERE id = $1", [rows[0]!.id]);
    await db.query("ROLLBACK");
    expect(seen.rowCount).toBe(0);
  });

  it("is closed to signed-in users and anon, and callable by the service role only", async () => {
    const { rows } = await db.query<{ role: string; a: boolean; b: boolean }>(
      `SELECT r AS role,
              has_function_privilege(r, 'public.record_context(jsonb, jsonb)', 'EXECUTE') AS a,
              has_function_privilege(r, 'public.record_context_drift(uuid, jsonb, jsonb)', 'EXECUTE') AS b
         FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.role, [r.a, r.b]]))).toEqual({
      anon: [false, false],
      authenticated: [false, false],
      service_role: [true, true],
    });
  });
});
