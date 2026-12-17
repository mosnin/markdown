import { inspectReview } from "@/server/prisma-postgres/review-authority";
import type { Database } from "@/server/prisma-postgres/db";
import { expect, it, vi } from "vitest";
import { reviewEligibility } from "@/lib/evals/review-eligibility";

// Exercise the policy after the signature boundary. The independent receipt
// suite covers JOSE verification, tampering, invalid pins and evidence.
vi.mock("@/lib/evals/receipt", () => ({
  verifyReceipt: async (raw:unknown) => {
    if (!raw) throw Error("untrusted");
    return raw;
  },
}));

function fixture() {
  const scope = {organization:"org",workspace:"cc5fd1c7-62b5-4e73-b2a3-27ecdc95c37b",installation:"install"};
  const identity = { ...scope, principal:"author", ancestors:["owner"], lineageComplete:true };
  const submitter = { ...identity, clientId:"agent", active:true, notBefore:50,
    expiresAt:450, scopes:["evals:verify"] };
  const reviewer = { ...submitter, principal:"reviewer", human:true, ancestors:["manager"],
    clientId:"web", scopes:["evals:review"] };
  const decision = {workspace:scope.workspace, run_id:"run", operation:"operation", subject:"artifact",
    subject_revision:"rev", suite_digest:"suite", verdict:"pass"};
  const pins = { organization:scope.organization,workspace:scope.workspace,operation:decision.operation, subject:decision.subject,
    subject_revision:decision.subject_revision, suite_digest:decision.suite_digest,
    iss:"issuer",aud:"consumer",environment:"test",actor:identity.principal,
    client_id:submitter.clientId, kid:"test", publicKey:"mock" };
  const binding = {pins, installation:scope.installation, reviewerId:reviewer.principal};
  const receipt = {decision, issuedAt:100, expiresAt:400};
  const state = { ...scope, now:120,validUntil:250,emergencyStop:false,stage:"pending" as const,
    superseded:false,runId:decision.run_id,operation:decision.operation, subject:decision.subject,
    subjectRevision:decision.subject_revision,suiteDigest:decision.suite_digest,
    submittedBy:identity, contributors:[{...identity, principal:"helper", ancestors:["team"]}],
    contributorsComplete:true, submitter,reviewer };
  return {state,binding,receipt};
}

for (const action of ["approve","reject"] as const) {
  it(action + " requires current scoped authority and independent lineage", async () => {
    const {state,binding,receipt} = fixture();
    const check = (patch:object) => reviewEligibility(receipt,binding,action,async()=>({...state,...patch}));
    expect(await check({})).toBe("eligible");
    expect(await check({emergencyStop:true})).toBe("emergency_stop");
    for (const patch of [{emergencyStop:null},{now:NaN},{validUntil:undefined},{installation:"elsewhere"},
      {contributorsComplete:false},{contributors:[null]},{contributors:undefined}])
      expect(await check(patch)).toBe("unconfirmed");
    for (const patch of [{now:99},{now:400,validUntil:500},{validUntil:120},{organization:"other"},
      {workspace:"other"},{stage:"closed"},{superseded:true},{runId:"other"},{operation:"other"},
      {subject:"other"},{subjectRevision:"other"},{suiteDigest:"other"}])
      expect(await check(patch)).toBe("stale");
    for (const role of ["reviewer","submitter"] as const) {
      for (const patch of [{active:false},{notBefore:121},{expiresAt:120},{scopes:[]},
        {principal:"other"},{clientId:""}])
        expect(await check({[role]:{...state[role],...patch}})).toBe("ineligible");
      for (const patch of [{ancestors:[""]},{ancestors:["a","a"]},{lineageComplete:false},
        {ancestors:[state[role].principal]},{organization:"other"},{installation:"other"},{workspace:"other"}])
        expect(await check({[role]:{...state[role],...patch}})).toBe("unconfirmed");
    }
    expect(await check({reviewer:{...state.reviewer,human:false}})).toBe("ineligible");
    expect(await check({submitter:{...state.submitter,clientId:"other"}})).toBe("ineligible");
    for (const principal of ["author","owner","helper","team"])
      expect(await check({reviewer:{...state.reviewer,ancestors:["root",principal]}})).toBe("conflict");
    for (const principal of ["author","helper"]) {
      const reviewer = {...state.reviewer, principal, ancestors:[]};
      expect(await reviewEligibility(receipt,{...binding,reviewerId:principal},action,
        async()=>({...state,reviewer}))).toBe("conflict");
    }
    expect(await check({submittedBy:null})).toBe("unconfirmed");
    expect(await check({submittedBy:{...state.submittedBy,principal:"other"}})).toBe("unconfirmed");
    expect(await check({submittedBy:{...state.submittedBy,lineageComplete:false}})).toBe("unconfirmed");
    expect(await check({submittedBy:{...state.submittedBy,ancestors:["manager"]},
      submitter:{...state.submitter,ancestors:[]}})).toBe("conflict");
    expect(await check({submittedBy:{...state.submittedBy,ancestors:[]},
      submitter:{...state.submitter,ancestors:["manager"]}})).toBe("conflict");
    expect(await check({submitter:{...state.submitter,ancestors:["reviewer"]}})).toBe("conflict");
    expect(await reviewEligibility(receipt,binding,action,async()=>{throw Error("offline")})).toBe("unconfirmed");
  });
}

it("cannot upgrade a hold or failure into an approval", async () => {
  const {state,binding,receipt} = fixture();
  for (const verdict of ["hold","fail"]) {
    receipt.decision.verdict = verdict;
    expect(await reviewEligibility(receipt,binding,"approve",async()=>state)).toBe("decision_blocked");
    expect(await reviewEligibility(receipt,binding,"reject",async()=>state)).toBe("eligible");
  }
});

it("rejects unverified receipts before loading membership",async()=>{
  const {binding,state} = fixture();
  let reads = 0;
  expect(await reviewEligibility(null,binding,"approve",async()=>{reads++;return state})).toBe("invalid_receipt");
  expect(reads).toBe(0);
});

// These tests isolate the provider boundary. The PostgreSQL fixture runs
// the real SQL against a signed decision and an actual revoked bearer.
function authorityFixture() {
  const {binding,receipt,state} = fixture();
  const session = {...binding,grantId:"webGrant",clientId:"web"};
  const scope = {organization:state.organization,workspace:state.workspace,installation:state.installation};
  const person = {...scope,kind:"human" as const,status:"active" as const};
  const principals = [
    {...person,id:"author",aliases:["authorAlias"],kind:"agent" as const},
    {...person,id:"reviewer",aliases:["reviewAlias"]},
    {...person,id:"manager",aliases:["boss"]},
    {...person,id:"owner",aliases:["origin"]},
    {...person,id:"helper",aliases:[]}, {...person,id:"team",aliases:[]},
  ];
  const base = {...scope,notBefore:50,expiresAt:450,revoked:false};
  const grants = [
    {...base,id:"workerGrant",holder:"authorAlias",parent:"root",clientId:"agent",scopes:["evals:verify"]},
    {...base,id:"webGrant",holder:"reviewAlias",parent:"admin",clientId:"web",scopes:["evals:review"]},
    {...base,id:"root",holder:"owner",parent:null,clientId:"app",scopes:["evals:verify"]},
    {...base,id:"admin",holder:"boss",parent:null,clientId:"app",scopes:["evals:review"]},
  ];
  const facts = {...state,principals,grants,submitterGrant:"workerGrant",submitterTokenDigest:"a".repeat(64)};
  const head = {organization:scope.organization,digest:state.suiteDigest,observed_at:120};
  const db = {transaction:async (work:(tx:unknown)=>Promise<unknown>)=>work({
    query:async (sql:string)=>{
      if (sql.includes("set_config")) return {rows:[]};
      if (sql.includes("select workspace_id from poggle.workspaces")) return {rows:[scope]};
      if (sql.includes("FROM poggle.eval_decisions")) return {rows:[{result:receipt,run_id:state.runId,suite_id:"suite"}]};
      if (sql.includes("JOIN poggle.api_tokens")) return {rows:[head]};
      throw Error("Unexpected query");
    },
  })} as unknown as Database;
  return {db,session,facts,head};
}

for (const action of ["approve","reject"] as const) {
  it("resolves canonical delegation before " + action,async()=>{
    const {db,session,facts,head} = authorityFixture();
    const check = (patch:object={}) => inspectReview(db,session,action,async()=>({...facts,...patch}));
    const change = (index:number,patch:object) => check({
      grants:facts.grants.map((grant,i)=>i===index ? {...grant,...patch} : grant),
    });
    expect(await check()).toBe("eligible");
    expect(await change(3,{holder:"origin"})).toBe("conflict");
    expect(await change(2,{holder:"manager"})).toBe("conflict");
    for (const patch of [{parent:"missing"},{parent:undefined},{parent:"webGrant"},
      {holder:"reviewer"},{holder:"unknown"},{installation:"other"},{workspace:"other"},{organization:"other"}])
      expect(await change(3,patch)).toBe("unconfirmed");
    for (const i of [0,1,2,3]) {
      for (const patch of [{revoked:true},{revoked:undefined},{scopes:[]},{notBefore:121},{expiresAt:120}])
        expect(await change(i,patch)).toBe("ineligible");
    }
    expect(await change(1,{clientId:"other"})).toBe("unconfirmed");
    expect(await change(0,{clientId:"other"})).toBe("unconfirmed");
    expect(await check({principals:[...facts.principals,{...facts.principals[0],id:"another"}]})).toBe("unconfirmed");
    expect(await check({grants:[...facts.grants,facts.grants[1]]})).toBe("unconfirmed");
    for (const principal of ["reviewAlias","removed"])
      expect(await check({contributors:[{...facts.contributors[0],principal}]})).toBe("unconfirmed");
    expect(await check({contributors:[{...facts.contributors[0],ancestors:["boss"]}]})).toBe("unconfirmed");
    expect(await check({contributors:[{...facts.contributors[0],ancestors:["manager"]}]})).toBe("conflict");
    expect(await check({submitterTokenDigest:null})).toBe("unconfirmed");
    expect(await check({runId:"other"})).toBe("unconfirmed");
    expect(await check({principals:facts.principals.map(p=>p.id==="manager"?{...p,status:"erased"}:p)})).toBe("ineligible");
    expect(await check({principals:facts.principals.map(p=>p.id==="reviewer"?{...p,kind:"agent"}:p)})).toBe("ineligible");
    head.digest="new";
    expect(await check()).toBe("stale");
    head.digest=facts.suiteDigest;
    head.observed_at=250;
    expect(await check()).toBe("stale");
    head.observed_at=120;
    head.organization="other";
    expect(await check()).toBe("unconfirmed");
  });
}
