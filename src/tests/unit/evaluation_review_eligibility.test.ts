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
  const scope = {organization:"org",workspace:"workspace",installation:"install"};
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
