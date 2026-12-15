import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const db = new PGlite();
await db.exec(`
create role service_role; create role anon;create role authenticated;
create table workspaces(id uuid primary key);
create table state_checks(workspace_id uuid,id uuid,run_ref text,created_at timestamptz,subject text,result text,effect text);
create table context_records(workspace_id uuid,run_ref text,drift_status text);
`);
await db.exec(
  readFileSync("supabase/migrations/20261216000001_assurance.sql", "utf8"),
);
const w = crypto.randomUUID(),
  run = crypto.randomUUID(),
  task = "urn:admetos:operate:task:t1";
await db.exec(
  `insert into workspaces values ('${w}'); insert into state_checks values('${w}',gen_random_uuid(),'${run}',now(),'${task}','verified','record_exists');`,
);
async function add(seq, stage, ms = 0) {
  const snap = {
    stage,
    contract: { task, freshnessSeconds: 90 },
    since: 1,
    canaryAt: Date.now() - ms,
  };
  await db.query(
    "insert into assurance_events(workspace_id,run,seq,request,actor,command,snapshot,drift) values($1,$2,$3,gen_random_uuid(),gen_random_uuid(),'{}',$4,false)",
    [w, run, seq, JSON.stringify(snap)],
  );
}
async function watch(n) {
  assert.equal((await db.query("select assurance_watch() as n")).rows[0].n, n);
}
await add(1, "review");
await watch(0);
await assert.rejects(add(1, "review"));
await add(2, "canary", 100000);
await watch(1);
await watch(0);
await add(4, "running");
await db.exec(`insert into context_records values('${w}','${run}','drifted')`);
await watch(1);
await db.exec(
  "insert into record_entries values ('" +
    w +
    "','" +
    run +
    "',1,gen_random_uuid(),gen_random_uuid(),null,now(),'lab.v1','interview','First','{}')",
);
assert.deepEqual(
  (
    await db.query(
      "select origin,count(*)::int n from record_history group by origin order by origin",
    )
  ).rows,
  [
    { origin: "assurance", n: 5 },
    { origin: "custom", n: 1 },
  ],
);
await db.exec("set role service_role");
await assert.rejects(db.exec("update record_entries set title='oops'"));
await assert.rejects(db.exec("delete from assurance_events"));
await db.exec("set role authenticated");
await assert.rejects(db.exec("select * from record_history"));
await assert.rejects(db.exec("select * from assurance_events"));
await assert.rejects(db.exec("select assurance_watch()"));
await db.exec("reset role");
console.log(
  (
    await db.query(
      "select seq,snapshot->>'reason' as reason from assurance_events order by seq",
    )
  ).rows,
);
await db.close();
