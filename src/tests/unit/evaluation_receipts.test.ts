import { reviewEligibility, type ReviewState } from "@/lib/evals/review-eligibility";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { expect, it } from "vitest";
import { evaluationHash, receiptType, verifyReceipt } from "@/lib/evals/receipt";
import { decideVerdict, type VerifyVerdict } from "@/lib/evals/verdict";

const {privateKey,publicKey} = generateKeyPairSync("ed25519");
const context = {iss:"poggle",aud:"pipes",environment:"pilot",organization:"org",actor:"a",client_id:"runner"};
const target = {
  workspace:randomUUID(),operation:randomUUID(),subject:"urn:admetos:operate:task:example",
  subject_revision:"a".repeat(64),suite_digest:"b".repeat(64),
};
const pins = {...context,...target,kid:"test",publicKey:publicKey.export({type:"spki",format:"pem"}).toString()};

function decision(verdict:VerifyVerdict="pass", gate="go") {
  const item = {result:verdict==="hold" ? "neutral" as const : verdict,
    detail:"checked",must:true,grader:"equals" as const};
  const stats = decideVerdict({threshold:1,evidence:[{key:"test",...item}]});
  return {...target,run_id:randomUUID(),suite:{id:randomUUID(),name:"A",slug:"a",revision:1,pass_threshold:1},
    verdict,gate_verdict:gate,total:1,passed:stats.passed,failed:stats.failed,unevaluable:stats.unevaluable,
    pass_rate:stats.passRate,baseline_pass_rate:null,regressed:false,reasons:stats.reasons,
    evidence:[{case:"test",...item}]};
}

// Independent issuer so malformed but correctly signed payloads reach the decoder.
async function issue(body:object, offset=0, ttl=300, v=1) {
  const now=Math.floor(Date.now()/1000)+offset;
  const receipt=await new SignJWT({...context,v,decision_sha256:evaluationHash(body)})
    .setProtectedHeader({typ:receiptType,kid:pins.kid,alg:"EdDSA"})
    .setIssuedAt(now).setExpirationTime(now+ttl).sign(privateKey);
  return {...body,receipt};
}

for (const verdict of ["pass","hold","fail"] as const) {
  for (const gate of ["go","hold","stop"]) {
    it("validates "+verdict+" with "+gate,async()=>{
      const body=decision(verdict,gate);
      const result=verifyReceipt(await issue(body),pins);
      if ({pass:"go",hold:"hold",fail:"stop"}[verdict]===gate)
        expect((await result).decision).toEqual(body);
      else await expect(result).rejects.toThrow();
    });
  }
}

it("rejects swapped trust anchors and targets",async()=>{
  const signed=await issue(decision());
  const wrongKey=generateKeyPairSync("ed25519").publicKey.export({type:"spki",format:"pem"}).toString();
  for(const [field,value] of Object.entries({
    ...Object.fromEntries(Object.keys(context).map(k=>[k,"other"])),kid:"other",publicKey:wrongKey,
    workspace:randomUUID(),operation:randomUUID(),subject:target.subject+"2",
    subject_revision:"2".repeat(64),suite_digest:"3".repeat(64),
  })) await expect(verifyReceipt(signed,{...pins,[field]:value})).rejects.toThrow();
});

it("refuses expired, future, overlong, unknown version and unsigned decisions",async()=>{
  const body=decision();
  for(const sample of [body,await issue(body,-301),await issue(body,60),
    await issue(body,0,301),await issue(body,0,300,2)])
    await expect(verifyReceipt(sample,pins)).rejects.toThrow();
});

it("rejects modified signatures and evidence even when the verdict is unchanged",async()=>{
  const body=decision();
  const signed=await issue(body);
  const receipt=signed.receipt.replace(/\.([^.])([^.]+)$/,(_,c,rest)=>"."+(c==="A"?"B":"A")+rest);
  for(const sample of [{...signed,receipt},{...signed,run_id:randomUUID()},
    {...signed,evidence:[{...body.evidence[0],detail:"changed"}]}])
    await expect(verifyReceipt(sample,pins)).rejects.toThrow();
});

it("checks signed evidence for completeness and consistency",async()=>{
  const body=decision();
  for(const patch of [{run_id:" "},{total:2},{evidence:[]},{evidence:[...body.evidence,...body.evidence]},
    {evidence:[{...body.evidence[0],result:"fail"}]},{extra:"unknown"}])
    await expect(verifyReceipt(await issue({...body,...patch}),pins)).rejects.toThrow();
});

it("binds review to a signed decision, current run and authenticated human",async()=>{
  const decisionBody = decision();
  const signed = await issue(decisionBody);
  const scope = {organization:context.organization,workspace:target.workspace,installation:"one"};
  const binding = {pins,installation:scope.installation,reviewerId:"human"};
  const now = Math.floor(Date.now()/1000);
  const author = {...scope,principal:context.actor,ancestors:["root"],lineageComplete:true};
  const submitter = {...author,active:true,clientId:context.client_id,scopes:["evals:verify"],
    notBefore:now-30,expiresAt:now+60};
  const state:ReviewState = {
    ...scope,now,validUntil:now+30,emergencyStop:false,stage:"pending",superseded:false,
    runId:decisionBody.run_id,operation:target.operation,subject:target.subject,
    subjectRevision:target.subject_revision,suiteDigest:target.suite_digest,
    submittedBy:author,contributors:[],contributorsComplete:true,submitter,
    reviewer:{...submitter,human:true,principal:binding.reviewerId,clientId:"web",
      ancestors:[],scopes:["evals:review"]},
  };
  const read = async()=>state;
  expect(await reviewEligibility(signed,binding,"approve",read)).toBe("eligible");
  expect(await reviewEligibility({...signed,run_id:randomUUID()},binding,"reject",read)).toBe("invalid_receipt");
  expect(await reviewEligibility(signed,{...binding,reviewerId:"other"},"reject",read)).toBe("ineligible");
  expect(await reviewEligibility(signed,binding,"approve",async()=>({...state,runId:randomUUID()}))).toBe("stale");
  expect(await reviewEligibility(signed,binding,"reject",async()=>({...state,
    reviewer:{...state.reviewer,ancestors:["root"]}}))).toBe("conflict");
});
