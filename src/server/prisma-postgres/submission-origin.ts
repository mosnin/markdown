import { evaluationHash } from "@/lib/evals/receipt";
import type { ReviewState } from "@/lib/evals/review-eligibility";
import type { SqlSession } from "./db";

type Target = {
  organization:string; workspace:string; actor:string; clientId:string;
  operation:string; runId:string; subject:string; subjectRevision:string;
  suiteDigest:string; submitterTokenDigest:string;
};
type History = Pick<ReviewState,"installation"|"submittedBy"|"contributors"|"contributorsComplete"> &
  { submitterGrant:string };

// A trusted local provider must resolve canonical identities for this exact
// target and lock the original grants and contributor records until commit.
// Never take this from a request or reconstruct it during a retry.
export type SubmissionSource = (sql:SqlSession, target:Readonly<Target>) =>
  Promise<Target & History>;

function check(ok:unknown):asserts ok {
  if (!ok) throw Error("Submission authority unconfirmed");
}

function id(value:string) {
  check(typeof value === "string" && value.length > 0 && value.length <= 256 &&
    value.trim() === value && Array.from(value).every(c=>c.charCodeAt(0)>=32 && c.charCodeAt(0)!==127));
  return value;
}

function history(target:Target, facts:History) {
  const installation = id(facts.installation);
  function participant(person:History["submittedBy"]) {
    check(person.workspace === target.workspace && person.organization === target.organization &&
      person.installation === installation && person.lineageComplete === true &&
      Array.isArray(person.ancestors) && person.ancestors.length <= 64);
    const chain = [id(person.principal),...Array.from(person.ancestors,id)];
    check(new Set(chain).size === chain.length);
    return chain;
  }
  check(facts.submittedBy.principal === target.actor && facts.contributorsComplete === true &&
    Array.isArray(facts.contributors) && facts.contributors.length <= 256);
  // Project only canonical references. Do not serialize a provider's other data.
  return {installation, submitterGrant:id(facts.submitterGrant),
    submittedBy:participant(facts.submittedBy), contributors:Array.from(facts.contributors,participant)};
}

export async function captureOrigin(sql:SqlSession, target:Target, source?:SubmissionSource) {
  check(/^[a-f0-9]{64}$/.test(target.submitterTokenDigest));
  const binding = {...target};
  if (!source) return {version:1,binding,history:null};
  const facts = await source(sql,Object.freeze({...binding}));
  for (const field of Object.keys(binding) as (keyof Target)[]) check(facts[field] === binding[field]);
  return {version:1,binding,history:history(binding,facts)};
}

export function confirmOrigin(saved:unknown, binding:Target, facts:History) {
  // Missing historical records and token-only submissions cannot be reviewed.
  check(evaluationHash(saved ?? null) === evaluationHash({
    version:1,binding,history:history(binding,facts),
  }));
}
