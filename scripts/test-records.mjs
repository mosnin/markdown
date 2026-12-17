import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const db = new PGlite();
await db.exec(`
create role service_role; create role anon;create role authenticated;
create table workspaces(id uuid primary key,owner_id uuid default gen_random_uuid());
create table admetos_identities(user_id uuid,org_id text);
create function public.identity_token_allowed() returns boolean language sql as 'select true';
create table state_checks(workspace_id uuid,id uuid,run_ref text,created_at timestamptz,subject text,result text,effect text);
create table context_records(workspace_id uuid,run_ref text,drift_status text);
`);
const identity = readFileSync(
  "supabase/migrations/20261207000001_admetos_identity.sql",
  "utf8",
);
await db.exec(
  identity.slice(
    identity.indexOf("CREATE OR REPLACE FUNCTION public.apply_identity_gate"),
    identity.indexOf("REVOKE ALL ON FUNCTION public.apply_identity_gate"),
  ),
);
const outbox = readFileSync(
  "supabase/migrations/20261211000001_admetos_outbox.sql",
  "utf8",
);
await db.exec(
  outbox.slice(
    0,
    outbox.indexOf(
      "CREATE OR REPLACE FUNCTION public.admetos_outbox_session_changed",
    ),
  ),
);
await db.exec(
  readFileSync("supabase/migrations/20261216000001_assurance.sql", "utf8"),
);
await db.exec(
  readFileSync(
    "supabase/migrations/20261216000002_record_delivery.sql",
    "utf8",
  ),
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
    contract: { org: "org_1", task, freshnessSeconds: 90 },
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
await db.exec(
  `insert into admetos_identities select owner_id,'org_1' from workspaces;`,
);
await add(1, "review");
assert.equal((await db.query("select * from admetos_outbox")).rows.length, 0);
await db.exec(
  `insert into record_publications values('${w}','org_1','assurance'),('${w}','org_1','custom');`,
);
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
const notices = (await db.query("select * from admetos_outbox")).rows;
assert.equal(notices.length, 5);
assert.equal(new Set(notices.map((n) => n.subject)).size, 5);
assert.ok(
  notices.every(
    (n) => n.type === "revision.recorded" && !JSON.stringify(n).includes(task),
  ),
);
await db.exec("update admetos_identities set org_id='org_2'");
await add(6, "running");
assert.equal((await db.query("select * from admetos_outbox")).rows.length, 5);
await db.exec("set role service_role");
await assert.rejects(db.exec("update record_publications set org_id='org_2'"));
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
