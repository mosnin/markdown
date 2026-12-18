import {localReview,localSubmission} from "@/server/prisma-postgres/local-authority";
import {Evaluations} from "@/server/prisma-postgres/evaluations";
import {EvaluationReview} from "@/server/prisma-postgres/evaluation-review";
import {recordReview,type ReviewFacts} from "@/server/prisma-postgres/review-authority";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { verifyReceipt } from "@/lib/evals/receipt";
import { tokenDigest } from "@/server/prisma-postgres/auth";
import { PgDatabase, type Database } from "@/server/prisma-postgres/db";
import { verificationServer } from "@/server/prisma-postgres/http";

// Substitute only the connection destination. Exercise real PgDatabase transactions,
// independent backends, the actual runtime login, RLS and the migration owner's function.
const local = vi.hoisted(() => ({ host: "127.0.0.1", database: "postgres", port: 0, password: "", ssl: false }));
vi.mock("pg", async importOriginal => {
  const pg = await importOriginal<typeof import("pg")>();
  return { ...pg, Pool: class extends pg.Pool {
    constructor() {
      if (!local.port) throw Error("Missing disposable PostgreSQL port");
      super({ ...local, user: "runner", statement_timeout: 5000 });
    }
  }};
});

const bin = process.env.POGGLE_PG_BIN;
describe.skipIf(!bin)("independent PostgreSQL authority checks", () => {
  let db: PgDatabase, owner: Client, observer: Client;
  let started = false, root = "";
  const workspace = randomUUID();
  const control = (...args: string[]) => execFileSync(join(bin!, "pg_ctl"),
    ["-D", join(root, "data"), "-w", ...args], { timeout: 15000 });
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "poggle-pg-"));
    const socket = createServer();
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.listen(0, local.host, resolve);
    });
    const address = socket.address();
    await new Promise<void>(resolve => socket.close(() => resolve()));
    if (!address || typeof address === "string") throw Error("Missing database port");
    local.port = address.port;
    local.password = randomBytes(32).toString("hex");
    writeFileSync(join(root, "password"), local.password + "\n", { mode: 0o600 });
    execFileSync(join(bin!, "initdb"), ["-D", join(root, "data"), "-U", "postgres",
      "--no-sync", "-A", "scram-sha-256", "--pwfile", join(root, "password"), "--locale=C", "-E", "UTF8"], { timeout: 15000 });
    control("-l", join(root, "log"), "-o", "-h 127.0.0.1 -k '' -p " + local.port, "start");
    started = true;
    owner = new Client({ ...local, user: "postgres" });
    observer = new Client({ ...local, user: "postgres" });
    await owner.connect();
    await observer.connect();
    await owner.query("create role migrator; create role poggle_authority_reader; create role poggle_review_writer; create role poggle_runtime; create role runner login in role poggle_runtime");
    await owner.query("alter role runner password '" + local.password + "'");
    await owner.query("grant create on database postgres to migrator; set role migrator");
    for (const name of ["0001_verification", "0002_evaluations", "0003_evaluation_authority", "0004_evaluation_reviews", "0005_submission_origin", "0006_local_authority"])
      await owner.query(readFileSync("prisma/migrations/" + name + "/migration.sql", "utf8"));
    await owner.query(readFileSync("prisma/grant_runtime.sql", "utf8"));
    await owner.query(readFileSync("prisma/grant_review.sql","utf8"));
    await owner.query(readFileSync("prisma/grant_authority.sql","utf8"));
    await owner.query("reset role");
    await owner.query("insert into poggle.workspaces values ($1,'org',true)", [workspace]);
    db = new PgDatabase("postgresql://fixture:fixture@db.prisma.io/postgres?sslmode=require");
  }, 40000);
  afterAll(async () => {
    try {
      await Promise.all([db?.close(), owner?.end(), observer?.end()]);
    } finally {
      if (started) control("-m", "immediate", "stop");
      if (root) rmSync(root, { recursive: true, force: true });
    }
  }, 20000);

  it.each([
    ["update(revoked_at)", "api_tokens"], ["insert", "api_tokens"],
    ["update(organization)", "workspaces"], ["delete", "eval_decisions"],
    ["insert(actor)", "api_tokens"], ["trigger", "workspaces"],
    ["update(title)", "record_entries"], ["delete", "assurance_events"],
    ["insert", "eval_reviews"], ["select(reason)", "eval_reviews"],
    ["update(reason)", "eval_reviews"], ["delete", "eval_reviews"],
    ["select(document)", "authority_versions"], ["update(revision)", "authority_heads"],
    ["insert", "authority_versions"], ["update(stopped)", "authority_stops"],
    ["update(submission_origin)", "eval_decisions"], ["update(result)", "eval_decisions"], ["truncate", "eval_revisions"],
  ])("refuses inherited %s on %s before application work", async (grant, table) => {
    const access = grant + " on poggle." + table;
    await owner.query("grant " + access + " to poggle_runtime");
    const work = vi.fn(async () => true);
    try {
      await expect(db.transaction(work)).rejects.toThrow("unsafe privileges");
      expect(work).not.toHaveBeenCalled();
    } finally {
      await owner.query("revoke " + access + " from poggle_runtime");
    }
    expect(await db.transaction(work)).toBe(true);
  });

  it("refuses a shared runtime grant to the authority reader",async()=>{
    await owner.query("grant poggle_authority_reader to poggle_runtime");
    try {
      await expect(db.transaction(async()=>true)).rejects.toThrow("unsafe privileges");
    } finally {
      await owner.query("revoke poggle_authority_reader from poggle_runtime");
    }
  });

  it("keeps authority history immutable and fails closed on absent or foreign scope",async()=>{
    const other = randomUUID();
    await owner.query("insert into poggle.workspaces values ($1,'other',false)",[other]);
    await owner.query("insert into poggle.authority_versions values ($1,1,'{}'),($1,2,'{}')",[other]);
    await owner.query("insert into poggle.authority_heads values ($1,2)",[other]);
    const read = () => db.transaction(async sql=>{
      await sql.query("select set_config('poggle.workspace_id',$1,true)",[other]);
      return sql.query("select poggle.local_authority($1,true)",[other]);
    });
    await expect(read()).rejects.toThrow("permission denied");
    await owner.query("grant poggle_authority_reader to runner");
    try {
      await expect(read()).rejects.toThrow("query returned no rows");
      await owner.query("begin");
      await owner.query("set local role migrator");
      await owner.query("select set_config('poggle.workspace_id',$1,true)",[other]);
      await owner.query("insert into poggle.authority_stops(workspace_id) values ($1)",[other]);
      await owner.query("commit");
      expect((await read()).rows[0]).toMatchObject({local_authority:{revision:"2/1",stopped:true}});
      await db.transaction(async sql=>{
        await sql.query("select set_config('poggle.workspace_id',$1,true)",[workspace]);
        expect((await sql.query("select poggle.local_authority($1,true) as data",[other])).rows).toEqual([{data:null}]);
      });
      await expect(owner.query("update poggle.authority_heads set revision=1 where workspace_id=$1",[other]))
        .rejects.toThrow("must increase");
      await expect(owner.query("update poggle.authority_versions set document='{}' where workspace_id=$1",[other]))
        .rejects.toThrow("Immutable");
      await expect(owner.query("delete from poggle.authority_stop_history where workspace_id=$1",[other]))
        .rejects.toThrow("Immutable");
      await expect(owner.query("delete from poggle.authority_stops where workspace_id=$1",[other]))
        .rejects.toThrow("Immutable");
    } finally {
      await owner.query("rollback");
      await owner.query("revoke poggle_authority_reader from runner");
    }
  });

  it.each(["revocation","stop","stop cycle","rollback"] as const)(
    "locks local identity and independent stop at review finalization: %s",async change=>{
      const actor = {workspaceId:workspace,userId:"writer",clientId:"fixture"};
      const publisher = await key("evals:publish");
      const verifier = await key("evals:verify");
      const suite = await new Evaluations(db,publisher.digest,"org").publish(actor,{
        slug:"local-"+randomUUID(),name:"Local",expected_revision:0,cases:[{key:"build",expected:"ok"}],
      });
      const args = {operation:randomUUID(),suite:suite.slug,suite_digest:suite.suite_digest,
        subject_revision:"c".repeat(64),urn:"urn:admetos:operate:task:example",output:"ok",require_receipt:true};
      const keys = generateKeyPairSync("ed25519");
      const pins = {publicKey:keys.publicKey.export({type:"spki",format:"pem"}).toString(),
        kid:"local",iss:"poggle",aud:"fixture",environment:"test",workspace,organization:"org",
        actor:actor.userId,client_id:actor.clientId,operation:args.operation,subject:args.urn,
        subject_revision:args.subject_revision,suite_digest:args.suite_digest};
      const expiresAt = Math.floor(Date.now()/1000)+300;
      const grant = {revoked:false,notBefore:1,expiresAt,parent:null,clientId:"fixture",scopes:["evals:verify"]};
      const document = {
        version:1,workspace,organization:"org",installation:"pilot",validUntil:expiresAt,
        principals:["writer","parent","human","author"].map(id=>({
          id,kind:id==="writer"?"agent":"human",aliases:[],status:"active",
        })),
        grants:[
          {...grant,id:"submit",holder:"writer",parent:"root"},
          {...grant,id:"root",holder:"parent"},
          {...grant,id:"review",holder:"human",clientId:"web",scopes:["evals:review"]},
        ],
        operations:[{operation:args.operation,subject:args.urn,subjectRevision:args.subject_revision,
          suiteDigest:args.suite_digest,submitterTokenDigest:verifier.digest,submitterGrant:"submit",
          contributorsComplete:true,contributors:[{principal:"author",ancestors:[],lineageComplete:true}],
          superseded:false,stage:"pending"}],
      };
      const publish = async (doc:unknown) => {
        const result = await owner.query(`INSERT INTO poggle.authority_versions
          SELECT $1,coalesce(max(revision),0)+1,$2 FROM poggle.authority_versions
          WHERE workspace_id=$1 RETURNING revision`,[workspace,JSON.stringify(doc)]);
        await owner.query(`INSERT INTO poggle.authority_heads VALUES ($1,$2)
          ON CONFLICT(workspace_id) DO UPDATE SET revision=excluded.revision`,[workspace,result.rows[0].revision]);
      };
      const stop = (on:boolean)=>owner.query(`INSERT INTO poggle.authority_stops(workspace_id,stopped)
        VALUES ($1,$2) ON CONFLICT(workspace_id) DO UPDATE SET stopped=excluded.stopped`,[workspace,on]);
      const session = {pins,installation:"pilot",reviewerId:"human",clientId:"web",grantId:"review"};
      const input = {request_id:randomUUID(),action:change==="stop"?"reject":"approve",reason:"Checked"};
      const server = verificationServer(db,localSubmission);
      await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
      try {
        const address = server.address();
        if (!address || typeof address==="string") throw Error("Missing port");
        const verify = (mcp=false)=>fetch("http://127.0.0.1:"+address.port+"/api/"+(mcp?"mcp":"v1/verify"),{
          method:"POST",headers:{authorization:verifier.authorization,"x-poggle-workspace":workspace},
          body:JSON.stringify(mcp?{id:1,jsonrpc:"2.0",method:"tools/call",params:{name:"verify",arguments:args}}:args),
          signal:AbortSignal.timeout(6000),
        });
        vi.stubEnv("POGGLE_RECEIPT_PRIVATE_KEY",keys.privateKey.export({type:"pkcs8",format:"pem"}).toString());
        vi.stubEnv("POGGLE_RECEIPT_KID",pins.kid);
        vi.stubEnv("POGGLE_RECEIPT_ISSUER",pins.iss);
        vi.stubEnv("POGGLE_RECEIPT_AUDIENCE",pins.aud);
        vi.stubEnv("POGGLE_RECEIPT_ENVIRONMENT",pins.environment);
        await owner.query("select set_config('poggle.workspace_id',$1,false)",[workspace]);
        await owner.query("grant poggle_authority_reader,poggle_review_writer to runner");
        await stop(false);
        const invalid = structuredClone(document);
        switch (change) {
          case "revocation": invalid.grants[1].revoked=true;break;
          case "stop": invalid.operations[0].contributorsComplete=false;break;
          case "stop cycle": invalid.operations.push(invalid.operations[0]);break;
          case "rollback": invalid.principals[3].status="erased";break;
        }
        await publish(invalid);
        expect((await verify()).status).toBe(503);
        expect((await (await verify(true)).json()).error).toEqual({code:-32603,message:"Verification unconfirmed"});
        expect((await observer.query("select 1 from poggle.eval_decisions where operation=$1",[args.operation])).rowCount).toBe(0);
        await publish(document);
        const first = (await (await verify(true)).json()).result.structuredContent;
        expect((await verifyReceipt(first,pins)).decision.verdict).toBe("pass");
        expect((await (await verify()).json()).data).toEqual(first);
        const saved = await observer.query("select submission_origin from poggle.eval_decisions where operation=$1",[args.operation]);
        expect(saved.rows[0].submission_origin.history).toMatchObject({submittedBy:["writer","parent"],contributors:[["author"]]});
        const view = await new EvaluationReview(db,workspace).overview();
        expect(view.runs.some(r=>r.id===first.run_id)).toBe(true);
        expect(JSON.stringify([view,first])).not.toContain(verifier.digest);
        const review = ()=>recordReview(db,session,input,localReview);
        await owner.query("begin");
        const pid = (await owner.query("select pg_backend_pid() pid")).rows[0].pid;
        if (change==="revocation" || change==="rollback") {
          const revoked = structuredClone(document);
          revoked.grants[2].revoked=true;
          await publish(revoked);
        } else {
          await stop(true);
          if (change==="stop cycle") await stop(false);
        }
        const pending = review();
        try {
          await vi.waitFor(async()=>{
            const blocked=await observer.query(`select 1 from pg_stat_activity where usename='runner'
              and query like 'SELECT poggle.local_authority%' and $1=any(pg_blocking_pids(pid))`,[pid]);
            expect(blocked.rowCount).toBe(1);
          },{interval:10,timeout:2500});
        } finally {
          await owner.query(change==="rollback"?"rollback":"commit");
        }
        const count = async()=> (await observer.query("select 1 from poggle.eval_reviews where run_id=$1",[first.run_id])).rowCount;
        if (change==="rollback") {
          expect(await pending).toBe("recorded");
        } else {
          expect(await pending).toBe("unconfirmed");
          expect(await count()).toBe(0);
          if (change==="revocation") {
            expect(await review()).toBe("ineligible");
            await publish(document);
          }
          if (change==="stop") {
            expect(await review()).toBe("emergency_stop");
            await stop(false);
          }
          expect(await review()).toBe("recorded");
        }
        expect(await review()).toBe("replayed");
        expect(await count()).toBe(1);
        const audit = await observer.query(`select h.stopped,v.document from poggle.eval_reviews r
          join poggle.authority_versions v on v.workspace_id=r.workspace_id
            and v.revision=split_part(r.authority_revision,'/',1)::bigint
          join poggle.authority_stop_history h on h.workspace_id=r.workspace_id
            and h.generation=split_part(r.authority_revision,'/',2)::bigint
          where r.run_id=$1`,[first.run_id]);
        expect(audit.rows).toEqual([{stopped:false,document}]);
      } finally {
        vi.unstubAllEnvs();
        server.closeAllConnections();
        server.close();
        await owner.query("rollback");
        await owner.query("revoke poggle_authority_reader,poggle_review_writer from runner");
      }
    },15000);

  async function key(scope: string) {
    const secret = randomBytes(32).toString("base64url");
    const digest = tokenDigest(secret);
    await owner.query(`insert into poggle.api_tokens(workspace_id,digest,actor,client_id,scopes,expires_at)
      values($1,$2,'writer','fixture',array[$3::text],now()+interval '1 hour')`, [workspace,digest,scope]);
    return { digest, authorization: "Bearer pgl_" + workspace + "." + secret };
  }

  it("holds both transports on grant drift and recovers with the same credential", async () => {
    const { authorization } = await key("evals:verify");
    const server = verificationServer(db);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw Error("Missing port");
      const base = "http://127.0.0.1:" + address.port + "/api/";
      const headers = { authorization, "x-poggle-workspace": workspace };
      const list = () => fetch(base+"v1/eval_suites", { headers });
      const rpc = () => fetch(base+"mcp", { headers, method:"POST",
        body:JSON.stringify({ jsonrpc:"2.0", id:1, method:"tools/list" }) });
      await owner.query("grant update(scopes) on poggle.api_tokens to runner");
      try {
        const http = await list();
        expect(http.status).toBe(503);
        expect(await http.json()).toEqual({error_code:"verification_unconfirmed"});
        expect(await (await rpc()).json()).toEqual({
          jsonrpc:"2.0", id:null, error:{code:-32603,message:"Verification unconfirmed"},
        });
      } finally {
        await owner.query("revoke update(scopes) on poggle.api_tokens from runner");
      }
      expect((await list()).status).toBe(200);
      expect((await (await rpc()).json()).result.tools).toHaveLength(3);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it.each([
    ["alter table poggle.eval_decisions rename to missing_decisions", "alter table poggle.missing_decisions rename to eval_decisions"],
    ["alter table poggle.eval_decisions no force row level security", "alter table poggle.eval_decisions force row level security"],
    ["alter table poggle.workspaces disable row level security", "alter table poggle.workspaces enable row level security"],
    ["grant create on schema poggle to runner", "revoke create on schema poggle from runner"],
    ["alter role runner createrole", "alter role runner nocreaterole"],
  ])("stops on %s", async (change, restore) => {
    await owner.query(change);
    try {
      await expect(db.transaction(async () => true)).rejects.toThrow("unsafe privileges");
    } finally {
      await owner.query(restore);
    }
    expect(await db.transaction(async () => true)).toBe(true);
  });

  it("serializes simultaneous signed HTTP and MCP submissions to one persisted receipt", async () => {
    const publisher = await key("evals:publish");
    const verifier = await key("evals:verify");
    const keys = generateKeyPairSync("ed25519");
    const publicKey = keys.publicKey.export({type:"spki",format:"pem"}).toString();
    const server = verificationServer(db,async (_sql,target)=>({
      ...target,installation:"pilot",submitterGrant:"submit",contributors:[],contributorsComplete:true,
      submittedBy:{workspace:target.workspace,organization:target.organization,installation:"pilot",
        principal:target.actor,ancestors:[],lineageComplete:true},
    }));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw Error("Missing port");
      const post = (path:string, authorization:string, body:unknown) =>
        fetch("http://127.0.0.1:" + address.port + "/api/" + path, {
          method:"POST", headers:{authorization,"x-poggle-workspace":workspace},
          body:JSON.stringify(body), signal:AbortSignal.timeout(8000),
        });
      const pub = await post("v1/eval_suites",publisher.authorization,{
        slug:"signed", name:"Signed", expected_revision:0, cases:[{key:"build",expected:"ok"}],
      });
      expect(pub.status).toBe(201);
      const args = { operation:randomUUID(), suite:"signed", suite_digest:(await pub.json()).data.suite_digest,
        subject_revision:"c".repeat(64), urn:"urn:admetos:operate:task:example", output:"ok", require_receipt:true };
      const pins = { publicKey, kid:"local", iss:"poggle", aud:"fixture", environment:"test",
        workspace, actor:"writer", client_id:"fixture", organization:"org", operation:args.operation,
        subject:args.urn, subject_revision:args.subject_revision, suite_digest:args.suite_digest };
      vi.stubEnv("POGGLE_RECEIPT_PRIVATE_KEY",keys.privateKey.export({type:"pkcs8",format:"pem"}).toString());
      vi.stubEnv("POGGLE_RECEIPT_KID",pins.kid);
      vi.stubEnv("POGGLE_RECEIPT_ISSUER",pins.iss);
      vi.stubEnv("POGGLE_RECEIPT_AUDIENCE",pins.aud);
      vi.stubEnv("POGGLE_RECEIPT_ENVIRONMENT",pins.environment);
      await owner.query("begin");
      const lock = await owner.query("select pg_backend_pid() pid, pg_advisory_xact_lock(hashtextextended($1,0))",[workspace]);
      const both = Promise.all([
        post("v1/verify",verifier.authorization,args),
        post("mcp",verifier.authorization,{id:1,jsonrpc:"2.0",method:"tools/call",params:{name:"verify",arguments:args}}),
      ]);
      try {
        await vi.waitFor(async () => {
          const blocked = await observer.query(`select 1 from pg_stat_activity where usename='runner'
            and wait_event='advisory' and $1=any(pg_blocking_pids(pid))`,[lock.rows[0].pid]);
          expect(blocked.rowCount).toBe(2);
        }, { interval:10, timeout:2000 });
      } finally {
        await owner.query("rollback");
        await both;
      }
      const [http, mcp] = await both;
      const first = (await http.json()).data;
      expect((await mcp.json()).result.structuredContent).toEqual(first);
      expect((await verifyReceipt(first,pins)).decision.verdict).toBe("pass");
      const persisted = await observer.query(`select d.result from poggle.eval_decisions d
        join poggle.outbox o on o.workspace_id=d.workspace_id and o.stream=d.run_id
        where d.operation=$1 and o.origin='verification'`,[args.operation]);
      expect(persisted.rows).toEqual([{result:first}]);
      // A concurrent revocation is visible only once it commits. Wait for
      // the review's final row lock, then let the revocation win.
      const scope = {organization:pins.organization,workspace,installation:"pilot"};
      const session = {pins,installation:"pilot",reviewerId:"human",clientId:"web",grantId:"review"};
      const expiresAt = Math.floor(Date.now()/1000)+300;
      const grant = {...scope,revoked:false,notBefore:1,expiresAt,parent:null};
      const facts:ReviewFacts = {
        ...scope,operation:args.operation,runId:first.run_id,subject:args.urn,subjectRevision:args.subject_revision,
        validUntil:expiresAt,stage:"pending",emergencyStop:false,superseded:false,
        submittedBy:{...scope,principal:pins.actor,ancestors:[],lineageComplete:true},
        contributors:[],contributorsComplete:true,submitterGrant:"submit",submitterTokenDigest:verifier.digest,
        principals:[
          {...scope,id:pins.actor,aliases:[],kind:"agent",status:"active"},
          {...scope,id:"human",aliases:[],kind:"human",status:"active"},
        ],
        grants:[
          {...grant,id:"submit",holder:pins.actor,clientId:pins.client_id,scopes:["evals:verify"]},
          {...grant,id:"review",holder:"human",clientId:"web",scopes:["evals:review"]},
        ],
      };
      await owner.query("grant poggle_review_writer to runner");
      try {
        await owner.query("begin");
        const pid = (await owner.query("select pg_backend_pid() pid")).rows[0].pid;
        await owner.query("update poggle.api_tokens set revoked_at=clock_timestamp() where digest=$1",[verifier.digest]);
        const review = recordReview(db,session,{
          request_id:randomUUID(),action:"approve",reason:"Review in flight",
        },{read:async()=>({revision:"r1",facts})});
        await vi.waitFor(async()=>{
          const blocked = await observer.query(`select 1 from pg_stat_activity where usename='runner'
            and query like 'SELECT poggle.evaluation_granted%' and $1=any(pg_blocking_pids(pid))`,[pid]);
          expect(blocked.rowCount).toBe(1);
        },{interval:10,timeout:2500});
        await owner.query("commit");
        expect(await review).toBe("unconfirmed");
        expect((await observer.query("select request_id from poggle.eval_reviews where run_id=$1",
          [first.run_id])).rowCount).toBe(0);
      } finally {
        await owner.query("rollback");
        await owner.query("revoke poggle_review_writer from runner");
      }
      expect((await post("v1/verify",verifier.authorization,args)).status).toBe(401);
    } finally {
      vi.unstubAllEnvs();
      server.closeAllConnections();
      server.close();
    }
  }, 12000);

  for (const transport of ["http","mcp"]) {
    it.each(["revoke","expire","rollback"])("%s while " + transport + " finalizes", async change => {
      const publisher = await key("evals:publish");
      const verifier = await key("evals:verify");
      const slug = "race-" + randomUUID();
      const operation = randomUUID();
      let armed = true;
      const pending: Database = {
        transaction: run => db.transaction(sql => run({
          async query<T>(statement: string, params?: unknown[]) {
            const result = await sql.query<T>(statement, params);
            // Force a real lock wait after both inserts and before the final grant.
            if (armed && statement.includes("insert into poggle.outbox")) {
              armed = false;
              await owner.query("begin");
              await owner.query(change !== "expire"
                ? "update poggle.api_tokens set revoked_at=clock_timestamp() where digest=$1"
                : "select * from poggle.api_tokens where digest=$1 for update", [verifier.digest]);
            }
            return result;
          },
        })),
      };
      const server = verificationServer(pending);
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw Error("Missing port");
        const post = (path: string, authorization: string, body: unknown) =>
          fetch("http://127.0.0.1:" + address.port + "/api/" + path, {
            method:"POST", headers:{authorization,"x-poggle-workspace":workspace},
            body:JSON.stringify(body), signal:AbortSignal.timeout(8000),
          });
        const pub = await post("v1/eval_suites",publisher.authorization,{
          slug, name:"Race", expected_revision:0, cases:[{ key:"build", expected:"ok", must:true }],
        });
        expect(pub.status).toBe(201);
        const args = { operation, suite:slug, suite_digest:(await pub.json()).data.suite_digest,
          subject_revision:"a".repeat(64), urn:"urn:admetos:operate:task:example", output:"ok" };
        const verify = (auth: string) => transport === "http" ? post("v1/verify",auth,args)
          : post("mcp",auth,{ id:1, jsonrpc:"2.0", method:"tools/call", params:{name:"verify",arguments:args} });
        const count = async () => (await observer.query(`select
          (select count(*)::int from poggle.eval_decisions where operation=$1) decisions,
          (select count(*)::int from poggle.outbox where workspace_id=$2) events`, [operation,workspace])).rows[0];
        const before = await count();
        if (change === "expire") await owner.query(
          "update poggle.api_tokens set expires_at=clock_timestamp()+interval '1 second' where digest=$1",[verifier.digest]);
        const pid = (await owner.query("select pg_backend_pid() pid")).rows[0].pid;
        const response = verify(verifier.authorization);
        try {
          await vi.waitFor(async () => {
            const blocked = await observer.query(`select 1 from pg_stat_activity where usename='runner'
              and query like 'SELECT poggle.evaluation_granted%' and $1=any(pg_blocking_pids(pid))`,[pid]);
            expect(blocked.rowCount).toBe(1);
          }, { interval:10, timeout:2000 });
          expect(await count()).toEqual(before);
          if (change === "expire") {
            const ms = (await observer.query(
              "select extract(epoch from expires_at-clock_timestamp())*1000 ms from poggle.api_tokens where digest=$1",
              [verifier.digest])).rows[0].ms;
            expect(Number(ms)).toBeGreaterThan(0);
            await wait(Math.ceil(Number(ms)) + 25);
          }
        } finally {
          await owner.query(change === "rollback" ? "rollback" : "commit");
          await response;
        }
        const res = await response;
        if (change !== "rollback") {
          expect(res.status).toBe(401);
          expect(await res.json()).toMatchObject(transport === "http"
            ? {error_code:"unauthorized"} : {error:{code:-32001}});
          expect(await count()).toEqual(before);
        } else {
          expect(res.status).toBe(200);
          expect(await count()).toEqual({ decisions:1, events:before.events+1 });
        }
        const fresh = await key("evals:verify");
        const read = async () => {
          const body = await (await verify(fresh.authorization)).json();
          return transport === "http" ? body.data : body.result.structuredContent;
        };
        const saved = await read();
        expect(saved).toMatchObject({ operation, verdict:"pass" });
        expect(await read()).toEqual(saved);
        expect(await count()).toEqual({ decisions:1, events:before.events+1 });
      } finally {
        server.closeAllConnections();
        server.close();
      }
    }, 12000);
  }
});
