import { createHash } from "node:crypto";
import {reviewSessionDigest} from "@/server/prisma-postgres/review-session";
import {dispatcherDatabase,dispatchCloudflareNotices} from "@/server/prisma-postgres/cloudflare-notices";
import {prepareReviewIntent,attestReview,inspectReview,recordReview,type ReviewFacts,type ReviewSource} from "@/server/prisma-postgres/review-authority";
import {evaluationApi} from "@/server/prisma-postgres/evaluation-api";
import {evaluationMcp} from "@/server/prisma-postgres/evaluation-mcp";
import { renderToStaticMarkup } from "react-dom/server";
import {EvaluationReview} from "@/server/prisma-postgres/evaluation-review";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {verifyReceipt} from "@/lib/evals/receipt";
import {sign,generateKeyPairSync,randomBytes,randomUUID} from "node:crypto";
import {beforeAll,afterAll,expect,it,describe,vi} from "vitest";
import {ContextStore} from "@/server/prisma-postgres/context";
import {stateCheck} from "@/lib/verifier/effects";
import {VerificationStore} from "@/server/prisma-postgres/verification";
import {prismaConnection,scoped,isPrismaVerificationEnabled,type Database,type SqlSession} from "@/server/prisma-postgres/db";
import {tokenDigest,authenticate} from "@/server/prisma-postgres/auth";
import {verificationServer} from "@/server/prisma-postgres/http";
import {RecordConflict} from "@/lib/records";

const injected=vi.hoisted(()=>({membership:vi.fn().mockResolvedValue("viewer"),db:null as Database|null}));
vi.mock("@/server/prisma-postgres/db",async importOriginal=>{
 const real=await importOriginal<typeof import("@/server/prisma-postgres/db")>();
 return {...real,prismaDatabase:()=>{if(!injected.db)throw Error("native test database missing");return injected.db}};
});
vi.mock("@/lib/supabase/server",()=>({createClient:async()=>({})}));
vi.mock("@/server/repositories/workspace_membership_repository",()=>({getWorkspaceRole:injected.membership}));
vi.mock("@/lib/supabase/admin",()=>({createAdminClient:()=>{throw Error("legacy database must not be accessed")}}));
vi.mock("@/server/auth/require_authenticated_user",()=>({
 requireAuthenticatedUser:async()=>({workspace:{id:w},user:{id:"reviewer"}}),
}));
vi.mock("@/components/relay/topbar",()=>({Topbar:()=>null,Breadcrumb:()=>null}));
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
  vi.stubEnv("POGGLE_VERIFICATION_STORE",undefined);expect(isPrismaVerificationEnabled()).toBe(true);
  vi.stubEnv("POGGLE_VERIFICATION_STORE","legacy");expect(isPrismaVerificationEnabled()).toBe(false);
  vi.stubEnv("POGGLE_VERIFICATION_STORE","invalid");expect(()=>isPrismaVerificationEnabled()).toThrow();
 }finally{vi.unstubAllEnvs()}
});
describe.skipIf(!modulePath)("native Prisma Postgres SQL kernel (disposable PostgreSQL engine)",()=>{
 let engine:any,db:Database,store:VerificationStore,token:string;
 beforeAll(async()=>{
  const {PGlite}=createRequire(import.meta.url)(modulePath!);
  engine=new PGlite();
  await engine.exec(readFileSync("prisma/migrations/0001_verification/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0002_evaluations/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0003_evaluation_authority/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0004_evaluation_reviews/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0005_submission_origin/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0006_local_authority/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0007_authority_publisher/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0008_review_sessions/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0009_session_issuer/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0010_session_freshness/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0011_review_writer/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0012_evaluation_writer/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0013_review_proof/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0014_review_keys/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0015_review_intent/migration.sql","utf8"));
  await engine.exec(readFileSync("prisma/migrations/0016_review_impact/migration.sql","utf8"));
  await engine.exec("create role poggle_review_attester; create role witness in role poggle_review_attester");
  await engine.exec(readFileSync("prisma/grant_attester.sql","utf8"));
  await engine.exec("create role poggle_runtime nologin; create role poggle_review_writer nologin; create role reviewer_login nologin in role poggle_runtime,poggle_review_writer");
  await engine.exec("create role poggle_evaluation_writer; create role evaluator_login in role poggle_runtime,poggle_evaluation_writer");
  await engine.exec(readFileSync("prisma/grant_evaluation.sql","utf8"));
  await engine.exec(readFileSync("prisma/grant_runtime.sql","utf8"));
  await engine.exec(readFileSync("prisma/grant_review.sql","utf8"));
  await engine.query("insert into poggle.workspaces(workspace_id,organization,publish_events) values ($1,'org',true),($2,'other',false)",[w,foreign]);
  const secret=randomBytes(32).toString("base64url");
  token="Bearer pgl_"+w+"."+secret;
  await engine.query("insert into poggle.api_tokens(workspace_id,digest,actor,client_id,scopes,expires_at) values($1,$2,'writer','fixture',array['records:read','records:write','assurance:write'],now()+interval '1 hour')",[w,tokenDigest(secret)]);
  db={transaction:async <T>(run:(sql:SqlSession)=>Promise<T>)=>engine.transaction(async(tx:any)=>{
   await tx.exec("set local role evaluator_login");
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
   const review=new EvaluationReview(db,w);
   expect(await review.overview()).toMatchObject({suites:[{revision:2}],runs:[]});
   expect(await review.suite("release")).toMatchObject({suite:{revision:2},runs:[]});
   const pinned=await review.suite("release","1");
   expect(pinned.runs).toHaveLength(3);
   expect(pinned.cases).toHaveLength(2);
   expect(await review.run(a.data.run_id)).toMatchObject({
     suite:{revision:1,digest:request.suite_digest},
     run:{subject_revision:request.subject_revision,operation:request.operation,verdict:"fail"},
     results:[{case_key:"smoke",result:"pass"},{case_key:"required",result:"fail",must:true}]
   });
   vi.stubEnv("POGGLE_VERIFICATION_STORE","prisma");
   try {
    const {default:Overview}=await import("@/app/app/evals/page");
    const {default:Suite}=await import("@/app/app/evals/[slug]/page");
    const {default:Run}=await import("@/app/app/evals/runs/[runId]/page");
    const overview=renderToStaticMarkup(await Overview());
    expect(overview).toContain("/app/evals/release?revision=2");
    expect(overview).toContain("Not run");
    const html=renderToStaticMarkup(await Suite({params:Promise.resolve({slug:"release"}),searchParams:Promise.resolve({revision:"1"})}));
    expect(html).toContain(request.suite_digest);
    expect(html).toContain(a.data.run_id);
    const run=renderToStaticMarkup(await Run({params:Promise.resolve({runId:a.data.run_id})}));
    expect(run).toContain("Historical decision");
    expect(run).toContain(request.operation);
    expect(run).toContain("First failed case");
    expect(run).toContain(request.subject_revision);
    expect(injected.membership).toHaveBeenCalledWith({},w,"reviewer");
    injected.membership.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    await expect(Overview()).rejects.toThrow(/404/);
    await expect(Suite({params:Promise.resolve({slug:"release"}),searchParams:Promise.resolve({})})).rejects.toThrow(/404/);
    await expect(Run({params:Promise.resolve({runId:a.data.run_id})})).rejects.toThrow(/404/);
   } finally {vi.unstubAllEnvs()}
   await expect(review.suite("release","-1")).rejects.toThrow();
   await expect(new EvaluationReview(db,foreign).run(a.data.run_id)).rejects.toThrow();
   expect(await new EvaluationReview(db,foreign).overview()).toEqual({suites:[],runs:[]});
   expect(await call("verify",verifier,request)).toEqual(a);
   await scoped(db,foreign,async sql=>{
    expect((await sql.query("select * from poggle.eval_decisions")).rows).toHaveLength(0);
    expect((await sql.query("select * from poggle.eval_revisions")).rows).toHaveLength(0);
   });
  } finally {server.closeAllConnections();server.close()}
 },20000);
 it("uses the same decision through scoped native MCP and HTTP",async()=>{
  const key = async (scope:string,client:string) => {
   const secret=randomBytes(32).toString("base64url");
   await engine.query("insert into poggle.api_tokens(workspace_id,digest,actor,client_id,scopes,expires_at) values($1,$2,'writer',$3,array[$4::text],now()+interval '1 hour')",[w,tokenDigest(secret),client,scope]);
   return "Bearer pgl_"+w+"."+secret;
  };
  const publish=await key("evals:publish","publisher"), verify=await key("evals:verify","runner");
  const other=await key("evals:verify","other");
  const server=verificationServer(db,async (_sql,target)=>({
      ...target,installation:"pilot",submitterGrant:"worker",contributors:[],contributorsComplete:true,
      submittedBy:{workspace:target.workspace,organization:target.organization,installation:"pilot",
        principal:target.actor,ancestors:[],lineageComplete:true},
    }));
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  try {
   const addr=server.address();if(!addr||typeof addr==="string")throw Error("listen");
   const base="http://127.0.0.1:"+addr.port+"/api/";
   const rpc=async(authorization:string,method:string,params:unknown={},workspace=w)=>{
    const res=await fetch(base+"mcp",{method:"POST",headers:{authorization,"x-poggle-workspace":workspace},
      body:JSON.stringify({id:1,jsonrpc:"2.0",method,params})});
    return {status:res.status,...await res.json()};
   };
   const call=(auth:string,name:string,args:unknown)=>rpc(auth,"tools/call",{name,arguments:args});
   expect(await rpc(token,"tools/list")).toMatchObject({status:401});
   expect(await rpc(verify,"initialize",{},foreign)).toMatchObject({status:403});
   expect((await rpc(verify,"initialize")).result.capabilities).toEqual({tools:{}});
   expect((await rpc(publish,"tools/list")).result.tools.map((t:{name:string})=>t.name)).toEqual(["create_eval_suite"]);
   const tools=(await rpc(verify,"tools/list")).result.tools;
   expect(tools.map((t:{name:string})=>t.name)).toEqual(["list_eval_suites","verify","get_verification"]);
   expect(tools[1].inputSchema.required).toContain("suite_digest");
   const suite={slug:"mcp",name:"MCP",cases:[{key:"build",must:true,expected:"ok"}],expected_revision:0};
   expect((await call(verify,"create_eval_suite",suite)).error.code).toBe(-32601);
   const pub=(await call(publish,"create_eval_suite",suite)).result.structuredContent;
   const args={require_receipt:true,operation:randomUUID(),suite:suite.slug,suite_digest:pub.suite_digest,subject_revision:contract.revision,urn:contract.task,output:"ok"};
   expect((await call(publish,"verify",args)).error.code).toBe(-32601);
   const keys=generateKeyPairSync("ed25519");
   const publicKey=keys.publicKey.export({format:"pem",type:"spki"}).toString();
   const privateKey=keys.privateKey.export({format:"pem",type:"pkcs8"}).toString();
   const pins={publicKey,kid:"test1",iss:"poggle",aud:"pipes",environment:"test",organization:"org",
    actor:"writer",client_id:"runner",workspace:w,operation:args.operation,subject:args.urn,
    subject_revision:args.subject_revision,suite_digest:pub.suite_digest};
   for(const field of ["PRIVATE_KEY","KID","ISSUER","AUDIENCE","ENVIRONMENT"])
    vi.stubEnv("POGGLE_RECEIPT_"+field,undefined);
   expect((await call(verify,"verify",args)).error.code).toBe(-32603);
   vi.stubEnv("POGGLE_RECEIPT_KID",pins.kid);
   const unprotected={...args,require_receipt:undefined};
   expect((await call(verify,"verify",unprotected)).error.code).toBe(-32603);
   vi.stubEnv("POGGLE_RECEIPT_ISSUER",pins.iss);
   vi.stubEnv("POGGLE_RECEIPT_AUDIENCE",pins.aud);
   vi.stubEnv("POGGLE_RECEIPT_ENVIRONMENT",pins.environment);
   vi.stubEnv("POGGLE_RECEIPT_PRIVATE_KEY","malformed");
   expect((await call(verify,"verify",args)).error.code).toBe(-32603);
   expect((await engine.query("select * from poggle.eval_decisions where operation=$1",[args.operation])).rows).toHaveLength(0);
   vi.stubEnv("POGGLE_RECEIPT_PRIVATE_KEY",privateKey);
   const first=(await call(verify,"verify",args)).result.structuredContent;
   expect(first).toMatchObject({verdict:"pass",gate_verdict:"go",operation:args.operation});
   expect((await verifyReceipt(first,pins)).decision.run_id).toBe(first.run_id);
   // Retries must recover the exact receipt even when the signer is offline.
   vi.stubEnv("POGGLE_RECEIPT_PRIVATE_KEY",undefined);
   const replay=await fetch(base+"v1/verify",{method:"POST",headers:{authorization:verify,"x-poggle-workspace":w},body:JSON.stringify(args)});
   const retry=(await replay.json()).data;
   expect(retry).toEqual(first);
   expect((await verifyReceipt(retry,pins)).decision.verdict).toEqual("pass");
   const byRun=await fetch(base+"v1/verifications/"+first.run_id,{headers:{authorization:verify,"x-poggle-workspace":w}});
   expect((await byRun.json()).data).toEqual(first);
   const review=new EvaluationReview(db,w);
   const current=await review.overview();
   expect(current.runs.find(run=>run.suite_id===pub.id)).toMatchObject({id:first.run_id,verdict:"pass"});
   expect((await call(verify,"get_verification",{operation:args.operation})).result.structuredContent).toEqual(first);
   expect((await call(verify,"get_verification",{run_id:first.run_id})).result.structuredContent).toEqual(first);
   expect((await call(other,"get_verification",{run_id:first.run_id})).error.code).toBe(-32004);
   expect((await call(verify,"verify",{...args,output:"different"})).error.code).toBe(-32009);
   const scope={organization:pins.organization,workspace:w,installation:"pilot"};
   const reviewer={pins,secret:randomBytes(32).toString("base64url"),installation:scope.installation,reviewerId:"reviewer",grantId:"human",clientId:"web"};
   const expiresAt=Math.floor(Date.now()/1000)+300;
   const grant={...scope,revoked:false,notBefore:1,expiresAt};
   const facts:ReviewFacts={
    ...scope,operation:args.operation,runId:first.run_id,subject:args.urn,subjectRevision:args.subject_revision,
    validUntil:expiresAt,stage:"pending",emergencyStop:false,superseded:false,
    submittedBy:{...scope,principal:"writer",ancestors:[],lineageComplete:true},
    contributors:[],contributorsComplete:true,submitterGrant:"worker",
    submitterTokenDigest:tokenDigest(verify.split(".")[1]),
    principals:[
     {...scope,id:"writer",aliases:["writerAlias"],kind:"agent",status:"active"},
     {...scope,id:"reviewer",aliases:["reviewAlias"],kind:"human",status:"active"},
    ],
    grants:[
     {...grant,id:"worker",holder:"writerAlias",parent:null,clientId:"runner",scopes:["evals:verify"]},
     {...grant,id:"human",holder:"reviewAlias",parent:null,clientId:"web",scopes:["evals:review"]},
    ],
   };
   const asRole=(role:"reviewer_login"|"witness"):Database=>({transaction:async run=>engine.transaction(async(tx:any)=>{
     await tx.exec("set local role "+role);
     return run({query:async <T>(sql:string,params?:unknown[])=>tx.query(sql,params) as Promise<{rows:T[]}>});
   })});
   const writer=asRole("reviewer_login");
   await engine.query(`insert into poggle.review_sessions
     (workspace_id,digest,organization,installation,principal,client_id,grant_id,expires_at)
     values($1,$2,$3,'pilot','reviewer','web','human',now()+interval '5 minutes')`,
     [w,reviewSessionDigest(reviewer.secret),pins.organization]);
   await engine.query(`insert into poggle.session_observations(workspace_id,session_id,observed_at)
     select workspace_id,session_id,floor(extract(epoch from clock_timestamp()))
     from poggle.review_sessions where workspace_id=$1`,[w]);
   expect(await inspectReview(db,reviewer,"approve",async()=>facts)).toBe("unconfirmed");
   const inspect=()=>inspectReview(writer,reviewer,"approve",async()=>facts);
   expect(await inspect()).toBe("unconfirmed");
   await engine.query("insert into poggle.review_keys(workspace_id,fingerprint,installation,context) values ($1,$2,'pilot',$3)",[
     w,createHash("sha256").update(keys.publicKey.export({format:"der",type:"spki"})).digest("hex"),
     JSON.stringify({kid:"test1",iss:"poggle",aud:"pipes",environment:"test",organization:"org"}),
   ]);
   const original=(await engine.query(
     "select submission_origin from poggle.eval_decisions where run_id=$1",[first.run_id])).rows[0];
   expect(original.submission_origin).toMatchObject({version:1,binding:{runId:first.run_id,
     submitterTokenDigest:facts.submitterTokenDigest},history:{submittedBy:["writer"],contributors:[]}});
   for (const view of [first,retry,await review.run(first.run_id)]) {
     expect(JSON.stringify(view)).not.toContain(facts.submitterTokenDigest);
     expect(JSON.stringify(view)).not.toContain("submission_origin");
   }
   const replacement=await key("evals:verify","runner");
   expect((await call(replacement,"verify",args)).result.structuredContent).toEqual(first);
   expect(await inspectReview(writer,reviewer,"approve",async()=>({
     ...facts,submitterTokenDigest:tokenDigest(replacement.split(".")[1]),
   }))).toBe("unconfirmed");
   expect(await inspectReview(writer,reviewer,"reject",async()=>({
     ...facts,contributors:[facts.submittedBy],
   }))).toBe("unconfirmed");
   await expect(scoped(db,w,sql=>sql.query(
     "update poggle.eval_decisions set submission_origin=null where run_id=$1",[first.run_id]))).rejects.toThrow();
   expect(await inspect()).toBe("eligible");
   expect(await inspectReview(writer,reviewer,"reject",async()=>({
    ...facts,submitterTokenDigest:"0".repeat(64),
   }))).toBe("unconfirmed");
   expect(await inspectReview(writer,reviewer,"approve",async()=>({
    ...facts,grants:facts.grants.map(g=>g.id==="human"?{...g,revoked:true}:g),
   }))).toBe("ineligible");
   const input={request_id:randomUUID(),action:"approve",reason:"Verified the supplied evidence"};
   await engine.query("insert into poggle.authority_versions values($1,1,$2)",[w,JSON.stringify({
     ...scope,version:1,validUntil:expiresAt,principals:facts.principals,grants:facts.grants,
     operations:[{...facts,suiteDigest:args.suite_digest}],
   })]);
   await engine.query("insert into poggle.authority_heads values($1,1)",[w]);
   await engine.query("insert into poggle.authority_stops(workspace_id,stopped) values($1,false)",[w]);
   const source:ReviewSource={read:async()=>({revision:"1/1",facts})};
   const countReviews=async()=>Number((await engine.query(
     "select count(*) n from poggle.eval_reviews where run_id=$1",[first.run_id])).rows[0].n);
   const substituted:ReviewSource={read:async()=>({revision:"1/1",facts:{
     ...facts,submitterTokenDigest:tokenDigest(replacement.split(".")[1]),
   }})};
   expect(await recordReview(writer,reviewer,input,substituted)).toBe("unconfirmed");
   expect(await recordReview(db,reviewer,input,source)).toBe("unconfirmed");
   expect(await countReviews()).toBe(0);
   const witness=asRole("witness");
   expect(await recordReview(writer,reviewer,input,source)).toBe("unconfirmed");
   expect(await attestReview(writer,reviewer,input,source)).toBe("unconfirmed");
   const operator=generateKeyPairSync("ed25519");
   const spki=operator.publicKey.export({format:"der",type:"spki"});
   await engine.query("insert into poggle.review_operators(workspace_id,spki,organization,installation,reviewer) values ($1,$2,'org','pilot','reviewer')",[w,spki]);
   const preview=await prepareReviewIntent(witness,reviewer,input,source);
   if (typeof preview==="string") throw Error(preview);
   expect(await attestReview(witness,reviewer,input,source,{
     spki:spki.toString("base64url"),signature:sign(null,Buffer.from(preview.message),operator.privateKey).toString("base64url"),
   })).toBe("attested");
   expect(await recordReview(writer,reviewer,{...input,action:"reject"},source)).toBe("unconfirmed");
   expect(await countReviews()).toBe(0);
   let staged=false;
   const revoked:ReviewSource={read:async(sql,workspace,runId,phase)=>{
     if(phase==="final") {
       staged=(await sql.query("select run_id from poggle.eval_reviews where workspace_id=$1 and run_id=$2",
         [workspace,runId])).rows.length===1;
       return {revision:"policy2",facts:{...facts,emergencyStop:true}};
     }
     return {revision:"1/1",facts};
   }};
   expect(await recordReview(writer,reviewer,input,revoked)).toBe("unconfirmed");
   expect(staged).toBe(true);
   expect(await countReviews()).toBe(0);
   expect(await recordReview(writer,reviewer,input,source)).toBe("recorded");
   expect(await recordReview(writer,reviewer,input,source)).toBe("replayed");
   expect(await recordReview(writer,reviewer,{...input,reason:"different"},source)).toBe("conflict");
   expect(await recordReview(writer,reviewer,{...input,request_id:randomUUID(),action:"reject"},source)).toBe("conflict");
   expect(await countReviews()).toBe(1);
   expect(await inspect()).toBe("stale");
   expect(await scoped(writer,foreign,async sql=>(await sql.query("select * from poggle.eval_reviews")).rows)).toEqual([]);
   await expect(scoped(writer,w,sql=>sql.query("delete from poggle.eval_reviews"))).rejects.toThrow();
   await expect(scoped(writer,w,sql=>sql.query("update poggle.eval_reviews set reason='changed'"))).rejects.toThrow();
   const republished=await call(publish,"create_eval_suite",{...suite,expected_revision:1});
   expect(republished.result.structuredContent.revision).toBe(2);
   expect(await recordReview(writer,reviewer,input,source)).toBe("stale");
   expect(await inspect()).toBe("stale");
   await engine.query("update poggle.api_tokens set revoked_at=now() where client_id='runner'");
   expect((await rpc(verify,"tools/list")).status).toBe(401);
   expect(await inspect()).toBe("unconfirmed");
  } finally {vi.unstubAllEnvs();server.closeAllConnections();server.close()}
 },20000);
 it("restricts the final grant check and rolls back publication on revocation",async()=>{
  const secret=randomBytes(32).toString("base64url"), digest=tokenDigest(secret);
  await engine.query("insert into poggle.api_tokens(workspace_id,digest,actor,client_id,scopes,expires_at) values($1,$2,'writer','editor',array['evals:publish'],now()+interval '1 hour')",[w,digest]);
  const grant=(tenant:string,scope:string)=>scoped(db,tenant,async sql=>
    (await sql.query<{ok:boolean}>("select poggle.evaluation_granted($1,$2,'writer','editor',$3,'org') as ok",[w,digest,scope])).rows[0].ok);
  expect(await grant(w,"evals:publish")).toBe(true);
  expect(await grant(foreign,"evals:publish")).toBe(false);
  expect(await grant(w,"evals:verify")).toBe(false);
  await expect(scoped(db,w,sql=>sql.query("update poggle.api_tokens set revoked_at=null where digest=$1",[digest]))).rejects.toThrow();
  let transactions=0;
  const race:Database={transaction:async run=>{
    if(++transactions===2)
      await engine.query("update poggle.api_tokens set revoked_at=clock_timestamp() where digest=$1",[digest]);
    return db.transaction(run);
  }};
  const response=await evaluationApi(race,new Request("http://local.invalid/",{
    method:"POST",headers:{authorization:"Bearer pgl_"+w+"."+secret,"x-poggle-workspace":w},
    body:JSON.stringify({slug:"unauthorized",name:"Test",expected_revision:0,cases:[{key:"a",expected:"ok"}]})
  }),true);
  expect(response.status).toBe(401);
  expect((await engine.query("select id from poggle.eval_revisions where slug='unauthorized'")).rows).toHaveLength(0);
 });
 it.each(["HTTP","MCP"])("refuses %s if authority is withdrawn between grading and commit",async transport=>{
  const key=async(scope:string)=>{
   const secret=randomBytes(32).toString("base64url");
   await engine.query("insert into poggle.api_tokens(workspace_id,digest,actor,client_id,scopes,expires_at) values($1,$2,'writer','race',array[$3::text],now()+interval '1 hour')",[w,tokenDigest(secret),scope]);
   return {header:"Bearer pgl_"+w+"."+secret,digest:tokenDigest(secret)};
  };
  const publisher=await key("evals:publish");
  const post=(auth:string,body:unknown)=>new Request("http://local.invalid/",{
   method:"POST",headers:{authorization:auth,"x-poggle-workspace":w},body:JSON.stringify(body)
  });
  const slug="race"+transport.toLowerCase();
  const pub=await evaluationApi(db,post(publisher.header,{
   slug,name:"Race",expected_revision:0,cases:[{key:"build",must:true,expected:"ok"}]
  }),true);
  const suite_digest=(await pub.json()).data.suite_digest;
  for (const change of ["revoked_at=clock_timestamp()","expires_at=clock_timestamp()",
   "scopes=array['records:read']","actor='other'","client_id='new'","organization"]) {
   const credential=await key("evals:verify");
   const args={operation:randomUUID(),suite:slug,suite_digest,subject_revision:contract.revision,urn:contract.task,output:"ok"};
   const before=(await engine.query("select id from poggle.outbox")).rows.length;
   let read=false,changed=false;
   const race:Database={transaction:async run=>{
    if(read&&!changed) {
     if(change==="organization") await engine.query("update poggle.workspaces set organization='changed' where workspace_id=$1",[w]);
     else await engine.query("update poggle.api_tokens set "+change+" where workspace_id=$1 and digest=$2",[w,credential.digest]);
     changed=true;
    }
    return db.transaction(tx=>run({query:async <T>(statement:string,values?:unknown[])=>{
     const r=await tx.query<T>(statement,values);
     if(statement.includes("FROM poggle.eval_revisions"))read=true;
     return r;
    }}));
   }};
   const response=transport==="HTTP"
    ? await evaluationApi(race,post(credential.header,args),false)
    : await evaluationMcp(race,post(credential.header,{id:1,jsonrpc:"2.0",method:"tools/call",params:{name:"verify",arguments:args}}));
   if(change==="organization") await engine.query("update poggle.workspaces set organization='org' where workspace_id=$1",[w]);
   expect(changed).toBe(true);
   expect(response.status).toBe(401);
   expect((await engine.query("select * from poggle.eval_decisions where operation=$1",[args.operation])).rows).toHaveLength(0);
   expect((await engine.query("select id from poggle.outbox")).rows).toHaveLength(before);
  }
 });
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

 it("filters stale bindings before limiting, rejects expired leases and retries the same queue event",async()=>{
  await engine.exec("create role poggle_dispatcher nologin; create role queue_login nologin in role poggle_dispatcher");
  await engine.exec(readFileSync("prisma/grant_dispatcher.sql","utf8"));
  const dispatcher=dispatcherDatabase({transaction:async <T>(run:(sql:SqlSession)=>Promise<T>)=>engine.transaction(async(tx:any)=>{
   await tx.exec("set local role queue_login");
   return run({query:async <R>(sql:string,params?:unknown[])=>tx.query(sql,params) as Promise<{rows:R[]}>});
  })});
  const queueStore=new VerificationStore(dispatcher);
  await engine.exec("grant select(observed_at) on poggle.session_observations to poggle_dispatcher");
  await expect(queueStore.claimNotices(w)).rejects.toThrow("Unsafe queue role");
  await engine.exec("revoke select(observed_at) on poggle.session_observations from poggle_dispatcher");
  await engine.exec("grant execute on function poggle.sync_review_login(uuid,text,text,uuid,jsonb) to poggle_dispatcher");
  await expect(queueStore.claimNotices(w)).rejects.toThrow("Unsafe queue role");
  await engine.exec("revoke execute on function poggle.sync_review_login(uuid,text,text,uuid,jsonb) from poggle_dispatcher");
  for(const sql of ["select digest from poggle.api_tokens","select * from poggle.eval_decisions",
    "select * from poggle.session_observations","select * from poggle.review_logins","select * from poggle.session_issuers",
    "select poggle.sync_review_login(null,null,null,null,null)",
    "select * from poggle.review_sessions","select poggle.review_session(null,null,false)",
    "select * from poggle.eval_reviews","update poggle.outbox set organization='other' where false",
    "update poggle.workspaces set publish_events=true where false"])
   await expect(dispatcher.transaction(tx=>tx.query(sql))).rejects.toThrow(/permission denied/);
  const id=randomUUID(),config={workspace:id,organization:"pilot",accountId:"a".repeat(32),queueId:"c".repeat(32),token:"fake"};
  await engine.query("insert into poggle.workspaces(workspace_id,organization,publish_events) values($1,'pilot',true)",[id]);
  await engine.query(`insert into poggle.outbox(workspace_id,organization,origin,stream,seq,created_at)
    values($1,'previous','custom',$2,1,now()-interval '1 hour'),($1,'pilot','verification',$3,1,now())`,[id,randomUUID(),randomUUID()]);
  for(const entry of ["poggle.stage_revision(uuid,text,text,text,text,integer,text,jsonb)",
    "poggle.stage_decision(uuid,text,text,text,text,uuid,uuid,uuid,text,jsonb,jsonb)"]) {
    await engine.exec("grant execute on function "+entry+" to poggle_dispatcher");
    await expect(queueStore.claimNotices(id)).rejects.toThrow("Unsafe queue role");
    await engine.exec("revoke execute on function "+entry+" from poggle_dispatcher");
  }
  const stage="execute on function poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text)";
  await engine.exec("grant "+stage+" to poggle_dispatcher");
  await expect(queueStore.claimNotices(id)).rejects.toThrow("Unsafe queue role");
  await engine.exec("revoke "+stage+" from poggle_dispatcher");
  await engine.exec("grant execute on function poggle.review_session(uuid,text,boolean) to poggle_dispatcher");
  await expect(queueStore.claimNotices(id)).rejects.toThrow("Unsafe queue role");
  await engine.exec("revoke execute on function poggle.review_session(uuid,text,boolean) from poggle_dispatcher");
  await engine.exec("grant select on poggle.api_tokens to poggle_dispatcher");
  await expect(queueStore.claimNotices(id)).rejects.toThrow("Unsafe queue role");
  await engine.exec("revoke select on poggle.api_tokens from poggle_dispatcher");
  await engine.exec("grant execute on function poggle.local_authority(uuid,boolean) to poggle_dispatcher");
  await expect(queueStore.claimNotices(id)).rejects.toThrow("Unsafe queue role");
  await engine.exec("revoke execute on function poggle.local_authority(uuid,boolean) from poggle_dispatcher");
  await engine.exec("grant execute on function poggle.publish_authority(uuid,bigint,bigint,jsonb) to poggle_dispatcher");
  await expect(queueStore.claimNotices(id)).rejects.toThrow("Unsafe queue role");
  await engine.exec("revoke execute on function poggle.publish_authority(uuid,bigint,bigint,jsonb) from poggle_dispatcher");
  expect(await queueStore.claimNotices(id,1,60,"previous")).toEqual([]);
  const [row]=await queueStore.claimNotices(id,1,60,"pilot");
  expect(row.organization).toBe("pilot");
  const publish=(enabled:boolean)=>engine.query("update poggle.workspaces set publish_events=$2 where workspace_id=$1",[id,enabled]);
  const expire=()=>engine.query("update poggle.outbox set lease_until=clock_timestamp()-interval '1 second' where workspace_id=$1",[id]);
  await publish(false);
  expect(await queueStore.acknowledgeNotice(id,row.id,row.lease_id)).toBe(false);
  await expire();
  expect(await queueStore.claimNotices(id)).toEqual([]);
  await publish(true);
  expect(await queueStore.acknowledgeNotice(id,row.id,row.lease_id)).toBe(false);
  const sent:string[]=[];
  const dispatch=()=>dispatchCloudflareNotices(queueStore,config,async (_url,options)=>{
   sent.push(String(options.body));
   if(sent.length===1) throw Error("lost response");
   return Response.json({success:true});
  });
  expect(await dispatch()).toEqual({claimed:1,confirmed:0,pending:1});
  expect((await dispatch()).claimed).toBe(0);
  await expire();
  expect(await dispatch()).toEqual({claimed:1,confirmed:1,pending:0});
  expect(sent).toHaveLength(2);
  expect(sent[0]).toEqual(sent[1]);
  expect(JSON.parse(sent[1]).body.event_id).toBe(row.id);
  expect(await queueStore.claimNotices(id)).toEqual([]);
 });
});
