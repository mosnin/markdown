import { verifyReceipt, type ReceiptPins } from "./receipt";

type Scope = { organization:string; workspace:string; installation:string };
type Identity = Scope & {
  // Canonical principal IDs only. Ancestors include every delegator, from the
  // root through the immediate parent. Direct identities have an empty list.
  principal:string;
  ancestors:readonly string[];
  lineageComplete:boolean;
};
type Grant = Identity & {
  // Effective across the whole chain, including revocation and erasure.
  active:boolean;
  notBefore:number;
  expiresAt:number;
  scopes:readonly string[];
  clientId:string;
};
export type ReviewState = Scope & {
  // All times are integer Unix seconds from the authoritative read.
  now:number;
  validUntil:number;
  emergencyStop:boolean;
  stage:"pending"|"closed";
  superseded:boolean;
  runId:string;
  operation:string;
  subject:string;
  subjectRevision:string;
  suiteDigest:string;
  // Preserve the submission lineage even if the grant is later reassigned.
  submittedBy:Identity;
  contributors:readonly Identity[];
  contributorsComplete:boolean;
  submitter:Grant;
  reviewer:Grant & { human:boolean };
};
export type ReviewBinding = { pins:ReceiptPins; installation:string; reviewerId:string };
type Action = "approve"|"reject";
type Outcome = "eligible"|"emergency_stop"|"stale"|"invalid_receipt"|
  "unconfirmed"|"ineligible"|"conflict"|"decision_blocked";

function id(value:unknown) {
  return typeof value === "string" && value.length > 0 && value.length <= 256 &&
    value.trim() === value && Array.from(value).every(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127);
}

function lineage(person:Identity, scope:Scope) {
  if (!person || person.lineageComplete !== true || !id(person.principal) ||
      person.organization !== scope.organization || person.workspace !== scope.workspace ||
      person.installation !== scope.installation || !Array.isArray(person.ancestors)) return null;
  const ids = new Set([person.principal]);
  for (const ancestor of person.ancestors) {
    if (!id(ancestor) || ids.has(ancestor)) return null;
    ids.add(ancestor);
  }
  return ids;
}

function validGrant(grant:Grant, permission:string, now:number) {
  return grant?.active === true && id(grant.clientId) &&
    Number.isSafeInteger(grant.notBefore) && grant.notBefore >= 0 && grant.notBefore <= now &&
    Number.isSafeInteger(grant.expiresAt) && now < grant.expiresAt &&
    Array.isArray(grant.scopes) && grant.scopes.includes(permission);
}

/**
 * Read only preflight. Pins must come from the saved submission. The loader must
 * use the authenticated reviewer and the current authoritative records. Never
 * accept either as request data. Eligibility permits review, never execution.
 * A writer must repeat the checks under lock before saving a review.
 */
export async function reviewEligibility(
  raw:unknown, binding:ReviewBinding, action:Action, readCurrent:(window:{issuedAt:number;expiresAt:number})=>Promise<ReviewState>,
):Promise<Outcome> {
  if (action !== "approve" && action !== "reject") return "ineligible";
  const { pins, installation, reviewerId } = binding;
  if (!id(installation) || !id(reviewerId)) return "ineligible";
  const expected = { ...pins };
  const receipt = await verifyReceipt(raw, expected).catch(() => null);
  if (!receipt) return "invalid_receipt";
  const { decision, issuedAt, expiresAt } = receipt;
  try {
    const state = await readCurrent({issuedAt,expiresAt});
    if (state.emergencyStop === true) return "emergency_stop";
    if (state.emergencyStop !== false || state.installation !== installation ||
        !Number.isSafeInteger(state.now) || !Number.isSafeInteger(state.validUntil) ||
        state.contributorsComplete !== true || !Array.isArray(state.contributors)) return "unconfirmed";
    if (state.now < issuedAt || state.now >= expiresAt || state.now >= state.validUntil ||
        state.stage !== "pending" || state.superseded !== false ||
        state.organization !== expected.organization || state.workspace !== decision.workspace ||
        state.operation !== decision.operation || state.runId !== decision.run_id ||
        state.subject !== decision.subject || state.subjectRevision !== decision.subject_revision ||
        state.suiteDigest !== decision.suite_digest) return "stale";
    const { submitter, reviewer } = state;
    if (!validGrant(submitter,"evals:verify",state.now) || submitter.principal !== expected.actor ||
        submitter.clientId !== expected.client_id || reviewer?.human !== true ||
        reviewer.principal !== reviewerId ||
        !validGrant(reviewer,"evals:review",state.now)) return "ineligible";

    if (state.submittedBy?.principal !== expected.actor) return "unconfirmed";
    const reviewers = lineage(reviewer,state);
    if (!reviewers) return "unconfirmed";
    for (const person of [state.submittedBy,submitter,...state.contributors]) {
      const authors = lineage(person,state);
      if (!authors) return "unconfirmed";
      for (const principal of authors) {
        if (reviewers.has(principal)) return "conflict";
      }
    }
    if (action === "approve" && decision.verdict !== "pass") return "decision_blocked";
    return "eligible";
  } catch {
    return "unconfirmed";
  }
}
