import { createHash, verify as verifySignature } from "node:crypto";
import {checkReviewLogin,type ReviewChallenge} from "@/server/prisma-postgres/review-source";
import {syncReviewLogin} from "@/server/prisma-postgres/session-issuer";
import {reviewSessionDigest} from "@/server/prisma-postgres/review-session";
import {publishAuthority} from "@/server/prisma-postgres/authority-publisher";
import {localReview,localSubmission} from "@/server/prisma-postgres/local-authority";
import {Evaluations} from "@/server/prisma-postgres/evaluations";
import {EvaluationReview} from "@/server/prisma-postgres/evaluation-review";
import {inspectApprovalImpact,prepareReviewIntent,attestReview,recordReview,type ReviewFacts} from "@/server/prisma-postgres/review-authority";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { decodeJwt, decodeProtectedHeader, SignJWT } from "jose";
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
    constructor(options:{connectionString:string}) {
      if (!local.port) throw Error("Missing disposable PostgreSQL port");
      super({ ...local, user: new URL(options.connectionString).username.replace(/^fixture$/,"runner"), statement_timeout: 5000 });
    }
  }};
});

const bin = process.env.POGGLE_PG_BIN;
describe.skipIf(!bin)("independent PostgreSQL authority checks", () => {
  let attester: PgDatabase, issuer: PgDatabase, db: PgDatabase, writer: PgDatabase, syncer: Client, owner: Client, observer: Client;
  let started = false, root = "";
  const workspace = randomUUID();
  const legacySecret=randomBytes(32).toString("base64url");
  const legacy=randomUUID(), historical=randomUUID(), fresh=randomUUID();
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
    await owner.query("create role migrator; create role poggle_authority_publisher; create role syncer login in role poggle_authority_publisher; create role poggle_authority_reader; create role poggle_review_writer; create role poggle_runtime; create role poggle_evaluation_writer; create role runner login in role poggle_runtime,poggle_evaluation_writer");
    await owner.query("create role poggle_session_issuer; create role authn login in role poggle_session_issuer");
    await owner.query("create role poggle_review_attester; create role witness login in role poggle_review_attester");
    await owner.query("alter role witness password '" + local.password + "'");
    await owner.query("alter role authn password '" + local.password + "'");
    await owner.query("alter role syncer password '" + local.password + "'");
    await owner.query("alter role runner password '" + local.password + "'");
    await owner.query("grant create on database postgres to migrator; set role migrator");
    for (const name of ["0001_verification", "0002_evaluations", "0003_evaluation_authority", "0004_evaluation_reviews", "0005_submission_origin", "0006_local_authority", "0007_authority_publisher"])
      await owner.query(readFileSync("prisma/migrations/" + name + "/migration.sql", "utf8"));
    // Upgrade a populated 0007 workspace. No synthetic backfill of identity.
    await owner.query("select set_config('poggle.workspace_id',$1,false)",[legacy]);
    await owner.query("insert into poggle.workspaces values ($1,'legacy',false)",[legacy]);
    const suite=randomUUID();
    await owner.query(`insert into poggle.eval_revisions
      (workspace_id,slug,revision,id,digest,definition,case_count,actor,client_id)
      values ($1,'old',1,$2,repeat('a',64),'{"cases":[{}]}',1,'writer','app')`,[legacy,suite]);
    for (const run of [historical,fresh])
      await owner.query(`insert into poggle.eval_decisions
        (workspace_id,operation,run_id,suite_id,actor,client_id,fingerprint,result)
        values($1,$2,$3,$4,'writer','app',repeat('b',64),'{}')`,[legacy,randomUUID(),run,suite]);
    await owner.query(`insert into poggle.eval_reviews
      (workspace_id,run_id,request_id,action,reason,reviewer,client_id,grant_id,installation,authority_revision,authority_digest)
      values($1,$2,$3,'reject','Legacy','human','web','review','pilot','1/1',repeat('c',64))`,
      [legacy,historical,randomUUID()]);
    await owner.query(readFileSync("prisma/migrations/0008_review_sessions/migration.sql","utf8"));
    await owner.query(readFileSync("prisma/migrations/0009_session_issuer/migration.sql","utf8"));
    await owner.query(`insert into poggle.review_sessions
      (workspace_id,digest,organization,installation,principal,client_id,grant_id,expires_at)
      values($1,$2,'legacy','pilot','human','web','review',now()+interval '2 minutes')`,
      [legacy,reviewSessionDigest(legacySecret)]);
    await owner.query(readFileSync("prisma/migrations/0010_session_freshness/migration.sql","utf8"));
    await owner.query("grant insert on poggle.eval_reviews to poggle_review_writer");
    await owner.query(readFileSync("prisma/migrations/0011_review_writer/migration.sql","utf8"));
    expect((await owner.query("select has_any_column_privilege('poggle_review_writer','poggle.eval_reviews','INSERT') as allowed")).rows[0].allowed).toBe(false);
    await owner.query("grant insert on poggle.eval_decisions,poggle.eval_revisions to poggle_runtime");
    await owner.query(readFileSync("prisma/migrations/0012_evaluation_writer/migration.sql","utf8"));
    for (const table of ["eval_decisions","eval_revisions"])
      expect((await owner.query("select has_any_column_privilege('poggle_runtime',$1,'INSERT') as ok",["poggle."+table])).rows[0].ok).toBe(false);
    await owner.query(readFileSync("prisma/migrations/0013_review_proof/migration.sql","utf8"));
    await observer.query(`insert into poggle.review_proofs
      values($1,$2,repeat('a',64),'1/1',$3,$4,'human','web','review','pilot','approve',
        sha256('note'),sha256('decision'),1,301)`,[legacy,fresh,randomUUID(),randomUUID()]);
    await owner.query(readFileSync("prisma/migrations/0014_review_keys/migration.sql","utf8"));
    await owner.query(readFileSync("prisma/migrations/0015_review_intent/migration.sql","utf8"));
    await owner.query(readFileSync("prisma/migrations/0016_review_impact/migration.sql","utf8"));
    expect((await owner.query("select key_fingerprint,key_context from poggle.review_proofs where run_id=$1",[fresh])).rows)
      .toEqual([{key_fingerprint:null,key_context:null}]);
    expect((await owner.query("select poggle.pin_operator($1,$2,repeat('a',64),null) as ok",[legacy,fresh])).rows)
      .toEqual([{ok:false}]);
    await owner.query(readFileSync("prisma/grant_attester.sql","utf8"));
    await owner.query(readFileSync("prisma/grant_evaluation.sql","utf8"));
    await owner.query(readFileSync("prisma/grant_session_issuer.sql","utf8"));
    await owner.query(readFileSync("prisma/grant_runtime.sql", "utf8"));
    await owner.query(readFileSync("prisma/grant_review.sql","utf8"));
    await owner.query(readFileSync("prisma/grant_authority.sql","utf8"));
    await owner.query(readFileSync("prisma/grant_publisher.sql","utf8"));
    await owner.query("reset role");
    syncer=new Client({...local,user:"syncer"});
    await syncer.connect();
    writer=new PgDatabase("postgresql://syncer:fixture@db.prisma.io/postgres?sslmode=require",true);
    await owner.query("insert into poggle.workspaces values ($1,'org',true)", [workspace]);
    attester=new PgDatabase("postgresql://witness:fixture@db.prisma.io/postgres?sslmode=require",true);
    issuer=new PgDatabase("postgresql://authn:fixture@db.prisma.io/postgres?sslmode=require",true);
    db = new PgDatabase("postgresql://fixture:fixture@db.prisma.io/postgres?sslmode=require");
  }, 40000);
  afterAll(async () => {
    try {
      await Promise.all([attester?.close(),issuer?.close(), syncer?.end(), writer?.close(), db?.close(), owner?.end(), observer?.end()]);
    } finally {
      if (started) control("-m", "immediate", "stop");
      if (root) rmSync(root, { recursive: true, force: true });
    }
  }, 20000);

  it.each(["execute on function poggle.stage_revision(uuid,text,text,text,text,integer,text,jsonb) to poggle_runtime",
    "execute on function poggle.stage_decision(uuid,text,text,text,text,uuid,uuid,uuid,text,jsonb,jsonb) to poggle_runtime",
    "insert(spki) on poggle.review_operators to runner",
    "update(withdrawn_at) on poggle.review_operators to poggle_runtime",
    "select(reviewer) on poggle.review_operators to runner",
    "insert(context) on poggle.review_keys to runner",
    "update(withdrawn_at) on poggle.review_keys to poggle_runtime",
    "select(fingerprint) on poggle.review_keys to runner",
    "insert(result_sha) on poggle.review_proofs to runner",
    "select(authority_digest) on poggle.review_proofs to poggle_runtime",
    "insert(fingerprint) on poggle.eval_decisions to runner",
    "insert(reason) on poggle.eval_reviews to runner",
    "execute on function poggle.approval_continuity(uuid,uuid,text,text,jsonb) to runner",
    "execute on function poggle.approval_continuity(uuid,uuid,text,text,jsonb) to poggle_runtime",
    "execute on function poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text) to runner",
    "execute on function poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text) to poggle_runtime"
  ])("refuses writer privilege drift and recovers on the same pool: %s",async access=>{
    await owner.query("grant "+access);
    try {
      await expect(db.transaction(async()=>true)).rejects.toThrow("unsafe privileges");
    } finally {
      await owner.query("revoke "+access.replace(" to "," from "));
    }
    expect(await db.transaction(async()=>true)).toBe(true);
  });

  it.each(["eval_decisions","eval_revisions"])("denies direct inserts on %s to the evaluation login",async table=>{
    await expect(db.transaction(tx=>tx.query("insert into poggle."+table+" select * from poggle."+table+" where false")))
      .rejects.toThrow(/permission denied/);
  });

  it("prevents direct review inserts even for the dedicated writer",async()=>{
    await owner.query("grant poggle_review_writer to runner");
    try {
      await expect(db.transaction(tx=>tx.query("insert into poggle.eval_reviews select * from poggle.eval_reviews where false")))
        .rejects.toThrow(/permission denied/);
    } finally {
      await owner.query("revoke poggle_review_writer from runner");
    }
  });

  it("refuses a runtime login sharing the issuer group",async()=>{
    await owner.query("grant poggle_session_issuer to runner");
    try {
      await expect(db.transaction(async()=>true)).rejects.toThrow("unsafe privileges");
    } finally {
      await owner.query("revoke poggle_session_issuer from runner");
    }
  });

  it.each([
    ["insert","eval_decisions"], ["insert(result)","eval_decisions"], ["insert(definition)","eval_revisions"],
    ["insert","session_observations"], ["select(observed_at)","session_observations"],
    ["select(login_oid)","session_issuers"], ["insert","session_issuers"],
    ["update(closed_at)","review_logins"], ["select","review_logins"],
    ["select(digest)", "review_sessions"], ["insert", "review_sessions"],
    ["update(revoked_at)", "review_sessions"], ["delete", "review_sessions"],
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

  function updateFor(id:string) {
    const now=Math.floor(Date.now()/1000);
    const pins={workspace:id,organization:"org",installation:"isolated"};
    const document={
      ...pins,version:1,observedAt:now,validUntil:now+120,
      principals:[{id:"writer",kind:"agent",aliases:["local"],status:"active"}],
      grants:[{id:"submit",holder:"writer",clientId:"fixture",revoked:true,parent:null,
        notBefore:1,expiresAt:now+500,scopes:["evals:verify"]}],
      operations:[{operation:randomUUID(),subject:"task",subjectRevision:"a".repeat(64),
        suiteDigest:"b".repeat(64),submitterGrant:"submit",submitterTokenDigest:"c".repeat(64),
        contributorsComplete:true,contributors:[],superseded:false,stage:"pending"}],
    };
    return {pins,input:{expected:"1",revision:"2",document}};
  }

  async function provision() {
    const id=randomUUID(), source=updateFor(id);
    await owner.query("select set_config('poggle.workspace_id',$1,false)",[id]);
    await owner.query("insert into poggle.workspaces values($1,'org',false)",[id]);
    const first=structuredClone(source.input.document);
    first.grants[0].revoked=false;
    await owner.query("insert into poggle.authority_versions values($1,1,$2)",[id,JSON.stringify(first)]);
    await owner.query("insert into poggle.authority_heads values($1,1)",[id]);
    await owner.query("insert into poggle.authority_stops(workspace_id) values($1)",[id]);
    const state=async()=> (await observer.query(`select h.revision,s.stopped,s.generation,
      v.document #>> '{grants,0,revoked}' as revoked,
      (select count(*)::int from poggle.authority_versions where workspace_id=$1) as versions
      from poggle.authority_heads h join poggle.authority_versions v using(workspace_id,revision)
      join poggle.authority_stops s using(workspace_id) where h.workspace_id=$1`,[id])).rows[0];
    return {...source,state};
  }

  it("reports distinct publish, replay and conflict outcomes through the operator command",async()=>{
    const {pins,input,state}=await provision();
    const preload=join(root,"local-pool.cjs");
    // The child cannot use the parent Vitest mock. Route the Pool to the
    // disposable PostgreSQL process and keep credentials out of stdout.
    writeFileSync(preload,`
      const pg=require("node:module").createRequire(process.cwd()+"/package.json")("pg");
      pg.Pool=class extends pg.Pool {
        constructor() {super({...JSON.parse(process.env.PILOT_LOCAL),user:"syncer"})}
      };
    `);
    const run=(data:unknown)=>spawnSync(process.execPath,[
      "--require",preload,"--import","tsx","scripts/prisma-authority.ts","--publish",
    ],{encoding:"utf8",input:JSON.stringify(data),timeout:8000,env:{
      NODE_ENV:"test",PATH:process.env.PATH,PILOT_LOCAL:JSON.stringify(local),
      POGGLE_AUTHORITY_DIRECT_URL:"postgresql://syncer:fixture@db.prisma.io/postgres?sslmode=require",
      POGGLE_AUTHORITY_WORKSPACE:pins.workspace,POGGLE_AUTHORITY_INSTALLATION:pins.installation,
      POGGLE_AUTHORITY_ORGANIZATION:pins.organization,
    }});
    expect(run(input)).toMatchObject({status:0,stdout:'{"outcome":"published"}\n',stderr:""});
    expect(run(input)).toMatchObject({status:2,stdout:'{"outcome":"replayed"}\n',stderr:""});
    input.document.grants[0].revoked=false;
    expect(run(input)).toMatchObject({status:1,stdout:'{"outcome":"conflict"}\n',stderr:""});
    expect(await state()).toMatchObject({versions:2,revoked:"true"});
  },30000);

  it("keeps publication separate from runtime, stop control and directory reads",async()=>{
    const {pins,input,state}=await provision();
    expect(await publishAuthority(db,pins,input)).toBe("unconfirmed");
    for (const sql of ["select * from poggle.authority_versions","update poggle.authority_stops set stopped=false",
      "update poggle.authority_heads set revision=2","select * from poggle.api_tokens",
      "select poggle.local_authority(null,true)","select poggle.review_session(null,null,true)"])
      await expect(writer.transaction(tx=>tx.query(sql))).rejects.toThrow(/permission denied/);
    for (const entry of ["poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text)",
      "poggle.stage_decision(uuid,text,text,text,text,uuid,uuid,uuid,text,jsonb,jsonb)",
      "poggle.stage_revision(uuid,text,text,text,text,integer,text,jsonb)"]) {
      const access="execute on function "+entry;
      await owner.query("grant "+access+" to syncer");
      try {
        expect(await publishAuthority(writer,pins,input)).toBe("unconfirmed");
      } finally {
        await owner.query("revoke "+access+" from syncer");
      }
    }
    await owner.query("grant poggle_authority_publisher to runner");
    try {
      await expect(db.transaction(async()=>true)).rejects.toThrow("unsafe privileges");
    } finally {
      await owner.query("revoke poggle_authority_publisher from runner");
    }
    expect(await state()).toMatchObject({revision:"1",versions:1});
  });

  it.each(["syncer","poggle_authority_publisher"])("refuses privilege drift on %s and recovers on the same pool",async role=>{
    const {pins,input,state}=await provision();
    await owner.query("grant update(stopped) on poggle.authority_stops to "+role);
    try {
      expect(await publishAuthority(writer,pins,input)).toBe("unconfirmed");
      expect(await state()).toMatchObject({versions:1});
    } finally {
      await owner.query("revoke update(stopped) on poggle.authority_stops from "+role);
    }
    expect(await publishAuthority(writer,pins,input)).toBe("published");
  });

  it("blocks a publisher sharing the issuer role even without inheritance",async()=>{
    const {pins,input,state}=await provision();
    await owner.query("grant poggle_session_issuer to syncer with inherit false");
    try {
      expect(await publishAuthority(writer,pins,input)).toBe("unconfirmed");
      expect(await state()).toMatchObject({versions:1});
    } finally {
      await owner.query("revoke poggle_session_issuer from syncer");
    }
    expect(await publishAuthority(writer,pins,input)).toBe("published");
  });

  it("rolls back both the version and head after a transaction failure",async()=>{
    const {pins,input,state}=await provision();
    const broken:Database={transaction:run=>writer.transaction(async tx=>{
      expect(await run(tx)).toBe("published");
      throw Error("simulated failure before commit");
    })};
    expect(await publishAuthority(broken,pins,input)).toBe("unconfirmed");
    expect(await state()).toMatchObject({revision:"1",versions:1,revoked:"false"});
    expect(await publishAuthority(writer,pins,input)).toBe("published");
  });

  it("confirms a lost commit without resurrecting a superseded grant or clearing a stop",async()=>{
    const {pins,input,state}=await provision();
    const lost:Database={transaction:async run=>{await writer.transaction(run);throw Error("reply lost")}};
    const original=structuredClone(input);
    original.document.grants[0].revoked=false;
    expect(await publishAuthority(lost,pins,original)).toBe("unconfirmed");
    expect(await publishAuthority(writer,pins,original)).toBe("replayed");
    expect(await publishAuthority(writer,pins,input)).toBe("conflict");
    const revision="9007199254740993";
    expect(await publishAuthority(writer,pins,{...input,expected:"2",revision})).toBe("published");
    expect(await publishAuthority(writer,pins,original)).toBe("replayed");
    expect(await publishAuthority(writer,pins,{...original,expected:"2",revision:"9007199254740994"})).toBe("conflict");
    expect(await state()).toEqual({revision,stopped:true,generation:"1",versions:3,revoked:"true"});
  });

  it("serializes two successors of one head with no orphan version",async()=>{
    const {pins,input,state}=await provision();
    const results=await Promise.all(["2","3"].map(revision=>publishAuthority(writer,pins,{...input,revision})));
    expect(results.sort()).toEqual(["conflict","published"]);
    expect(await state()).toMatchObject({versions:2,revoked:"true"});
  });

  it("refuses stale, future, overlong and regressing observation times",async()=>{
    const {pins,input,state}=await provision();
    const now=input.document.observedAt;
    for (const [observedAt,validUntil] of [[now-70,now+30],[now+60,now+120],[now,now+301],[now-1,now+120],[now,now]]) {
      expect(await publishAuthority(writer,pins,{...input,document:{...input.document,observedAt,validUntil}})).toBe("stale");
    }
    expect(await state()).toMatchObject({versions:1});
  });

  it("checks the database clock again after waiting behind a locked head",async()=>{
    const {pins,input,state}=await provision();
    const id=pins.workspace;
    await owner.query("begin");
    const pid=(await owner.query("select pg_backend_pid() pid")).rows[0].pid;
    await owner.query("select * from poggle.authority_heads where workspace_id=$1 for update",[id]);
    input.document.validUntil=Math.floor(Date.now()/1000)+2;
    const pending=publishAuthority(writer,pins,input);
    try {
      await vi.waitFor(async()=>{
        const blocked=await observer.query("select 1 from pg_stat_activity where usename='syncer' and $1=any(pg_blocking_pids(pid))",[pid]);
        expect(blocked.rowCount).toBe(1);
      },{interval:10,timeout:1200});
      await observer.query("select pg_sleep(greatest(0,$1-extract(epoch from clock_timestamp())))",[input.document.validUntil]);
    } finally {await owner.query("rollback")}
    expect(await pending).toBe("stale");
    expect(await state()).toMatchObject({versions:1});
  },10000);

  it("rejects foreign bindings even when the caller supplies matching incorrect pins",async()=>{
    const {pins,input,state}=await provision();
    for (const patch of [{workspace:randomUUID()},{organization:"other"},{installation:"other"}]) {
      const foreign={...input,document:{...input.document,...patch}};
      expect(await publishAuthority(writer,pins,foreign)).toBe("unbound");
      expect(await publishAuthority(writer,{...pins,...patch},foreign)).toBe("unbound");
    }
    const result=await writer.transaction(async tx=>{
      await tx.query("select set_config('poggle.workspace_id',$1,true)",[randomUUID()]);
      return tx.query("select poggle.publish_authority($1,1,2,$2) outcome",[pins.workspace,JSON.stringify(input.document)]);
    });
    expect(result.rows).toEqual([{outcome:"invalid"}]);
    expect(await state()).toMatchObject({versions:1});
  });

  it("rejects malformed identity graphs, duplicate operations and imprecise revisions before SQL",async()=>{
    const {pins,input}=updateFor(randomUUID());
    const d=input.document, g=d.grants[0], p=d.principals[0];
    const transaction=vi.fn(async()=>{throw Error("unexpected transaction")});
    for (const patch of [{observedAt:undefined},{grants:[g,g]},{grants:[{...g,parent:g.id}]},
      {grants:[{...g,holder:"local"}]},{principals:[p,{...p,id:"other"}]},
      {operations:[...d.operations,{...d.operations[0],operation:d.operations[0].operation.toUpperCase()}]},
      {operations:[{...d.operations[0],contributorsComplete:false}]},{stopped:false}]) {
      expect(await publishAuthority({transaction},pins,{...input,document:{...d,...patch}})).toBe("invalid");
    }
    for (const revision of ["0","1","02","9223372036854775808","not-a-revision",2])
      expect(await publishAuthority({transaction},pins,{...input,revision})).toBe("invalid");
    expect(transaction).not.toHaveBeenCalled();
  });

  function loginEvent() {
    const observedAt=Math.floor(Date.now()/1000);
    return {action:"issue",loginId:randomUUID(),reviewerId:"human",clientId:"web",
      grantId:"review",observedAt,expiresAt:observedAt+600};
  }

  async function bindIssuer(scope:{workspace:string;organization:string;installation:string}) {
    await owner.query(`insert into poggle.session_issuers values('authn'::regrole,'authn',$1,$2,$3)
      on conflict(login_oid) do update set workspace_id=excluded.workspace_id,
      organization=excluded.organization,installation=excluded.installation`,
      [scope.workspace,scope.organization,scope.installation]);
  }

  async function identityFixture() {
    const {pins,input}=await provision();
    const d=input.document;
    d.principals.push({id:"human",kind:"human",aliases:[],status:"active"});
    d.grants.push({...d.grants[0],id:"review",holder:"human",clientId:"web",revoked:false,scopes:["evals:review"]});
    d.validUntil=d.observedAt+300;
    expect(await publishAuthority(writer,pins,input)).toBe("published");
    await owner.query("update poggle.authority_stops set stopped=false where workspace_id=$1",[pins.workspace]);
    await bindIssuer(pins);
    const sessions=async()=> (await observer.query(`select session_id,digest,revoked_at,
      extract(epoch from expires_at)::bigint::text as deadline from poggle.review_sessions where workspace_id=$1`,
      [pins.workspace])).rows;
    return {pins,sessions,input};
  }

  it("refuses issue at the upstream freshness boundary",async()=>{
    const {pins,sessions}=await identityFixture();
    const login=loginEvent();
    expect(await syncReviewLogin(issuer,pins,{...login,observedAt:login.observedAt-15})).toEqual({status:"denied"});
    expect(await sessions()).toEqual([]);
  });

  async function lookupLogin(w:string,secret:string,lock=false) {
    await observer.query("select set_config('poggle.workspace_id',$1,false)",[w]);
    const r=await observer.query("select poggle.review_session($1,$2,$3) as value",
      [w,reviewSessionDigest(secret),lock]);
    return r.rows[0].value;
  }

  // Independent synthetic provider. Sign the wire tuple without importing
  // the verifier's serializer or sharing any private key with the adapter.
  function sourceFixture(scope: Parameters<typeof syncReviewLogin>[1]) {
    const {privateKey,publicKey}=generateKeyPairSync("ed25519");
    const login={loginId:randomUUID(),reviewerId:"human",clientId:"web",grantId:"review"};
    const proof=(c:ReviewChallenge, state:"active"|"closed"="active",
      observedAt=Math.floor(Date.now()/1000), expiresAt:number|null=state==="active"?observedAt+600:null)=>{
      const body=["poggle.review.source.v1",c.nonce,c.action,c.workspace,c.organization,c.installation,
        c.loginId,c.reviewerId,c.clientId,c.grantId,state,observedAt,expiresAt];
      const signature=sign(null,Buffer.from(JSON.stringify(body)),privateKey).toString("base64url");
      return {state,observedAt,expiresAt,signature};
    };
    const issue={scope,login,action:"issue" as const};
    const confirm={...issue,action:"confirm" as const};
    const active=async(c:ReviewChallenge)=>proof(c);
    const open=async()=>{
      const result=await checkReviewLogin(issuer,issue,publicKey,active);
      if(result.status!=="issued") throw Error("Missing authenticated session");
      return result;
    };
    return {proof,issue,confirm,active,open,publicKey};
  }

  it("signed source issues once, confirms without secrets and closes on authenticated logout",async()=>{
    const {pins}=await identityFixture();
    const f=sourceFixture(pins);
    const first=await f.open();
    const refreshed=await checkReviewLogin(issuer,f.confirm,f.publicKey,f.active);
    expect(refreshed).toEqual({status:"confirmed",freshUntil:expect.any(Number)});
    expect(await lookupLogin(pins.workspace,first.secret)).toMatchObject({sessionId:first.sessionId});
    expect(await checkReviewLogin(issuer,f.confirm,f.publicKey,async c=>f.proof(c,"closed")))
      .toEqual({status:"closed",reason:"revoked"});
    expect(await lookupLogin(pins.workspace,first.secret)).toBeNull();
    expect(await checkReviewLogin(issuer,f.issue,f.publicKey,f.active)).toEqual({status:"closed",reason:"issuer"});
  });

  it("signed source rejects the identical affirmative response on a second challenge",async()=>{
    const {pins}=await identityFixture();
    const f=sourceFixture(pins);
    const first=await f.open();
    let cached:unknown;
    const replay=async(c:ReviewChallenge)=>cached??=f.proof(c);
    expect(await checkReviewLogin(issuer,f.confirm,f.publicKey,replay)).toMatchObject({status:"confirmed"});
    expect(await checkReviewLogin(issuer,f.confirm,f.publicKey,replay)).toEqual({status:"closed",reason:"proof"});
    expect(await lookupLogin(pins.workspace,first.secret,true)).toBeNull();
  });

  it("signed source binds every target field and closes only the pinned login on mismatch",async()=>{
    const {pins,sessions}=await identityFixture();
    const healthy=await sourceFixture(pins).open();
    for(const mismatch of [{workspace:randomUUID()},{organization:"other"},{installation:"other"},
      {loginId:randomUUID()},{reviewerId:"alias"},{clientId:"mobile"},{grantId:"other"},{action:"confirm" as const}]) {
      const f=sourceFixture(pins);
      expect(await checkReviewLogin(issuer,f.issue,f.publicKey,async c=>f.proof({...c,...mismatch})))
        .toEqual({status:"closed",reason:"proof"});
      expect(await checkReviewLogin(issuer,f.issue,f.publicKey,f.active)).toEqual({status:"closed",reason:"issuer"});
    }
    expect(await sessions()).toHaveLength(1);
    expect(await lookupLogin(pins.workspace,healthy.secret,true)).toMatchObject({sessionId:healthy.sessionId});
  });

  it("signed source rejects unexpected signers, altered fields and malformed envelopes",async()=>{
    const {pins,sessions}=await identityFixture();
    const other=sourceFixture(pins);
    for(const edit of ["key","tamper","shape","encoding","algorithm"]) {
      const f=sourceFixture(pins);
      const key=edit==="algorithm"?generateKeyPairSync("ed448").publicKey:f.publicKey;
      const result=await checkReviewLogin(issuer,f.issue,key,async c=>{
        if(edit==="key") return other.proof(c);
        const reply=f.proof(c);
        if(edit==="tamper") return {...reply,expiresAt:reply.observedAt+100};
        if(edit==="encoding") return {...reply,signature:reply.signature+"=="};
        return {...reply,extra:true};
      });
      expect(result).toEqual({status:"closed",reason:edit==="algorithm"?"configuration":"proof"});
    }
    expect(await sessions()).toHaveLength(0);
  });

  it("signed source holds past and future source clocks and elapsed upstream deadlines",async()=>{
    const {pins,sessions}=await identityFixture();
    for(const offset of [-1,10,0]) {
      const f=sourceFixture(pins);
      const t=Math.floor(Date.now()/1000);
      expect(await checkReviewLogin(issuer,f.issue,f.publicKey,async c=>f.proof(c,"active",t+offset,offset?t+60:t)))
        .toEqual({status:"closed",reason:offset?"clock":"expired"});
    }
    expect(await sessions()).toHaveLength(0);
  });

  it("signed source closes on timeout, ignores a late response and requires a new login",async()=>{
    const {pins}=await identityFixture();
    const f=sourceFixture(pins);
    const first=await f.open();
    let aborted=false;
    let late!:()=>void;
    const result=await checkReviewLogin(issuer,f.confirm,f.publicKey,(c,signal)=>new Promise(resolve=>{
      signal.addEventListener("abort",()=>{aborted=true});
      late=()=>resolve(f.proof(c));
    }));
    expect(aborted).toBe(true);
    expect(result).toEqual({status:"closed",reason:"unavailable"});
    late();
    expect(await lookupLogin(pins.workspace,first.secret)).toBeNull();
    expect(await checkReviewLogin(issuer,f.confirm,f.publicKey,f.active)).toEqual({status:"closed",reason:"issuer"});
    await sourceFixture(pins).open();
  });

  it("signed source cannot revive a login closed during an in flight provider request",async()=>{
    const {pins}=await identityFixture();
    const f=sourceFixture(pins);
    const first=await f.open();
    let deliver!:()=>void;
    const pending=checkReviewLogin(issuer,f.confirm,f.publicKey,c=>new Promise(resolve=>{
      const valid=f.proof(c);
      deliver=()=>resolve(valid);
    }));
    const revoked=await checkReviewLogin(issuer,f.confirm,f.publicKey,async c=>f.proof(c,"closed"));
    deliver();
    expect(revoked).toEqual({status:"closed",reason:"revoked"});
    expect(await pending).toEqual({status:"closed",reason:"issuer"});
    expect(await lookupLogin(pins.workspace,first.secret)).toBeNull();
  });

  it("signed source refuses untrusted target fields before calling the provider or database",async()=>{
    const {pins}=await identityFixture();
    const f=sourceFixture(pins);
    const transaction=vi.fn(), probe=vi.fn();
    const malformed={...f.issue,login:{...f.issue.login,observedAt:1}};
    expect(await checkReviewLogin({transaction},malformed,f.publicKey,probe))
      .toEqual({status:"stop_required",reason:"configuration"});
    expect(transaction).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
  });

  it("signed source reconciles lost issue replies through durable logout",async()=>{
    const {pins,sessions}=await identityFixture();
    const f=sourceFixture(pins);
    let lost=true;
    const uncertain:Database={async transaction(run){
      const reply=await issuer.transaction(run);
      if(lost){lost=false;throw Error("lost commit reply")}
      return reply;
    }};
    expect(await checkReviewLogin(uncertain,f.issue,f.publicKey,f.active)).toEqual({status:"closed",reason:"issuer"});
    expect(await sessions()).toMatchObject([{revoked_at:expect.any(Date)}]);
    expect(await checkReviewLogin(issuer,f.issue,f.publicKey,f.active)).toEqual({status:"closed",reason:"issuer"});
  });

  it("signed source escalates unconfirmed closure and recovers without clearing an operator stop",async()=>{
    const {pins}=await identityFixture();
    const f=sourceFixture(pins);
    const first=await f.open();
    const offline=async()=>{throw Error(first.secret)};
    const down:Database={async transaction(){throw Error("database unavailable")}};
    expect(await checkReviewLogin(down,f.confirm,f.publicKey,offline))
      .toEqual({status:"stop_required",reason:"unavailable"});
    await owner.query("update poggle.authority_stops set stopped=true where workspace_id=$1",[pins.workspace]);
    expect(await checkReviewLogin(issuer,f.confirm,f.publicKey,offline)).toEqual({status:"closed",reason:"unavailable"});
    expect(await lookupLogin(pins.workspace,first.secret)).toBeNull();
    const next=sourceFixture(pins);
    expect(await checkReviewLogin(issuer,next.issue,next.publicKey,next.active))
      .toEqual({status:"closed",reason:"issuer"});
    expect((await owner.query("select stopped from poggle.authority_stops where workspace_id=$1",[pins.workspace]))
      .rows).toEqual([{stopped:true}]);
  });

  it("renews only one exact login without extending its hard deadline or issuing another secret",async()=>{
    const {pins}=await identityFixture();
    const login=loginEvent();
    login.observedAt-=8;
    login.expiresAt=login.observedAt+20;
    const issued=await syncReviewLogin(issuer,pins,login);
    if (issued.status!=="issued") throw Error("Issue failed");
    expect(issued.freshUntil).toBe(login.observedAt+15);
    const lookup=()=>lookupLogin(pins.workspace,issued.secret);
    expect(await lookup()).toMatchObject({expiresAt:issued.freshUntil});
    const confirm={...login,action:"confirm",observedAt:Math.floor(Date.now()/1000)};
    for (const mismatch of [{loginId:randomUUID()},{clientId:"other"},{reviewerId:"alias"},
      {grantId:"other"},{observedAt:login.observedAt-1},{observedAt:confirm.observedAt+60},
      {expiresAt:login.expiresAt-1}])
      expect(await syncReviewLogin(issuer,pins,{...confirm,...mismatch})).toEqual({status:"denied"});
    expect(await syncReviewLogin(issuer,{...pins,installation:"other"},confirm)).toEqual({status:"denied"});
    expect(await syncReviewLogin(issuer,pins,{...confirm,extra:true})).toEqual({status:"invalid"});
    expect(await lookup()).toMatchObject({expiresAt:issued.freshUntil});
    for (let i=0;i<2;i++)
      expect(await syncReviewLogin(issuer,pins,confirm)).toEqual({status:"confirmed",freshUntil:login.expiresAt});
    expect(await lookup()).toMatchObject({expiresAt:login.expiresAt});
    expect(await syncReviewLogin(issuer,pins,{...login,action:"confirm"})).toEqual({status:"denied"});
    const history=await observer.query(`select observed_at::text from poggle.session_observations
      where session_id=$1 order by observed_at`,[issued.sessionId]);
    expect(history.rows.map(r=>r.observed_at)).toEqual([String(login.observedAt),String(confirm.observedAt)]);
    expect(await syncReviewLogin(issuer,pins,{action:"logout",loginId:login.loginId})).toEqual({status:"closed"});
    expect(await syncReviewLogin(issuer,pins,confirm)).toEqual({status:"denied"});
    expect(await lookup()).toBeNull();
  });

  it("holds a missing callback across lock waits even as a second login remains fresh",async()=>{
    const {pins}=await identityFixture();
    const login=loginEvent();
    login.observedAt-=12;
    const issued=await syncReviewLogin(issuer,pins,login);
    const second=await syncReviewLogin(issuer,pins,loginEvent());
    if (issued.status!=="issued" || second.status!=="issued") throw Error("Issue failed");
    expect(await lookupLogin(pins.workspace,issued.secret)).toMatchObject({expiresAt:issued.freshUntil});
    await owner.query("begin");
    const confirm={...login,action:"confirm",observedAt:Math.floor(Date.now()/1000)};
    const pid=(await owner.query("select pg_backend_pid() pid")).rows[0].pid;
    await owner.query("select 1 from poggle.review_sessions where session_id=$1 for update",[issued.sessionId]);
    const pending=syncReviewLogin(issuer,pins,confirm);
    try {
      await vi.waitFor(async()=>{
        const waiting=await observer.query(`select 1 from pg_stat_activity where usename='authn'
          and $1=any(pg_blocking_pids(pid))`,[pid]);
        expect(waiting.rowCount).toBe(1);
      },{interval:10,timeout:1500});
      await observer.query("select pg_sleep(greatest(0,$1-extract(epoch from clock_timestamp())+0.02))",[issued.freshUntil]);
    } finally {
      await owner.query("commit");
    }
    expect(await pending).toEqual({status:"denied"});
    expect(await lookupLogin(pins.workspace,issued.secret,true)).toBeNull();
    expect(await lookupLogin(pins.workspace,second.secret,true)).toMatchObject({sessionId:second.sessionId});
    expect(await syncReviewLogin(issuer,pins,{...confirm,observedAt:Math.floor(Date.now()/1000)}))
      .toEqual({status:"denied"});
    expect(await syncReviewLogin(issuer,pins,{...login,observedAt:Math.floor(Date.now()/1000)}))
      .toEqual({status:"consumed"});
    expect(await syncReviewLogin(issuer,pins,{action:"logout",loginId:login.loginId})).toEqual({status:"closed"});
    expect(await syncReviewLogin(issuer,pins,loginEvent())).toMatchObject({status:"issued"});
  },10000);

  it("rejects an unobserved session on upgrade and rolls back a stale direct writer at commit",async()=>{
    expect(await lookupLogin(legacy,legacySecret)).toBeNull();
    const session=await issue(randomBytes(32).toString("base64url"),"legacy",legacy,120,13);
    await owner.query("begin");
    try {
      await owner.query(`insert into poggle.eval_reviews
        (workspace_id,run_id,request_id,action,reason,reviewer,client_id,grant_id,installation,
         authority_revision,authority_digest,session_id)
        values($1,$2,$3,'approve','Examined','human','web','review','pilot','1/1',repeat('d',64),$4)`,
        [legacy,fresh,randomUUID(),session]);
      await owner.query(`select pg_sleep(greatest(0,observed_at+15-extract(epoch from clock_timestamp())+0.02))
        from poggle.session_observations where session_id=$1`,[session]);
      await expect(owner.query("commit")).rejects.toThrow(/Unconfirmed review session/);
    } finally {
      await owner.query("rollback");
    }
    expect((await owner.query("select 1 from poggle.eval_reviews where run_id=$1",[fresh])).rowCount).toBe(0);
  });

  it("refuses a renewal whose transaction outlives the earlier observation",async()=>{
    const {pins}=await identityFixture();
    const login=loginEvent();
    login.observedAt-=12;
    const issued=await syncReviewLogin(issuer,pins,login);
    if (issued.status!=="issued") throw Error("Issue failed");
    let staged=false;
    const delayed:Database={transaction:run=>issuer.transaction(async sql=>{
      const result=await run(sql);
      staged=true;
      await sql.query("select pg_sleep(greatest(0,$1-extract(epoch from clock_timestamp())+0.02))",
        [issued.freshUntil]);
      return result;
    })};
    const outcome=await syncReviewLogin(delayed,pins,{...login,action:"confirm",observedAt:Math.floor(Date.now()/1000)});
    expect(staged).toBe(true);
    expect(outcome).toEqual({status:"unconfirmed"});
    expect(await lookupLogin(pins.workspace,issued.secret)).toBeNull();
    expect((await observer.query("select 1 from poggle.session_observations where session_id=$1",
      [issued.sessionId])).rowCount).toBe(1);
  },10000);

  it("measures the full unattended hold window against the database clock",async()=>{
    const {pins}=await identityFixture();
    const login=loginEvent();
    const issued=await syncReviewLogin(issuer,pins,login);
    if (issued.status!=="issued") throw Error("Issue failed");
    expect(issued.freshUntil-login.observedAt).toBe(15);
    await observer.query("select set_config('poggle.workspace_id',$1,false)",[pins.workspace]);
    const sample=async()=> (await observer.query(`select
      extract(epoch from clock_timestamp())::double precision-$3::double precision as age,
      poggle.review_session($1,$2,true) is not null as active`,
      [pins.workspace,reviewSessionDigest(issued.secret),login.observedAt])).rows[0];
    expect((await sample()).active).toBe(true);
    await observer.query("select pg_sleep(greatest(0,$1-extract(epoch from clock_timestamp())-1))",[issued.freshUntil]);
    const before=await sample();
    await observer.query("select pg_sleep(greatest(0,$1-extract(epoch from clock_timestamp())+0.01))",[issued.freshUntil]);
    const after=await sample();
    console.info("Review freshness samples (seconds)",{before,after});
    expect(before.age).toBeGreaterThanOrEqual(14);
    expect(before.active).toBe(true);
    expect(after.age).toBeGreaterThanOrEqual(15);
    expect(after.active).toBe(false);
  },25000);

  it("issues one bounded credential and closes it even during a stop",async()=>{
    const {pins,sessions}=await identityFixture();
    const login=loginEvent();
    const result=await syncReviewLogin(issuer,pins,login);
    expect(result.status).toBe("issued");
    if (result.status!=="issued") throw Error("Missing credential");
    expect(result.expiresAt).toBe(login.observedAt+120);
    expect(await sessions()).toEqual([{session_id:result.sessionId,digest:reviewSessionDigest(result.secret),
      revoked_at:null,deadline:String(result.expiresAt)}]);
    expect(await syncReviewLogin(issuer,pins,login)).toEqual({status:"consumed"});
    await owner.query("update poggle.authority_stops set stopped=true where workspace_id=$1",[pins.workspace]);
    expect(await syncReviewLogin(issuer,pins,loginEvent())).toEqual({status:"denied"});
    const logout={action:"logout",loginId:login.loginId};
    for (let i=0;i<2;i++) expect(await syncReviewLogin(issuer,pins,logout)).toEqual({status:"closed"});
    expect(await sessions()).toEqual([expect.objectContaining({revoked_at:expect.any(Date)})]);
  });

  it("consumes a logout before login and never issues an orphan on duplicate delivery",async()=>{
    const {pins,sessions}=await identityFixture();
    const login=loginEvent();
    expect(await syncReviewLogin(issuer,pins,{action:"logout",loginId:login.loginId})).toEqual({status:"closed"});
    expect(await syncReviewLogin(issuer,pins,login)).toEqual({status:"consumed"});
    expect(await sessions()).toEqual([]);
    const next=loginEvent();
    const outcomes=await Promise.all([1,2].map(()=>syncReviewLogin(issuer,pins,next)));
    expect(outcomes.map(o=>o.status).sort()).toEqual(["consumed","issued"]);
    expect(await sessions()).toHaveLength(1);
  });

  it("refuses stale authentication, mismatched pins and untrusted identity overrides",async()=>{
    const {pins,sessions}=await identityFixture();
    const login=loginEvent();
    for (const override of [{workspace:legacy,organization:"legacy"},{installation:"another"},{organization:"other"}])
      expect(await syncReviewLogin(issuer,{...pins,...override},{action:"logout",loginId:login.loginId})).toEqual({status:"denied"});
    for (const override of [{clientId:"other"},{reviewerId:"writer"},{grantId:"submit"},
      {observedAt:login.observedAt-31},{observedAt:login.observedAt+60},{expiresAt:login.observedAt}])
      expect(await syncReviewLogin(issuer,pins,{...login,...override})).toEqual({status:"denied"});
    for (const override of [{digest:"a".repeat(64)},{secret:"client"},{workspace:legacy}])
      expect(await syncReviewLogin(issuer,pins,{...login,...override})).toEqual({status:"invalid"});
    expect(await sessions()).toEqual([]);
    const expiresAt=login.observedAt+45;
    expect(await syncReviewLogin(issuer,pins,{...login,expiresAt})).toMatchObject({status:"issued",expiresAt});
  });

  it("limits issue to a current human with an active direct grant",async()=>{
    const {pins,input,sessions}=await identityFixture();
    const d=input.document;
    let head=2;
    for (const [kind,status,revoked] of [["agent","active",false],["human","erased",false],
      ["human","suspended",false],["human","active",true]] as const) {
      Object.assign(d.principals[1],{kind,status});
      d.grants[1].revoked=revoked;
      expect(await publishAuthority(writer,pins,{expected:String(head),revision:String(++head),document:d})).toBe("published");
      expect(await syncReviewLogin(issuer,pins,loginEvent())).toEqual({status:"denied"});
    }
    expect(await sessions()).toEqual([]);
    d.grants[1].revoked=false;
    d.grants[1].expiresAt=d.observedAt+70;
    d.validUntil=d.observedAt+50;
    expect(await publishAuthority(writer,pins,{expected:String(head),revision:String(++head),document:d})).toBe("published");
    expect(await syncReviewLogin(issuer,pins,loginEvent())).toMatchObject({status:"issued",expiresAt:d.validUntil});
  });

  it("isolates the issuer and fails closed after privilege drift",async()=>{
    const {pins,sessions}=await identityFixture();
    const login=loginEvent();
    for (const sql of ["select * from poggle.review_sessions","select * from poggle.session_issuers",
      "delete from poggle.review_logins","select poggle.local_authority(null,true)",
      "select poggle.publish_authority(null,null,null,null)"])
      await expect(issuer.transaction(tx=>tx.query(sql))).rejects.toThrow(/permission denied/);
    for (const other of [db,writer])
      expect(await syncReviewLogin(other,pins,login)).toEqual({status:"unconfirmed"});
    await owner.query("grant select(digest) on poggle.review_sessions to authn");
    try {
      expect(await syncReviewLogin(issuer,pins,login)).toEqual({status:"unconfirmed"});
      expect(await sessions()).toEqual([]);
    } finally {
      await owner.query("revoke select(digest) on poggle.review_sessions from authn");
    }
    expect(await syncReviewLogin(issuer,pins,login)).toMatchObject({status:"issued"});
  });

  it.each(["issue","logout"] as const)("serializes %s against the opposite event under real contention",async first=>{
    const {pins,sessions}=await identityFixture();
    const login=loginEvent(), logout={action:"logout",loginId:login.loginId};
    const client=new Client({...local,user:"authn"});
    await client.connect();
    try {
      await client.query("begin");
      const pid=(await client.query("select pg_backend_pid() pid")).rows[0].pid;
      // Hold the first transaction open. Do not expose any precommit secret.
      const held:Database={transaction:run=>run({query:async <T>(sql:string,values?:unknown[])=>({
        rows:(await client.query(sql,values)).rows as T[],
      })})};
      const earlier=await syncReviewLogin(held,pins,first==="issue"?login:logout);
      expect(earlier.status).toBe(first==="issue"?"issued":"closed");
      const later=syncReviewLogin(issuer,pins,first==="issue"?logout:login);
      await vi.waitFor(async()=>{
        const blocked=await observer.query(`select 1 from pg_stat_activity where usename='authn'
          and query like 'SELECT poggle.sync_review_login%' and $1=any(pg_blocking_pids(pid))`,[pid]);
        expect(blocked.rowCount).toBe(1);
      },{interval:10,timeout:2500});
      await client.query("commit");
      expect(await later).toEqual({status:first==="issue"?"closed":"consumed"});
      expect(await sessions()).toEqual(first==="issue"?[expect.objectContaining({revoked_at:expect.any(Date)})]:[]);
      expect(await syncReviewLogin(issuer,pins,login)).toEqual({status:"consumed"});
    } finally {
      await client.query("rollback");
      await client.end();
    }
  });

  it("recovers from lost commit replies without reissuing or disclosing a secret",async()=>{
    const {pins,sessions}=await identityFixture();
    const login=loginEvent(), logout={action:"logout",loginId:login.loginId};
    const uncertain:Database={transaction:async run=>{
      await issuer.transaction(run);
      throw Error("Connection dropped after commit");
    }};
    expect(await syncReviewLogin(uncertain,pins,login)).toEqual({status:"unconfirmed"});
    expect(await syncReviewLogin(issuer,pins,login)).toEqual({status:"consumed"});
    expect(await syncReviewLogin(uncertain,pins,logout)).toEqual({status:"unconfirmed"});
    expect(await syncReviewLogin(issuer,pins,logout)).toEqual({status:"closed"});
    expect(await sessions()).toEqual([expect.objectContaining({revoked_at:expect.any(Date)})]);
  });

  async function issue(secret:string, org:string, tenant=workspace, lifetime=300, age=0) {
    await owner.query("select set_config('poggle.workspace_id',$1,false)",[tenant]);
    const r=await owner.query(`insert into poggle.review_sessions
      (workspace_id,digest,organization,installation,principal,client_id,grant_id,issued_at,expires_at)
      values($1,$2,$3,'pilot','human','web','review',now()-interval '10 seconds',
        now()+$4::int*interval '1 second') returning session_id`,
      [tenant,reviewSessionDigest(secret),org,lifetime]);
    if (lifetime>0) await owner.query(`insert into poggle.session_observations(workspace_id,session_id,observed_at)
      values($1,$2,floor(extract(epoch from clock_timestamp()))-$3::int)`,[tenant,r.rows[0].session_id,age]);
    return r.rows[0].session_id as string;
  }

  it("preserves legacy history but rejects missing, mismatched and revoked sessions at commit",async()=>{
    const past=await owner.query("select session_id,action from poggle.eval_reviews where run_id=$1",[historical]);
    expect(past.rows).toEqual([{session_id:null,action:"reject"}]);
    const session=await issue(randomBytes(32).toString("base64url"),"legacy",legacy);
    const insert=(id:string|null,human:string)=>owner.query(`insert into poggle.eval_reviews
      (workspace_id,run_id,request_id,action,reason,reviewer,client_id,grant_id,installation,
       authority_revision,authority_digest,session_id)
      values($1,$2,$3,'approve','Examined',$4,'web','review','pilot','1/1',repeat('d',64),$5)`,
      [legacy,fresh,randomUUID(),human,id]);
    await expect(insert(null,"human")).rejects.toThrow(/session_required/);
    await expect(insert(session,"impostor")).rejects.toThrow(/Unconfirmed review session/);
    await owner.query("begin");
    try {
      await insert(session,"human");
      await owner.query("update poggle.review_sessions set revoked_at=now() where session_id=$1",[session]);
      await expect(owner.query("commit")).rejects.toThrow(/Unconfirmed review session/);
    } finally {
      await owner.query("rollback");
    }
    expect((await owner.query("select 1 from poggle.eval_reviews where run_id=$1",[fresh])).rowCount).toBe(0);
  });

  it("rejects a shared runtime session lookup grant before application work",async()=>{
    const access="execute on function poggle.review_session(uuid,text,boolean)";
    await owner.query("grant "+access+" to poggle_runtime");
    const run=vi.fn(async()=>true);
    try {
      await expect(db.transaction(run)).rejects.toThrow("unsafe privileges");
      expect(run).not.toHaveBeenCalled();
    } finally {
      await owner.query("revoke "+access+" from poggle_runtime");
    }
  });

  it("isolates session lookup and accepts only an irreversible revocation",async()=>{
    const other=randomUUID(), secret=randomBytes(32).toString("base64url");
    await owner.query("insert into poggle.workspaces values ($1,'second',false)",[other]);
    const id=await issue(secret,"second",other);
    const lookup=async (scope:string,target:string)=>db.transaction(async sql=>{
      await sql.query("select set_config('poggle.workspace_id',$1,true)",[scope]);
      return (await sql.query<{value:unknown}>("select poggle.review_session($1,$2,false) as value",
        [target,reviewSessionDigest(secret)])).rows[0].value;
    });
    await expect(lookup(other,other)).rejects.toThrow(/permission denied/);
    await owner.query("grant poggle_review_writer to runner");
    try {
      expect(await lookup(workspace,other)).toBeNull();
      expect(await lookup(workspace,workspace)).toBeNull();
      const found=await lookup(other,other);
      expect(found).toMatchObject({sessionId:id,organization:"second"});
      expect(JSON.stringify(found)).not.toContain(reviewSessionDigest(secret));
      for (const change of ["principal='new'", "expires_at=expires_at+interval '1 day'",
        "grant_id='other',revoked_at=now()"])
        await expect(owner.query("update poggle.review_sessions set "+change+" where session_id=$1",[id]))
          .rejects.toThrow(/only be revoked once/);
      await expect(owner.query("delete from poggle.review_sessions where session_id=$1",[id]))
        .rejects.toThrow(/only be revoked once/);
      await owner.query("update poggle.review_sessions set revoked_at=now() where session_id=$1",[id]);
      expect(await lookup(other,other)).toBeNull();
      await expect(owner.query("update poggle.review_sessions set revoked_at=null where session_id=$1",[id]))
        .rejects.toThrow(/only be revoked once/);
    } finally {
      await owner.query("revoke poggle_review_writer from runner");
    }
  });

  const enrollKey=async (keys:{publicKey:import("node:crypto").KeyObject},installation="pilot",kid="local",tenant=workspace)=>{
    const fp=createHash("sha256").update(keys.publicKey.export({type:"spki",format:"der"})).digest("hex");
    await owner.query("insert into poggle.review_keys(workspace_id,fingerprint,installation,context) values ($1,$2,$3,$4)",
      [tenant,fp,installation,JSON.stringify({kid,iss:"poggle",aud:"fixture",environment:"test",organization:"org"})]);
    return fp;
  };

  it.each(["revocation","removal","stop","stop cycle","rollback","logout","logout rollback","expiry","freshness","independence",
    "audit binding","receipt replacement","receipt expiry","attester isolation","key missing","key context","key installation",
    "key withdrawal","key rollback","key replay","key wait expiry",
    "intent missing","intent command","intent session","intent receipt","intent revision","intent key",
    "intent reviewer","intent installation","intent organization","intent workspace","intent isolation",
    "intent withdrawn","intent rollback","intent replay","intent audit","impact revoked","impact unrelated","impact operator","impact stop",
    "impact subject","impact missing","impact gap","impact login","impact reject","impact suite",
    "impact author","impact lineage","impact isolation","impact pending","impact interrupted",
    "impact concurrent commit","impact concurrent rollback","impact limit","impact observation",
    "impact signer","impact token","impact credential","late delegation","late document","late credential"] as const)(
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
        version:1,workspace,organization:"org",installation:"pilot",validUntil:expiresAt,observedAt:expiresAt-300,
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
      const cutoff=expiresAt-297;
      if (change==="late delegation") document.grants[1].expiresAt=cutoff;
      if (change==="late document") document.validUntil=cutoff;
      if (change==="late credential")
        await owner.query("update poggle.api_tokens set expires_at=to_timestamp($1) where digest=$2",[cutoff,verifier.digest]);
      const publish = async (doc:unknown) => {
        const result = await owner.query(`INSERT INTO poggle.authority_versions
          SELECT $1,coalesce(max(revision),0)+1,$2 FROM poggle.authority_versions
          WHERE workspace_id=$1 RETURNING revision`,[workspace,JSON.stringify(doc)]);
        await owner.query(`INSERT INTO poggle.authority_heads VALUES ($1,$2)
          ON CONFLICT(workspace_id) DO UPDATE SET revision=excluded.revision`,[workspace,result.rows[0].revision]);
      };
      const stop = (on:boolean)=>owner.query(`INSERT INTO poggle.authority_stops(workspace_id,stopped)
        VALUES ($1,$2) ON CONFLICT(workspace_id) DO UPDATE SET stopped=excluded.stopped`,[workspace,on]);
      const session = {pins,secret:randomBytes(32).toString("base64url"),installation:"pilot",reviewerId:"human",clientId:"web",grantId:"review"};
      const input = {request_id:randomUUID(),action:change==="impact reject" || change==="stop" || change==="logout"?"reject":"approve",reason:"Checked"};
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
          case "removal": invalid.operations=[];break;
          case "revocation": invalid.grants[1].revoked=true;break;
          case "stop": invalid.operations[0].contributorsComplete=false;break;
          case "stop cycle": invalid.operations.push(invalid.operations[0]);break;
          case "rollback": invalid.principals[3].status="erased";break;
          default: invalid.operations[0].superseded=true;break;
        }
        await publish(invalid);
        expect((await verify()).status).toBe(503);
        expect((await (await verify(true)).json()).error).toEqual({code:-32603,message:"Verification unconfirmed"});
        expect((await observer.query("select 1 from poggle.eval_decisions where operation=$1",[args.operation])).rowCount).toBe(0);
        const current=(await observer.query("select revision from poggle.authority_heads where workspace_id=$1",[workspace])).rows[0].revision;
        expect(await publishAuthority(writer,{workspace,organization:"org",installation:"pilot"},{
          expected:current,revision:String(Number(current)+1),document,
        })).toBe("published");
        const first = (await (await verify(true)).json()).result.structuredContent;
        expect((await verifyReceipt(first,pins)).decision.verdict).toBe("pass");
        expect((await (await verify()).json()).data).toEqual(first);
        const saved = await observer.query("select submission_origin from poggle.eval_decisions where operation=$1",[args.operation]);
        expect(saved.rows[0].submission_origin.history).toMatchObject({submittedBy:["writer","parent"],contributors:[["author"]]});
        const view = await new EvaluationReview(db,workspace).overview();
        expect(view.runs.some(r=>r.id===first.run_id)).toBe(true);
        expect(JSON.stringify([view,first])).not.toContain(verifier.digest);
        const sessionRace=change==="logout" || change==="logout rollback";
        const expiring=change==="expiry" || change==="freshness";
        let activeLogin:string|undefined;
        let sessionId=await issue(session.secret,pins.organization,workspace,change==="expiry"?2:300,change==="freshness" || change==="key wait expiry"?12:0);
        const operator = change==="intent key"?keys:generateKeyPairSync("ed25519");
        const der = operator.publicKey.export({format:"der",type:"spki"});
        const enrollOperator=()=>owner.query(`insert into poggle.review_operators
          (workspace_id,spki,organization,installation,reviewer) values ($1,$2,$3,$4,$5)`,
          [change==="intent workspace"?legacy:workspace,der,change==="intent organization"?"other":"org",
            change==="intent installation"?"other":"pilot",change==="intent reviewer"?"author":"human"]);
        if (change==="intent workspace") await owner.query("select set_config('poggle.workspace_id',$1,false)",[legacy]);
        await enrollOperator();
        await owner.query("select set_config('poggle.workspace_id',$1,false)",[workspace]);
        const withdrawOperator=()=>owner.query("update poggle.review_operators set withdrawn_at=now() where spki=$1",[der]);
        const signIntent=(message:string)=>({
          spki:der.toString("base64url"),signature:sign(null,Buffer.from(message),operator.privateKey).toString("base64url"),
        });
        const attest = async (intent=input)=>{
          const preview = await prepareReviewIntent(attester,session,intent,localReview);
          if (typeof preview==="string") return preview;
          return attestReview(attester,session,intent,localReview,signIntent(preview.message));
        };
        const review = ()=>recordReview(db,session,input,localReview);
        if (change==="key missing") {
          expect(await attest()).toBe("unconfirmed");
          await enrollKey(keys,"pilot","local",legacy);
          expect(await attest()).toBe("unconfirmed");
          expect(await review()).toBe("unconfirmed");
          expect((await observer.query("select 1 from poggle.review_proofs where run_id=$1",[first.run_id])).rowCount).toBe(0);
          return;
        }
        const fp=await enrollKey(keys,change==="key installation"?"other":"pilot",change==="key context"?"other":"local");
        if (change.startsWith("impact ")) {
          const impact=()=>inspectApprovalImpact(db,session,localReview);
          const history=async()=>{
            expect((await (await verify()).json()).data).toEqual(first);
            expect((await (await verify(true)).json()).result.structuredContent).toEqual(first);
            const detail=await new EvaluationReview(db,workspace).run(first.run_id);
            expect(detail.run.verdict).toBe("pass");
            expect((await observer.query("select action from poggle.eval_reviews where run_id=$1",[first.run_id])).rows)
              .toEqual([{action:input.action}]);
          };
          expect(await attest()).toBe("attested");
          if (change==="impact pending") {
            expect(await impact()).toBe("hold");
            return;
          }
          expect(await review()).toBe("recorded");
          if (change==="impact reject") {
            expect(await impact()).toBe("hold");
            await history();
            return;
          }
          if (change==="impact revoked") {
            const next=structuredClone(document);
            next.grants[2].revoked=true;
            await publish(next);
            await history();
            expect(await impact()).toBe("reopen");
            await publish(document);
            expect(await impact()).toBe("reopen");
            return;
          }
          expect(await impact()).toBe("current");
          const next=structuredClone(document);
          let expected="reopen";
          switch(change) {
            case "impact concurrent commit":
            case "impact concurrent rollback": {
              await owner.query("begin");
              const pid=(await owner.query("select pg_backend_pid() pid")).rows[0].pid;
              next.grants[1].revoked=true;
              await publish(next);
              const waiting=impact();
              try {
                await vi.waitFor(async()=>{
                  const blocked=await observer.query(`select 1 from pg_stat_activity where usename='runner'
                    and query like 'SELECT poggle.local_authority%' and $1=any(pg_blocking_pids(pid))`,[pid]);
                  expect(blocked.rowCount).toBe(1);
                });
              } finally {
                await owner.query(change==="impact concurrent commit"?"commit":"rollback");
              }
              if (change==="impact concurrent rollback") expected="current";
              expect(await waiting).toBe(expected);
              break;
            }
            case "impact limit":
              for (let n=0;n<31;n++) await publish(document);
              expect(await impact()).toBe("current");
              await publish(document);
              expected="hold"; break;
            case "impact observation":
              next.observedAt-=1;
              await publish(next);
              await publish(document);
              expected="hold"; break;
            case "impact signer":
              await owner.query("update poggle.review_keys set withdrawn_at=now() where fingerprint=$1",[fp]);
              expected="hold"; break;
            case "impact token":
              await owner.query("update poggle.api_tokens set revoked_at=now() where digest=$1",[verifier.digest]);
              expect(await impact()).toBe("hold");
              expect((await verify()).ok).toBe(false);
              expect((await new EvaluationReview(db,workspace).run(first.run_id)).run.verdict).toBe("pass");
              return;
            case "impact credential":
              session.secret=randomBytes(32).toString("base64url");
              await issue(session.secret,pins.organization);
              expected="hold"; break;
            case "impact unrelated":
              next.principals.push({...next.principals[0],id:"elsewhere",status:"suspended"});
              next.operations.push({...next.operations[0],operation:randomUUID(),superseded:true});
              next.grants.reverse();
              await publish(next);
              expected="current";
              break;
            case "impact operator": await withdrawOperator(); expected="hold"; break;
            case "impact stop":
              await stop(true);
              expect(await impact()).toBe("hold");
              await stop(false);
              break;
            case "impact subject": next.operations[0].subjectRevision="f".repeat(64); await publish(next); break;
            case "impact missing": next.operations=[]; await publish(next); expected="hold"; break;
            case "impact gap":
              await owner.query("insert into poggle.authority_versions values ($1,$2,$3)",[workspace,Number(current)+3,document]);
              await owner.query("update poggle.authority_heads set revision=$2 where workspace_id=$1",[workspace,Number(current)+3]);
              expected="hold"; break;
            case "impact login":
              await owner.query("update poggle.review_sessions set revoked_at=now() where session_id=$1",[sessionId]);
              expected="hold"; break;
            case "impact suite":
              await new Evaluations(db,publisher.digest,"org").publish(actor,{
                slug:suite.slug,name:"Changed",expected_revision:1,cases:[{key:"build",expected:"ok"}],
              });
              break;
            case "impact author":
              next.principals[3].status="erased";
              await publish(next);
              await publish(document);
              break;
            case "impact lineage":
              next.principals.push({...next.principals[2],id:"manager"});
              next.grants.push({...next.grants[2],id:"proxy",holder:"manager"});
              Object.assign(next.grants[2],{parent:"proxy"});
              await publish(next);
              break;
            case "impact isolation":
              for (const pins of [{workspace:legacy},{operation:randomUUID()},{organization:"other"}])
                expect(await inspectApprovalImpact(db,{...session,pins:{...session.pins,...pins}},localReview)).toBe("hold");
              expected="current"; break;
            case "impact interrupted":
              await owner.query("revoke poggle_review_writer from runner");
              try { expect(await impact()).toBe("hold"); }
              finally { await owner.query("grant poggle_review_writer to runner"); }
              expected="current"; break;
            default: throw Error("Missing impact case");
          }
          expect(await impact()).toBe(expected);
          await history();
          return;
        }
        if (change==="key context" || change==="key installation") {
          expect(await attest()).toBe("unconfirmed");
          expect(await review()).toBe("unconfirmed");
          return;
        }
        if (change==="intent missing") {
          expect(await attestReview(attester,session,input,localReview)).toBe("unconfirmed");
          expect(await review()).toBe("unconfirmed");
          return;
        }
        if (change.startsWith("intent ") && !["intent rollback","intent withdrawn","intent audit"].includes(change)) {
          const preview=await prepareReviewIntent(attester,session,input,localReview);
          if (typeof preview==="string") throw Error(preview);
          const {message}=preview;
          expect(JSON.parse(message)).toMatchObject({type:"poggle.review.intent.v1",workspace,reviewer:"human",
            request:input.request_id,action:input.action,reason:input.reason,run:first.run_id,session:sessionId,
            receiptSha256:createHash("sha256").update(first.receipt).digest("hex")});
          expect(message).not.toContain(session.secret);
          expect(message).not.toContain(verifier.digest);
          const signed=signIntent(message);
          const submit=(intent=input,proof:unknown=signed)=>attestReview(attester,session,intent,localReview,proof);
          if (change==="intent replay") {
            expect(await submit()).toBe("attested");
            expect(await review()).toBe("recorded");
            expect(await review()).toBe("replayed");
            await withdrawOperator();
            expect(await submit()).toBe("unconfirmed");
            expect(await review()).toBe("unconfirmed");
            await expect(enrollOperator()).rejects.toThrow(/duplicate key/);
            await expect(owner.query("update poggle.review_operators set withdrawn_at=null where spki=$1",[der])).rejects.toThrow(/immutable/);
            expect((await observer.query("select 1 from poggle.eval_reviews where run_id=$1",[first.run_id])).rowCount).toBe(1);
            return;
          }
          if (change==="intent command") {
            for (const patch of [{reason:"Changed"},{action:"reject"},{request_id:randomUUID()}])
              expect(await submit({...input,...patch})).toBe("unconfirmed");
            for (const proof of [null,{}, {...signed,extra:true},signIntent(message+" "),
              {...signed,signature:signed.signature+"="},{...signed,spki:signed.spki+"="}])
              expect(await submit(input,proof)).toBe("unconfirmed");
            expect(await submit({...input,reason:"bad\u0000"})).toBe("invalid_request");
            expect(await submit({...input,reason:"bad\ud800"})).toBe("invalid_request");
          } else if (change==="intent isolation") {
            await owner.query("grant insert(spki) on poggle.review_operators to witness");
            try { expect(await submit()).toBe("unconfirmed"); }
            finally { await owner.query("revoke insert(spki) on poggle.review_operators from witness"); }
          } else {
            if (change==="intent session") {
              session.secret=randomBytes(32).toString("base64url");
              await issue(session.secret,pins.organization);
            }
            if (change==="intent revision") await publish(document);
            if (change==="intent receipt") {
              const iat=Math.floor(Date.now()/1000)-5;
              const header=decodeProtectedHeader(first.receipt);
              const replacement=await new SignJWT({...decodeJwt(first.receipt),iat,exp:iat+300})
                .setProtectedHeader({
                  alg:"EdDSA",
                  ...(typeof header.kid==="string"?{kid:header.kid}:{}),
                  ...(typeof header.typ==="string"?{typ:header.typ}:{}),
                  ...(typeof header.cty==="string"?{cty:header.cty}:{}),
                }).sign(keys.privateKey);
              await verifyReceipt({...first,receipt:replacement},pins);
              await observer.query("update poggle.eval_decisions set result=jsonb_set(result,'{receipt}',to_jsonb($2::text)) where run_id=$1",
                [first.run_id,replacement]);
            }
            expect(await submit()).toBe("unconfirmed");
          }
          expect(await review()).toBe("unconfirmed");
          expect((await observer.query("select 1 from poggle.review_proofs where run_id=$1",[first.run_id])).rowCount).toBe(0);
          if (["intent session","intent receipt","intent revision","intent command","intent isolation"].includes(change)) {
            expect(await attest()).toBe("attested");
            expect(await review()).toBe("recorded");
          }
          return;
        }
        const withdraw=()=>owner.query("update poggle.review_keys set withdrawn_at=clock_timestamp() where workspace_id=$1 and fingerprint=$2",[workspace,fp]);
        if (change==="key replay") {
          expect(await attest()).toBe("attested");
          expect(await review()).toBe("recorded");
          expect(await review()).toBe("replayed");
          expect((await withdraw()).rowCount).toBe(1);
          expect(await review()).toBe("unconfirmed");
          expect(await attest()).toBe("unconfirmed");
          expect((await observer.query("select 1 from poggle.eval_reviews where run_id=$1",[first.run_id])).rowCount).toBe(1);
          return;
        }
        if (change.startsWith("intent ") || change.startsWith("late ") || change==="key withdrawal" || change==="key rollback" ||
            change==="key wait expiry" || change==="audit binding" || change==="receipt replacement" ||
            change==="receipt expiry" || change==="attester isolation") {
          // Only the fixture owner can replace stored bytes to model a bad restore.
          const replace=async (receipt:string)=>observer.query(
            "update poggle.eval_decisions set result=jsonb_set(result,'{receipt}',to_jsonb($2::text)) where run_id=$1",
            [first.run_id,receipt]);
          const signedAt=(iat:number)=>{
            const header=decodeProtectedHeader(first.receipt);
            return new SignJWT({...decodeJwt(first.receipt),iat,exp:iat+300})
              .setProtectedHeader({
                alg:"EdDSA",
                ...(typeof header.kid==="string"?{kid:header.kid}:{}),
                ...(typeof header.typ==="string"?{typ:header.typ}:{}),
                ...(typeof header.cty==="string"?{cty:header.cty}:{}),
              }).sign(keys.privateKey);
          };
          const time=Math.floor(Date.now()/1000);
          if (change==="receipt expiry") await replace(await signedAt(time-297));
          if (change==="attester isolation") {
            const foreignKey=generateKeyPairSync("ed25519").publicKey.export({type:"spki",format:"pem"}).toString();
            expect(await attestReview(attester,{...session,pins:{...pins,publicKey:foreignKey}},input,localReview))
              .toBe("invalid_receipt");
            expect(await attestReview(db,session,input,localReview)).toBe("unconfirmed");
            expect(await recordReview(attester,session,input,localReview)).toBe("unconfirmed");
            await owner.query("grant update(withdrawn_at) on poggle.review_keys to witness");
            try {
              expect(await attest()).toBe("unconfirmed");
            } finally { await owner.query("revoke update(withdrawn_at) on poggle.review_keys from witness"); }
            await owner.query("revoke poggle_review_attester from witness");
            try {
              expect(await attest()).toBe("unconfirmed");
              expect(await review()).toBe("unconfirmed");
            } finally { await owner.query("grant poggle_review_attester to witness"); }
            await owner.query("grant poggle_runtime to witness");
            try {
              expect(await attest()).toBe("unconfirmed");
            } finally { await owner.query("revoke poggle_runtime from witness"); }
          }
          expect(await attest()).toBe("attested");
          expect(await attest()).toBe("attested");
          const proofs=await observer.query("select * from poggle.review_proofs where run_id=$1",[first.run_id]);
          expect(proofs.rows).toHaveLength(1);
          const proof=proofs.rows[0];
          const direct=(patch:Partial<Record<"reason"|"request"|"action"|"audit",string>>={},delay=false,
            afterStage?:()=>Promise<void>)=>db.transaction(async tx=>{
            await tx.query("select set_config('poggle.workspace_id',$1,true)",[workspace]);
            const result=await tx.query("SELECT poggle.stage_review($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
              [workspace,first.run_id,patch.request??input.request_id,patch.action??input.action,
                patch.reason??input.reason,"human","web","review","pilot",proof.authority_revision,
                patch.audit??proof.authority_digest,sessionId,reviewSessionDigest(session.secret)]);
            expect(result.rows).toHaveLength(1);
            await afterStage?.();
            if (delay) await tx.query("select pg_sleep(greatest(0,$1::bigint-extract(epoch from clock_timestamp())+0.05))",
              [proof.expires_at]);
          });
          if (change.startsWith("late ")) {
            await expect(direct({},false,async()=>{
              await observer.query("select pg_sleep(greatest(0,$1::bigint-extract(epoch from clock_timestamp())+0.05))",[cutoff]);
            })).rejects.toThrow(change==="late delegation"?/Unconfirmed delegation/:/Unconfirmed review authority/);
            expect((await observer.query("select 1 from poggle.eval_reviews where run_id=$1",[first.run_id])).rowCount).toBe(0);
            return;
          }
          if (change==="intent audit") {
            expect(proof.operator_spki).toEqual(der);
            expect(verifySignature(null,proof.intent_message,operator.publicKey,proof.intent_signature)).toBe(true);
            expect(JSON.parse(proof.intent_message.toString())).toMatchObject({
              digest:proof.authority_digest,action:input.action,reason:input.reason,request:input.request_id,
            });
            // Copy a real signature and message to a different request. Even a
            // malformed direct proof insertion must fail before deduplication.
            await expect(owner.query(`insert into poggle.review_proofs
              select (jsonb_populate_record(null::poggle.review_proofs,
                to_jsonb(p)||jsonb_build_object('request_id',gen_random_uuid()))).*
              from poggle.review_proofs p where run_id=$1 on conflict do nothing`,[first.run_id]))
              .rejects.toThrow(/Unconfirmed operator command/);
            expect(await review()).toBe("recorded");
            return;
          }
          if (change==="intent withdrawn" || change==="intent rollback" || change==="key withdrawal" || change==="key rollback" || change==="key wait expiry") {
            expect(proof.key_fingerprint).toBe(fp);
            await owner.query("begin");
            const pid=(await owner.query("select pg_backend_pid() pid")).rows[0].pid;
            const pending=direct({},false,async()=>{
              expect((await (change.startsWith("intent ")?withdrawOperator():withdraw())).rowCount).toBe(1);
            }).then(()=>"recorded",e=>String(e));
            try {
              // Wait for a confirmed lock conflict, not an arbitrary sleep.
              await vi.waitFor(async()=>{
                const blocked=await observer.query("select 1 from pg_stat_activity where usename='runner' and query='COMMIT' and $1=any(pg_blocking_pids(pid))",[pid]);
                expect(blocked.rowCount).toBe(1);
              },{interval:10,timeout:2500});
              if (change==="key wait expiry")
                await observer.query(`select pg_sleep(greatest(0,extract(epoch from
                  poggle.fresh_until($1,$2)-clock_timestamp())+0.05))`,[workspace,sessionId]);
              await owner.query(change==="key withdrawal" || change==="intent withdrawn"?"commit":"rollback");
            } finally { await owner.query("rollback"); }
            const outcome=await pending;
            if (change==="key wait expiry") {
              expect(outcome).toContain("Unconfirmed review session");
              expect((await observer.query("select 1 from poggle.eval_reviews where run_id=$1",[first.run_id])).rowCount).toBe(0);
            } else if (change==="intent withdrawn") {
              expect(outcome).toContain("Unconfirmed review proof");
              expect(await review()).toBe("unconfirmed");
              expect((await observer.query("select 1 from poggle.eval_reviews where run_id=$1",[first.run_id])).rowCount).toBe(0);
            } else if (change==="key rollback" || change==="intent rollback") {
              expect(outcome).toBe("recorded");
              expect(await review()).toBe("replayed");
            } else {
              expect(outcome).toContain("Unconfirmed review proof");
              await expect(direct()).rejects.toThrow(/Unconfirmed review proof/);
              await expect(owner.query("update poggle.review_keys set withdrawn_at=null where fingerprint=$1",[fp])).rejects.toThrow(/immutable/);
              await expect(owner.query("delete from poggle.review_keys where fingerprint=$1",[fp])).rejects.toThrow(/immutable/);
              await expect(enrollKey(keys,"pilot","replacement")).rejects.toThrow(/duplicate key/);
              // A different key under the original kid never revives the old proof.
              await enrollKey(generateKeyPairSync("ed25519"));
              await expect(direct()).rejects.toThrow(/Unconfirmed review proof/);
              expect(await attest()).toBe("unconfirmed");
              expect(await review()).toBe("unconfirmed");
              expect((await observer.query("select 1 from poggle.eval_reviews where run_id=$1",[first.run_id])).rowCount).toBe(0);
            }
            return;
          }
          if (change==="audit binding") {
            // Model an unbound legacy proof on restore using only the fixture owner.
            await observer.query("update poggle.review_proofs set key_context=null where run_id=$1",[first.run_id]);
            await expect(direct()).rejects.toThrow(/Unconfirmed review proof/);
            await observer.query("update poggle.review_proofs set key_fingerprint=$1,key_context=$2 where run_id=$3",
              [fp,proof.key_context,first.run_id]);
            for (const patch of [{audit:"e".repeat(64)},{action:"reject"},{reason:"Changed"},{request:randomUUID()}])
              await expect(direct(patch)).rejects.toThrow(/Unconfirmed review proof/);
          }
          if (change==="receipt replacement") {
            const alternative=await signedAt(time-30);
            expect(alternative).not.toEqual(first.receipt);
            expect((await verifyReceipt({...first,receipt:alternative},pins)).decision.run_id).toBe(first.run_id);
            await replace(alternative);
            await expect(direct()).rejects.toThrow(/Unconfirmed review proof/);
            expect(await review()).toBe("unconfirmed");
            await replace("malformed");
            expect(await attest()).toBe("invalid_receipt");
            expect(await review()).toBe("invalid_receipt");
            await replace(first.receipt);
          }
          if (change==="receipt expiry") {
            await expect(direct({},true)).rejects.toThrow(/Unconfirmed review proof/);
            expect(await attest()).toBe("invalid_receipt");
            expect(await review()).toBe("invalid_receipt");
            await replace(first.receipt);
            expect(await review()).toBe("unconfirmed");
            expect(await attest()).toBe("attested");
          }
          const count=async()=> (await observer.query("select 1 from poggle.eval_reviews where run_id=$1",[first.run_id])).rowCount;
          expect(await count()).toBe(0);
          expect(await review()).toBe("recorded");
          expect(await review()).toBe("replayed");
          expect(await count()).toBe(1);
          return;
        }
        if (change==="independence") {
          // Exercise the definer directly, without the service eligibility check.
          const direct=async (credential=reviewSessionDigest(session.secret),scope=workspace)=>{
            const rev=(await owner.query("select poggle.local_authority($1,false)->>'revision' as rev",
              [workspace])).rows[0].rev;
            return db.transaction(async tx=>{
              await tx.query("select set_config('poggle.workspace_id',$1,true)",[scope]);
              return tx.query("SELECT poggle.stage_review($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
                [workspace,first.run_id,input.request_id,"reject","Checked","human","web","review",
                  "pilot",rev,"c".repeat(64),sessionId,credential]);
            });
          };
          await expect(direct("0".repeat(64))).rejects.toThrow(/Unconfirmed review authority/);
          await expect(direct(undefined,randomUUID())).rejects.toThrow(/Unconfirmed workspace/);
          await owner.query("update poggle.review_sessions set revoked_at=now() where session_id=$1",[sessionId]);
          await expect(direct()).rejects.toThrow(/Unconfirmed review authority/);
          session.secret=randomBytes(32).toString("base64url");
          sessionId=await issue(session.secret,pins.organization);
          for (const holder of ["author","parent","writer"]) {
            const linked=structuredClone(document);
            const reviewGrant={...linked.grants[2],parent:"upstream"};
            await publish({...linked,grants:[...linked.grants.slice(0,2),reviewGrant,
              {...linked.grants[2],id:"upstream",holder}]});
            expect(await review()).toBe("conflict");
            await expect(direct()).rejects.toThrow(/Independent review required/);
          }
          const revoked=structuredClone(document);
          revoked.grants[2].revoked=true;
          await publish(revoked);
          await expect(direct()).rejects.toThrow(/Unconfirmed delegation/);
          await publish(document);
          await stop(true);
          await expect(direct()).rejects.toThrow(/Unconfirmed review authority/);
          await stop(false);
          const rows=()=>observer.query("select action from poggle.eval_reviews where run_id=$1",[first.run_id]);
          expect((await rows()).rowCount).toBe(0);
          const competing=()=>recordReview(db,session,{...input,action:"reject"},localReview);
          await expect(direct()).rejects.toThrow(/Unconfirmed review proof/);
          expect(await attest()).toBe("attested");
          expect(await attest({...input,action:"reject"})).toBe("attested");
          const outcomes=await Promise.all([review(),competing()]);
          expect(outcomes.sort()).toEqual(["conflict","recorded"]);
          const winner=(await rows()).rows;
          expect(winner).toHaveLength(1);
          expect(await (winner[0].action==="approve"?review():competing())).toBe("replayed");
          expect((await rows()).rows).toEqual(winner);
          return;
        }
        if (change==="logout") {
          const expired=randomBytes(32).toString("base64url");
          await issue(expired,pins.organization,workspace,-1);
          const wrongOrg=randomBytes(32).toString("base64url");
          await issue(wrongOrg,"another");
          for (const replacement of [{secret:expired},{secret:wrongOrg},{secret:randomBytes(32).toString("base64url")},
            {reviewerId:"author"},{grantId:"submit"},{clientId:"app"},{installation:"elsewhere"}])
            expect(await recordReview(db,{...session,...replacement},input,localReview)).toBe("unconfirmed");
          expect(await recordReview(db,session,{...input,secret:session.secret},localReview)).toBe("invalid_request");
        }
        expect(await attest()).toBe("attested");
        const blocker=sessionRace || expiring || change==="stop" || change==="stop cycle"?owner:syncer;
        await blocker.query("begin");
        const pid = (await blocker.query("select pg_backend_pid() pid")).rows[0].pid;
        if (sessionRace) {
          await owner.query("update poggle.review_sessions set revoked_at=now() where session_id=$1",[sessionId]);
        } else if (expiring) {
          await owner.query("select 1 from poggle.api_tokens where digest=$1 for update",[verifier.digest]);
        } else if (change==="revocation" || change==="removal" || change==="rollback") {
          const revoked = structuredClone(document);
          if (change==="removal") {
            revoked.principals=[];
            revoked.grants=[];
            revoked.operations=[];
          } else revoked.grants[2].revoked=true;
          // Exercise the actual publisher inside an open transaction. Hold
          // its head lock until the reviewer demonstrably waits on this PID.
          const held:Database={transaction:run=>run({
            query:async (sql,params)=>({rows:(await blocker.query(sql,params)).rows}),
          })};
          expect(await publishAuthority(held,{workspace,organization:"org",installation:"pilot"},{
            expected:String(Number(current)+1),revision:String(Number(current)+2),document:revoked,
          })).toBe("published");
        } else {
          await stop(true);
          if (change==="stop cycle") await stop(false);
        }
        const pending = review();
        try {
          await vi.waitFor(async()=>{
            const blocked=await observer.query(`select 1 from pg_stat_activity where usename='runner'
              and query like $2 and $1=any(pg_blocking_pids(pid))`,[pid,
                "SELECT poggle.stage_review%"]);
            expect(blocked.rowCount).toBe(1);
          },{interval:10,timeout:2500});
          if (expiring) await observer.query(`select pg_sleep(greatest(0,
            extract(epoch from least(expires_at,poggle.fresh_until(workspace_id,session_id))-clock_timestamp())+0.05)) from poggle.review_sessions where session_id=$1`,[sessionId]);
        } finally {
          await blocker.query(change.endsWith("rollback")?"rollback":"commit");
        }
        const count = async()=> (await observer.query("select 1 from poggle.eval_reviews where run_id=$1",[first.run_id])).rowCount;
        if (change.endsWith("rollback")) {
          expect(await pending).toBe("recorded");
        } else {
          expect(await pending).toBe("unconfirmed");
          expect(await count()).toBe(0);
          if (sessionRace || expiring) {
            expect(await review()).toBe("unconfirmed");
            expect((await (await verify()).json()).data).toEqual(first);
            expect((await (await verify(true)).json()).result.structuredContent).toEqual(first);
            const scope={workspace,organization:"org",installation:"pilot"};
            await bindIssuer(scope);
            const login=loginEvent();
            if (change==="logout") login.observedAt-=11;
            if (change==="freshness") {
              const source=sourceFixture(scope);
              session.secret=(await source.open()).secret;
              expect(await checkReviewLogin(issuer,source.confirm,source.publicKey,async c=>source.proof(c,"closed")))
                .toEqual({status:"closed",reason:"revoked"});
              expect(await review()).toBe("unconfirmed");
              expect(await count()).toBe(0);
              expect((await (await verify()).json()).data).toEqual(first);
              expect((await (await verify(true)).json()).result.structuredContent).toEqual(first);
            }
            const issued=change==="freshness"
              ? await sourceFixture(scope).open()
              : await syncReviewLogin(issuer,scope,login);
            if (issued.status!=="issued") throw Error("Login recovery failed: "+issued.status);
            session.secret=issued.secret;
            sessionId=issued.sessionId;
            if (sessionRace) activeLogin=login.loginId;
          }
          if (change==="removal") {
            expect(await review()).toBe("unconfirmed");
            expect((await (await verify()).json()).data).toEqual(first);
            expect((await (await verify(true)).json()).result.structuredContent).toEqual(first);
            expect(await count()).toBe(0);
            expect(await publishAuthority(writer,{workspace,organization:"org",installation:"pilot"},{
              expected:String(Number(current)+2),revision:String(Number(current)+3),document,
            })).toBe("published");
          }
          if (change==="revocation") {
            expect(await review()).toBe("ineligible");
            await publish(document);
          }
          if (change==="stop") {
            expect(await review()).toBe("emergency_stop");
            await stop(false);
          }
          expect(await attest()).toBe("attested");
          expect(await review()).toBe("recorded");
        }
        expect(await review()).toBe("replayed");
        expect(await count()).toBe(1);
        const audit = await observer.query(`select h.stopped,v.document,r.session_id from poggle.eval_reviews r
          join poggle.authority_versions v on v.workspace_id=r.workspace_id
            and v.revision=split_part(r.authority_revision,'/',1)::bigint
          join poggle.authority_stop_history h on h.workspace_id=r.workspace_id
            and h.generation=split_part(r.authority_revision,'/',2)::bigint
          where r.run_id=$1`,[first.run_id]);
        expect(audit.rows).toEqual([{stopped:false,document,session_id:sessionId}]);
        if (sessionRace) {
          const replacement=randomBytes(32).toString("base64url");
          await issue(replacement,pins.organization);
          expect(await recordReview(db,{...session,secret:replacement},input,localReview)).toBe("conflict");
          if (activeLogin) {
            const scope={workspace,organization:"org",installation:"pilot"};
            const logout={action:"logout",loginId:activeLogin};
            // Simulate an unattended outage. The independent stop remains
            // available and must survive recovery of the callback service.
            await owner.query("revoke poggle_session_issuer from authn");
            try {
              expect(await syncReviewLogin(issuer,scope,logout)).toEqual({status:"unconfirmed"});
              await observer.query(`select pg_sleep(greatest(0,observed_at+15-extract(epoch from clock_timestamp())+0.02))
                from poggle.session_observations where session_id=$1`,[sessionId]);
              expect(await review()).toBe("unconfirmed");
              expect((await observer.query("select stopped from poggle.authority_stops where workspace_id=$1",[workspace]))
                .rows[0].stopped).toBe(false);
              await stop(true);
              const active=await observer.query("select revoked_at from poggle.review_sessions where session_id=$1",[sessionId]);
              expect(active.rows).toEqual([{revoked_at:null}]);
            } finally {
              await owner.query("grant poggle_session_issuer to authn");
            }
            expect(await syncReviewLogin(issuer,scope,logout)).toEqual({status:"closed"});
            const retry=await syncReviewLogin(issuer,scope,loginEvent());
            expect(retry.status).toBe("denied");
            await stop(false);
          } else {
            await owner.query("update poggle.review_sessions set revoked_at=now() where session_id=$1",[sessionId]);
          }
          expect(await review()).toBe("unconfirmed");
          expect(await count()).toBe(1);
        }
      } finally {
        vi.unstubAllEnvs();
        server.closeAllConnections();
        server.close();
        await syncer.query("rollback");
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

  const evaluator={workspaceId:workspace,userId:"writer",clientId:"fixture"};
  async function evaluationFixture() {
    const publisher=await key("evals:publish"), verifier=await key("evals:verify");
    const spec={slug:"guard-"+randomUUID(),name:"Guard",expected_revision:0,
      pass_threshold:0.5,baseline_pass_rate:0.9,
      cases:[{key:"required",must:true,expected:"ok"},{key:"optional",expected:"ok"}]};
    const publish=new Evaluations(db,publisher.digest,"org");
    const pin=await publish.publish(evaluator,spec);
    const args={operation:randomUUID(),suite:spec.slug,suite_digest:pin.suite_digest,
      subject_revision:"a".repeat(64),urn:"urn:admetos:operate:task:example",output:"ok"};
    return {spec,pin,args,publisher,verifier,publish,verify:new Evaluations(db,verifier.digest,"org")};
  }

  it("rechecks ordered evidence, scope and summary at the database boundary",async()=>{
    const {args,verifier,publisher,publish,spec,verify}=await evaluationFixture();
    // Capture the actual parameter vector, aborting the original transaction.
    let vector:unknown[]=[];
    const capture:Database={transaction:run=>db.transaction(sql=>run({
      async query<T>(statement:string,params?:unknown[]){
        if(statement.includes("poggle.stage_decision(")) {
          vector=params!;
          throw Error("captured");
        }
        return sql.query<T>(statement,params);
      },
    }))};
    await expect(new Evaluations(capture,verifier.digest,"org").verify(evaluator,args)).rejects.toThrow("captured");
    const stage=(values:unknown[])=>db.transaction(async sql=>{
      await sql.query("select set_config('poggle.workspace_id',$1,true)",[workspace]);
      return (await sql.query<{ok:boolean}>("select poggle.stage_decision($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as ok",values)).rows[0].ok;
    });
    for(const [idx,value] of [[0,randomUUID()],[1,"other"],[2,publisher.digest],[3,"other"],[4,"other"]] as const) {
      const params=[...vector];params[idx]=value;
      expect(await stage(params)).toBe(false);
    }
    const body=JSON.parse(String(vector[9])),origin=JSON.parse(String(vector[10]));
    const [a,b]=body.evidence;
    for(const change of [
      {evidence:[a]},{evidence:[b,a]},{evidence:[a,a]},{evidence:[{...a,must:false},b]},
      {evidence:[{...a,grader:"model"},b]},{evidence:[{...a,result:"unknown"},b]},
      {evidence:[{...a,result:"fail"},b],passed:1,failed:1,pass_rate:0.5},
      {gate_verdict:"stop"},{verdict:"hold",gate_verdict:"hold"},{pass_rate:null},
      {regressed:true},{passed:1},{suite_digest:"b".repeat(64)},{subject_revision:"b".repeat(64)},
      {operation:randomUUID()},{suite:{...body.suite,revision:2}},{reasons:[]},
    ]) {
      const values=[...vector];values[9]=JSON.stringify({...body,...change});
      await expect(stage(values)).rejects.toThrow(/decision/i);
    }
    for(const binding of [{organization:"other"},{submitterTokenDigest:publisher.digest},{subject:"other"}]){
      const values=[...vector];values[10]=JSON.stringify({...origin,binding:{...origin.binding,...binding}});
      await expect(stage(values)).rejects.toThrow("Unconfirmed decision target");
    }
    expect((await observer.query("select 1 from poggle.eval_decisions where operation=$1",[args.operation])).rowCount).toBe(0);
    await publish.publish(evaluator,{...spec,expected_revision:1});
    await expect(stage(vector)).rejects.toThrow("Unconfirmed decision target");
    await expect(verify.lookup(evaluator,args.operation)).rejects.toThrow();
  });

  it("refuses forged revision steps, duplicate case keys and verification only publication",async()=>{
    const {spec,pin,verifier,publisher}=await evaluationFixture();
    const stage=(digest:string,rev:number,cases:unknown[])=>db.transaction(async sql=>{
      await sql.query("select set_config('poggle.workspace_id',$1,true)",[workspace]);
      return (await sql.query<{id:string|null}>(
        "select poggle.stage_revision($1,'org',$2,'writer','fixture',$3,$4,$5) as id",
        [workspace,digest,rev,"e".repeat(64),JSON.stringify({...spec,cases})])).rows[0].id;
    });
    expect(await stage(verifier.digest,2,spec.cases)).toBeNull();
    await expect(stage(publisher.digest,3,spec.cases)).rejects.toThrow("Invalid suite revision");
    await expect(stage(publisher.digest,2,[spec.cases[0],spec.cases[0]])).rejects.toThrow("Invalid suite revision");
    expect((await observer.query("select id from poggle.eval_revisions where slug=$1",[spec.slug])).rows).toEqual([{id:pin.id}]);
  });

  it("persists mandatory failure, regression, missing evidence and recovery with matching notices",async()=>{
    const {verify,args}=await evaluationFixture();
    for(const [required,optional,verdict,gate,regressed] of [
      ["bad","ok","fail","stop",false],["ok","bad","hold","hold",true],
      [undefined,undefined,"hold","hold",false],["ok","ok","pass","go",false],
    ] as const) {
      const input={...args,operation:randomUUID(),output:undefined,outputs:{required,optional}};
      const result=await verify.verify(evaluator,input);
      expect(result).toMatchObject({verdict,gate_verdict:gate,regressed});
      expect(await verify.lookup(evaluator,input.operation)).toEqual(result);
      expect(await verify.verify(evaluator,input)).toEqual(result);
      const count=await observer.query(`select 1 from poggle.outbox o join poggle.eval_decisions d
        on o.workspace_id=d.workspace_id and o.stream=d.run_id where d.operation=$1`,[input.operation]);
      expect(count.rowCount).toBe(verdict==="hold"?0:1);
    }
  });

  it("rolls back both writes when the token expires after staging, then recovers by operation",async()=>{
    const {args,verifier}=await evaluationFixture();
    let inserted=false;
    const delayed:Database={transaction:run=>db.transaction(sql=>run({
      async query<T>(statement:string,params?:unknown[]){
        const result=await sql.query<T>(statement,params);
        if(statement.includes("insert into poggle.outbox")){
          inserted=true;
          await sql.query("select pg_sleep(1.1)");
        }
        return result;
      },
    }))};
    await owner.query("update poggle.api_tokens set expires_at=clock_timestamp()+interval '1 second' where digest=$1",[verifier.digest]);
    const before=(await observer.query("select count(*) from poggle.outbox")).rows;
    await expect(new Evaluations(delayed,verifier.digest,"org").verify(evaluator,args)).rejects.toThrow();
    expect(inserted).toBe(true);
    expect((await observer.query("select 1 from poggle.eval_decisions where operation=$1",[args.operation])).rowCount).toBe(0);
    expect((await observer.query("select count(*) from poggle.outbox")).rows).toEqual(before);
    const next=new Evaluations(db,(await key("evals:verify")).digest,"org");
    const result=await next.verify(evaluator,args);
    expect(result).toMatchObject({verdict:"pass"});
    expect(await next.lookup(evaluator,args.operation)).toEqual(result);
  });

  it("rehearses the migration runner on a fresh database, exact rerun and altered ledger",async()=>{
    await owner.query("create database ledger_fixture owner migrator");
    const connection={...local,database:"ledger_fixture",user:"postgres"};
    const check=new Client(connection);
    await check.connect();
    try {
      const preload=join(root,"ledger-pool.cjs");
      // Allow only this disposable database and use the actual migration owner.
      writeFileSync(preload,`
        const pg=require("node:module").createRequire(process.cwd()+"/package.json")("pg");
        pg.Pool=class extends pg.Pool {
          constructor(){super(JSON.parse(process.env.LOCAL_LEDGER))}
          async connect(){
            const client=await super.connect();
            await client.query("set role migrator");
            return client;
          }
        };
      `);
      const apply=()=>spawnSync(process.execPath,[
        "--require",preload,"--import","tsx","scripts/prisma-migrate.ts","--apply",
      ],{encoding:"utf8",timeout:10000,env:{
        NODE_ENV:"test",PATH:process.env.PATH,LOCAL_LEDGER:JSON.stringify(connection),
        POGGLE_PRISMA_DIRECT_URL:"postgresql://migrator:fixture@db.prisma.io/postgres?sslmode=require",
      }});
      expect(apply()).toMatchObject({status:0,stderr:""});
      const ledger=async()=>(await check.query("select * from poggle.schema_migrations order by version")).rows;
      const rows=await ledger();
      expect(rows).toHaveLength(16);
      expect(rows.at(-1).version).toBe("0016_review_impact");
      expect(apply()).toMatchObject({status:0,stderr:""});
      expect(await ledger()).toEqual(rows);
      await check.query("update poggle.schema_migrations set sha256=repeat('0',64) where version='0016_review_impact'");
      const changed=await ledger();
      expect(apply()).toMatchObject({status:1,stderr:"Prisma migration refused or unconfirmed\n"});
      expect(await ledger()).toEqual(changed);
    } finally {
      await check.end();
      await owner.query("drop database ledger_fixture");
    }
  },35000);

  it("holds HTTP and MCP without the writer group, then replays one operation after repair",async()=>{
    const {args,verifier}=await evaluationFixture();
    const server=verificationServer(db);
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    try {
      const address=server.address();
      if(!address||typeof address==="string") throw Error("Missing port");
      const post=(rpc:boolean)=>fetch("http://127.0.0.1:"+address.port+"/api/"+(rpc?"mcp":"v1/verify"),{
        method:"POST",headers:{authorization:verifier.authorization,"x-poggle-workspace":workspace},
        body:JSON.stringify(rpc?{id:1,jsonrpc:"2.0",method:"tools/call",params:{name:"verify",arguments:args}}:args),
      });
      await owner.query("revoke poggle_evaluation_writer from runner");
      try {
        const res=await post(false);
        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({error_code:"verification_unconfirmed"});
        expect((await (await post(true)).json()).error.code).toBe(-32603);
        expect((await observer.query("select 1 from poggle.eval_decisions where operation=$1",[args.operation])).rowCount).toBe(0);
      } finally {
        await owner.query("grant poggle_evaluation_writer to runner");
      }
      const decision=(await (await post(true)).json()).result.structuredContent;
      expect(decision).toMatchObject({verdict:"pass",operation:args.operation});
      expect((await (await post(false)).json()).data).toEqual(decision);
      expect((await observer.query("select 1 from poggle.outbox where stream=$1",[decision.run_id])).rowCount).toBe(1);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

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
      const session = {pins,secret:randomBytes(32).toString("base64url"),installation:"pilot",reviewerId:"human",clientId:"web",grantId:"review"};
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
      const version = await owner.query(`insert into poggle.authority_versions
        select $1,coalesce(max(revision),0)+1,$2 from poggle.authority_versions
        where workspace_id=$1 returning revision`,[workspace,JSON.stringify({
          ...scope,version:1,validUntil:expiresAt,principals:facts.principals,grants:facts.grants,
          operations:[{...facts,suiteDigest:args.suite_digest}],
        })]);
      await owner.query(`insert into poggle.authority_heads values($1,$2)
        on conflict(workspace_id) do update set revision=excluded.revision`,[workspace,version.rows[0].revision]);
      const stop=await owner.query(`insert into poggle.authority_stops(workspace_id,stopped) values($1,false)
        on conflict(workspace_id) do update set stopped=false returning generation`,[workspace]);
      const revision=version.rows[0].revision+"/"+stop.rows[0].generation;
      await enrollKey(keys);
      await issue(session.secret,pins.organization);
      await owner.query("grant poggle_review_writer to runner");
      try {
        await owner.query("begin");
        const pid = (await owner.query("select pg_backend_pid() pid")).rows[0].pid;
        await owner.query("update poggle.api_tokens set revoked_at=clock_timestamp() where digest=$1",[verifier.digest]);
        const review = recordReview(db,session,{
          request_id:randomUUID(),action:"approve",reason:"Review in flight",
        },{read:async()=>({revision,facts})});
        await vi.waitFor(async()=>{
          const blocked = await observer.query(`select 1 from pg_stat_activity where usename='runner'
            and query like 'SELECT poggle.stage_review%' and $1=any(pg_blocking_pids(pid))`,[pid]);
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
            // The database now locks the token before inserting the decision.
            if (armed && statement.includes("SELECT poggle.stage_decision")) {
              armed = false;
              await owner.query("begin");
              await owner.query(change !== "expire"
                ? "update poggle.api_tokens set revoked_at=clock_timestamp() where digest=$1"
                : "select * from poggle.api_tokens where digest=$1 for update", [verifier.digest]);
            }
            return sql.query<T>(statement, params);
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
              and query like 'SELECT poggle.stage_decision%' and $1=any(pg_blocking_pids(pid))`,[pid]);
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
