import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {randomBytes,randomUUID} from "node:crypto";
import {beforeAll,afterAll,expect,it,describe,vi} from "vitest";
import {ContextStore} from "@/server/prisma-postgres/context";
import {stateCheck} from "@/lib/verifier/effects";
import {VerificationStore} from "@/server/prisma-postgres/verification";
import {prismaConnection,scoped,usePrismaVerification,type Database,type SqlSession} from "@/server/prisma-postgres/db";
import {tokenDigest,authenticate} from "@/server/prisma-postgres/auth";
import {verificationServer} from "@/server/prisma-postgres/http";
import {RecordConflict} from "@/lib/records";

const injected=vi.hoisted(()=>({db:null as Database|null}));
vi.mock("@/server/prisma-postgres/db",async importOriginal=>{
 const real=await importOriginal<typeof import("@/server/prisma-postgres/db")>();
 return {...real,prismaDatabase:()=>{if(!injected.db)throw Error("native test database missing");return injected.db}};
});
vi.mock("@/lib/supabase/admin",()=>({createAdminClient:()=>{throw Error("legacy database must not be accessed")}}));
const modulePath=process.env.POGGLE_PGLITE_MODULE;
const w=randomUUID(),foreign=randomUUID(), actor={workspaceId:w,userId:"writer",clientId:"fixture"};
const specimen={id:randomUUID(),request:randomUUID(),expected:0,kind:"test.record.v1",subject:"fixture",title:"Original",payload:{note:"private content"}};
const contract={org:"org",company:"demo",companyProduct:"review",product:"poggle",title:"Decision",revision:"a".repeat(64),build:"b",task:"urn:admetos:operate:task:example",sources:[],steps:["Check"],done:"Checked",budgetCents:1000,maxErrorBps:100,maxLatencyMs:500,maxExposureBps:500,minSamples:100,freshnessSeconds:600};

it("only permits Prisma TCP hosts and TLS without insecure overrides",()=>{
 const valid="postgresql://synthetic:synthetic@pooled.db.prisma.io:5432/postgres?sslmode=require";
 expect(prismaConnection(valid)).toContain("pooled.db.prisma.io");
 for(const bad of [undefined,valid.replace("pooled.db.prisma.io","db.supabase.co"),valid.replace("require","disable"),valid+"&sslmode=disable",valid+"&sslrootcert=x",valid.replace("pooled.db.prisma.io","pooled.db.prisma.io.example.net")])
  expect(()=>prismaConnection(bad)).toThrow();
 expect(()=>prismaConnection(valid,true)).toThrow();
 expect(prismaConnection(valid.replace("pooled.db.prisma.io","db.prisma.io"),true)).toContain("db.prisma.io");
});

it("defaults new deployments to Prisma and allows legacy only by explicit selection",()=>{
 try{
  vi.stubEnv("POGGLE_VERIFICATION_STORE",undefined);expect(usePrismaVerification()).toBe(true);
  vi.stubEnv("POGGLE_VERIFICATION_STORE","legacy");expect(usePrismaVerification()).toBe(false);
  vi.stubEnv("POGGLE_VERIFICATION_STORE","invalid");expect(()=>usePrismaVerification()).toThrow();
 }finally{vi.unstubAllEnvs()}
});
describe.skipIf(!modulePath)("native Prisma Postgres SQL kernel (disposable PostgreSQL engine)",()=>{
 let engine:any,db:Database,store:VerificationStore,token:string;
 beforeAll(async()=>{
  const {PGlite}=createRequire(import.meta.url)(modulePath!);
  engine=new PGlite();
  await engine.exec(readFileSync("prisma/migrations/0001_verification/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0002_evaluations/migration.sql","utf8"));
  await engine.exec("create role poggle_runtime nologin");
  await engine.exec(readFileSync("prisma/grant_runtime.sql","utf8"));
  await engine.query("insert into poggle.workspaces(workspace_id,organization,publish_events) values ($1,'org',true),($2,'other',false)",[w,foreign]);
  const secret=randomBytes(32).toString("base64url");
  token="Bearer pgl_"+w+"."+secret;
  await engine.query("insert into poggle.api_tokens(workspace_id,digest,actor,client_id,scopes,expires_at) values($1,$2,'writer','fixture',array['records:read','records:write','assurance:write'],now()+interval '1 hour')",[w,tokenDigest(secret)]);
  db={transaction:async <T>(run:(sql:SqlSession)=>Promise<T>)=>engine.transaction(async(tx:any)=>{
   await tx.exec("set local role poggle_runtime");
   return run({query:async <R>(sql:string,params?:unknown[])=>tx.query(sql,params) as Promise<{rows:R[]}>});
  })};
  store=new VerificationStore(db);injected.db=db;
 },30000);
 afterAll(async()=>{await engine?.close()});
 it("persists exactly one revision and notice, with exact idempotency and strict workspace scope",async()=>{
  const saved=await store.append(actor,specimen);
  expect(await store.append(actor,specimen)).toEqual(saved);
  await expect(store.append(actor,{...specimen,title:"Changed"})).rejects.toBeInstanceOf(RecordConflict);
  await expect(store.append(actor,{...specimen,request:randomUUID()})).rejects.toBeInstanceOf(RecordConflict);
  expect(await store.history(w,{id:specimen.id})).toHaveLength(1);
  expect(await store.history(foreign,{id:specimen.id})).toEqual([]);
  expect((await engine.query("select * from poggle.outbox")).rows).toHaveLength(1);
 });
 it("database policies defend against missing tenant predicates and immutable mutation",async()=>{
  expect(await scoped(db,foreign,async sql=>(await sql.query("select * from poggle.record_entries")).rows)).toEqual([]);
  await expect(scoped(db,foreign,sql=>sql.query("insert into poggle.record_entries select * from poggle.record_entries where workspace_id=$1",[w]))).resolves.toBeDefined();
  await expect(scoped(db,w,sql=>sql.query("update poggle.record_entries set title='changed'"))).rejects.toThrow();
  await expect(scoped(db,w,sql=>sql.query("delete from poggle.record_entries"))).rejects.toThrow();
  expect((await store.history(w,{id:specimen.id}))[0].title).toBe("Original");
 });
 it("serializes competing writes and maintains independent outbox leases",async()=>{
  const next={...specimen,expected:1,request:randomUUID(),title:"Second"};
  const writes=await Promise.allSettled([store.append(actor,next),store.append(actor,{...next,request:randomUUID()})]);
  expect(writes.filter(x=>x.status==="fulfilled")).toHaveLength(1);
  const notices=await store.claimNotices(w);
  expect(notices).toHaveLength(2);
  expect(notices[0]).not.toHaveProperty("stream");
  expect(JSON.stringify(notices)).not.toContain("private content");
  expect(await store.claimNotices(w)).toEqual([]);
  expect(await store.acknowledgeNotice(foreign,notices[0].id,notices[0].lease_id)).toBe(false);
  expect(await store.acknowledgeNotice(w,notices[0].id,randomUUID())).toBe(false);
  expect(await store.acknowledgeNotice(w,notices[0].id,notices[0].lease_id)).toBe(true);
  expect(await store.acknowledgeNotice(w,notices[0].id,notices[0].lease_id)).toBe(false);
 });
 it("assurance uses native organization, verified check and drift to halt, independent of legacy data",async()=>{
  const run=randomUUID(),open={run,request:randomUUID(),expected:0,action:"open",contract};
  const saved=await store.record(actor,open);
  expect(await store.record(actor,open)).toEqual(saved);
  await expect(store.record(actor,{...open,run:randomUUID(),request:randomUUID(),contract:{...contract,org:"other"}})).rejects.toThrow();
  await expect(store.record(actor,{run,request:randomUUID(),expected:1,action:"approve",evidence:"not human"})).rejects.toThrow();
  await expect(store.record(actor,{run,request:randomUUID(),expected:1,action:"reject",evidence:"not human"})).rejects.toThrow("Human review required");
  await store.appendCheck(w,run,{subject:contract.task,effect:"record_exists",result:"verified"},[{type:"fixture"}]);
  await store.observeDrift(w,run,randomUUID(),true);
  expect(await store.holdStale(w)).toBe(1);
  expect(await store.holdStale(w)).toBe(0);
  expect((await store.inspect(w,run)).rows[0].snapshot.stage).toBe("halted");
  expect((await store.history(w,{id:run,origin:"assurance"}))).toHaveLength(2);
 });
 it("uses the migrated context and state verification repositories with assurance",async()=>{
  const context=new ContextStore(db),run=randomUUID();
  await store.record(actor,{run,request:randomUUID(),expected:0,action:"open",contract});
  const record=await context.insert({workspace_id:w,agent_ref:"agent",run_ref:run,decision:"decision",subject_urn:contract.task,decided_at:new Date().toISOString(),created_by:actor.userId,client_id:actor.clientId,items:[{kind:"tool_result",ref:"r",urn:contract.task,hash:"a".repeat(64),excerpt:"original",observed_at:null,facts:null}]});
  expect(await context.get(foreign,record)).toBeNull();
  const items=await context.items(w,record);expect(items).toHaveLength(1);
  const check=await context.insertCheck({workspace_id:w,effect:{effect:"record_exists",urn:contract.task},subject:contract.task,check:stateCheck("verified",[{source:"graph",detail:"observed"}]),agent_ref:"agent",run_ref:run,created_by:"writer",client_id:"fixture"});
  expect((await store.inspect(w,run)).check?.id).toBe(check.id);
  const summary={consistent:0,stale:0,contradicted:1,missing:0,unchecked:0,status:"drifted" as const};
  await expect(context.saveDrift(w,record,summary,[])).rejects.toThrow();
  await context.saveDrift(w,record,summary,[{id:items[0].id,result:"contradicted",detail:"changed"}]);
  expect((await context.get(w,record))?.drift_status).toBe("drifted");
  expect((await store.inspect(w,run)).drift).toBe(true);
  expect(await store.holdStale(w)).toBe(1);
  expect((await store.inspect(w,run)).rows[0].snapshot.stage).toBe("halted");
 });
 it("existing product services select native storage without touching the legacy client",async()=>{
  vi.stubEnv("POGGLE_VERIFICATION_STORE","prisma");
  try{
   const records=await import("@/server/services/records");
   const assurance=await import("@/server/services/assurance");
   const repos=await import("@/server/repositories/context_ledger_repository");
   const unavailable=new Proxy({}, {get(){throw Error("legacy client called")}}) as Parameters<typeof repos.listStateChecks>[0];
   const draft={...specimen,id:randomUUID(),request:randomUUID()};
   expect((await records.append(actor,draft)).seq).toBe(1);
   expect(await records.history(w,{id:draft.id})).toHaveLength(1);
   const run=randomUUID();
   expect((await assurance.record(actor,{run,request:randomUUID(),expected:0,action:"open",contract})).seq).toBe(1);
   expect((await assurance.inspect(w,run)).rows).toHaveLength(1);
   expect(await repos.listStateChecks(unavailable,w)).not.toHaveLength(0);
  }finally{vi.unstubAllEnvs()}
 });
 it("publishes complete pinned revisions and recovers exactly one decision over HTTP",async()=>{
  const auth = async (scope:string) => {
   const secret=randomBytes(32).toString("base64url");
   await engine.query("insert into poggle.api_tokens(workspace_id,digest,actor,client_id,scopes,expires_at) values($1,$2,'writer','fixture',array[$3::text],now()+interval '1 hour')",[w,tokenDigest(secret),scope]);
   return "Bearer pgl_"+w+"."+secret;
  };
  const publisher=await auth("evals:publish"), verifier=await auth("evals:verify");
  const server=verificationServer(db);
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  try {
   const addr=server.address(); if(!addr||typeof addr==="string") throw Error("listen");
   const call=async(path:string,authorization:string,body?:unknown)=>{
    const response=await fetch("http://127.0.0.1:"+addr.port+"/api/v1/"+path,{
     headers:{authorization,"x-poggle-workspace":w},method:body?"POST":"GET",body:JSON.stringify(body)
    });
    return {status:response.status,...await response.json()};
   };
   const cases=[{key:"smoke",expected:"OK"},{key:"required",expected:"OK",must:true}];
   const suite={slug:"release",name:"Release",expected_revision:0,cases,pass_threshold:0.5};
   expect((await call("eval_suites",verifier,suite)).status).toBe(401);
   expect((await call("eval_suites",publisher,{...suite,cases:[cases[0],{key:"required",must:true,grader:{kind:"retired"}}]})).status).toBe(400);
   expect((await engine.query("select * from poggle.eval_revisions")).rows).toHaveLength(0);
   const published=await call("eval_suites",publisher,suite);
   expect(published).toMatchObject({status:201,data:{revision:1,case_count:2}});
   expect((await call("eval_suites",publisher,suite)).status).toBe(409);
   expect((await call("eval_suites",verifier)).data.suites[0].suite_digest).toBe(published.data.suite_digest);
   const request={operation:randomUUID(),suite:suite.slug,suite_digest:published.data.suite_digest,
    urn:contract.task,subject_revision:contract.revision,outputs:{smoke:"OK",required:"NO"}};
   expect((await call("verify",publisher,request)).status).toBe(401);
   // An unavailable outbox must roll back the decision as well.
   await engine.exec("revoke insert on poggle.outbox from poggle_runtime");
   try {
    expect((await call("verify",verifier,request)).status).toBe(503);
    expect((await engine.query("select * from poggle.eval_decisions")).rows).toHaveLength(0);
   } finally { await engine.exec("grant insert on poggle.outbox to poggle_runtime") }
   const [a,b]=await Promise.all([call("verify",verifier,request),call("verify",verifier,request)]);
   expect(a).toMatchObject({status:200,data:{total:2,verdict:"fail",gate_verdict:"stop"}});
   expect(b).toEqual(a);
   expect(await call("verify?operation="+request.operation,verifier)).toEqual(a);
   expect((await call("verify",verifier,{...request,subject_revision:"b".repeat(64)})).status).toBe(409);
   expect((await engine.query("select * from poggle.eval_decisions")).rows).toHaveLength(1);
   expect((await engine.query("select * from poggle.outbox where origin='verification'")).rows).toHaveLength(1);
   const hold=await call("verify",verifier,{...request,operation:randomUUID(),outputs:{smoke:"OK"}});
   expect(hold.data).toMatchObject({verdict:"hold",gate_verdict:"hold"});
   expect((await engine.query("select * from poggle.outbox where origin='verification'")).rows).toHaveLength(1);
   const pass=await call("verify",verifier,{...request,operation:randomUUID(),outputs:{smoke:"OK",required:"OK"}});
   expect(pass.data).toMatchObject({verdict:"pass",gate_verdict:"go"});
   expect((await call("eval_suites",publisher,{...suite,expected_revision:1})).status).toBe(201);
   expect((await call("verify",verifier,{...request,operation:randomUUID()})).status).toBe(409);
   expect(await call("verify",verifier,request)).toEqual(a);
   await scoped(db,foreign,async sql=>{
    expect((await sql.query("select * from poggle.eval_decisions")).rows).toHaveLength(0);
    expect((await sql.query("select * from poggle.eval_revisions")).rows).toHaveLength(0);
   });
  } finally {server.closeAllConnections();server.close()}
 },20000);
 it("native API authenticates only scoped unexpired credentials and rejects wrong destination",async()=>{
  expect(await authenticate(db,token,"records:read")).toEqual(actor);
  expect(await authenticate(db,token.replace(w,foreign),"records:read")).toBeNull();
  const server=verificationServer(db);
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  try{
   const address=server.address();if(!address||typeof address==="string")throw Error("listen");
   const base="http://127.0.0.1:"+address.port+"/api/v1/records";
   expect((await fetch(base)).status).toBe(401);
   expect((await fetch(base,{headers:{authorization:token,"x-poggle-workspace":foreign}})).status).toBe(400);
   const good=await fetch(base+"?workspace=identity",{headers:{authorization:token,"x-poggle-workspace":w}});
   expect(await good.json()).toEqual({data:{workspace:w}});
   await engine.query("update poggle.api_tokens set revoked_at=now() where workspace_id=$1",[w]);
   expect(await authenticate(db,token,"records:read")).toBeNull();
  }finally{server.closeAllConnections();server.close()}
 });
});
