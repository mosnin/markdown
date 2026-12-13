import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, databaseUrl, makeWorld, outboxFor, outboxTotal, type World } from "./helpers";

/**
 * supabase/migrations/20261214000001_eval_suites.sql against a real
 * PostgreSQL 16: a run and its results are written in one call, and a pass
 * or a fail queues its verification event in the same transaction.
 */

const ORG = "org_eval_test";
const URN = "urn:admetos:operate:task:t1";

async function makeSuite(db: Client, w: World, slug: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO public.eval_suites (workspace_id, slug, name) VALUES ($1, $2, 'Totals') RETURNING id",
    [w.workspaceId, slug],
  );
  return rows[0]!.id;
}

async function recordRun(db: Client, w: World, suiteId: string, verdict: string): Promise<string> {
  const run = {
    suite_id: suiteId,
    workspace_id: w.workspaceId,
    subject_urn: URN,
    verdict,
    passed: 1,
    failed: verdict === "fail" ? 1 : 0,
    unevaluable: verdict === "hold" ? 1 : 0,
    total: 2,
    pass_rate: verdict === "fail" ? 0.5 : 1,
    baseline_pass_rate: null,
    regressed: false,
    reasons: ["why"],
    created_by: null,
    client_id: null,
  };
  const results = [
    { case_id: null, case_key: "a", grader: "equals", must: false, result: "pass", detail: "ok", output: 1 },
    { case_id: null, case_key: "b", grader: "contains", must: true, result: verdict === "fail" ? "fail" : verdict === "hold" ? "neutral" : "pass", detail: "x", output: { b: 2 } },
  ];
  const { rows } = await db.query<{ id: string }>("SELECT public.record_eval_run($1::jsonb, $2::jsonb) AS id", [
    JSON.stringify(run),
    JSON.stringify(results),
  ]);
  return rows[0]!.id;
}

describe.skipIf(!databaseUrl())("eval runs (PostgreSQL)", () => {
  let db: Client;
  let world: World;
  let suiteId: string;

  beforeAll(async () => {
    db = await connect();
    world = await makeWorld(db, ORG);
    suiteId = await makeSuite(db, world, "totals");
  });

  afterAll(async () => {
    await db?.end();
  });

  it("writes the run and its results in order", async () => {
    const id = await recordRun(db, world, suiteId, "pass");
    const { rows } = await db.query("SELECT case_key, result, position, output FROM public.eval_results WHERE run_id = $1 ORDER BY position", [id]);
    expect(rows).toEqual([
      { case_key: "a", result: "pass", position: 0, output: 1 },
      { case_key: "b", result: "pass", position: 1, output: { b: 2 } },
    ]);
  });

  it("queues verification.passed and verification.failed, and nothing for a hold", async () => {
    const passed = await recordRun(db, world, suiteId, "pass");
    const failed = await recordRun(db, world, suiteId, "fail");
    const before = await outboxTotal(db);
    const held = await recordRun(db, world, suiteId, "hold");
    expect(await outboxTotal(db)).toBe(before);
    expect(await outboxFor(db, held)).toHaveLength(0);

    expect(await outboxFor(db, passed)).toEqual([
      expect.objectContaining({
        type: "verification.passed",
        subject: `urn:admetos:poggle:verification:${passed}`,
        org_id: ORG,
      }),
    ]);
    expect(await outboxFor(db, failed)).toEqual([expect.objectContaining({ type: "verification.failed" })]);
  });

  it("queues nothing for a workspace whose owner has no Admetos org", async () => {
    const w = await makeWorld(db, undefined);
    const suite = await makeSuite(db, w, "totals");
    const id = await recordRun(db, w, suite, "pass");
    expect(await outboxFor(db, id)).toHaveLength(0);
  });

  it("refuses a verdict outside pass, hold and fail and writes nothing", async () => {
    const before = await db.query("SELECT count(*)::int AS n FROM public.eval_runs");
    await expect(recordRun(db, world, suiteId, "maybe")).rejects.toThrow();
    const after = await db.query("SELECT count(*)::int AS n FROM public.eval_runs");
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("is closed to signed-in users and anon, and callable by the service role only", async () => {
    const { rows } = await db.query<{ role: string; ok: boolean }>(
      `SELECT r AS role, has_function_privilege(r, 'public.record_eval_run(jsonb, jsonb)', 'EXECUTE') AS ok
         FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.role, r.ok]))).toEqual({ anon: false, authenticated: false, service_role: true });
  });
});
