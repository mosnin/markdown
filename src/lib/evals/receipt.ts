import { createHash } from "node:crypto";
import { importSPKI, jwtVerify } from "jose";
import { z } from "zod";
import { OBJECT_URN_PATTERN } from "../contracts/object_urn";
import { GRADER_KINDS } from "./graders";
import { decideVerdict, OPERATE_VERDICT, VERIFY_VERDICTS } from "./verdict";

// Object order may change on the JSONB round trip. Array order is significant.
export function evaluationHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v
  )).digest("hex");
}

export const receiptType = "poggle.verification.v1+jwt";
export const lifetime = 300;
const label = z.string().max(256).regex(/\S/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const rate = z.number().min(0).max(1);
const count = z.int().min(0).max(500);
const target = z.strictObject({
  workspace:z.uuid(), operation:z.uuid(), subject:z.string().regex(OBJECT_URN_PATTERN),
  subject_revision:digest, suite_digest:digest,
});
export const receiptContext = z.strictObject({
  iss:label, aud:label, environment:label, organization:label, actor:label, client_id:label,
});
const claims = receiptContext.extend({
  v:z.literal(1), iat:z.int().positive(), exp:z.int().positive(), decision_sha256:digest,
});
const header = z.strictObject({alg:z.literal("EdDSA"), typ:z.literal(receiptType), kid:label});

export const decisionV1 = target.extend({
  run_id:z.uuid(),
  suite:z.strictObject({
    id:z.uuid(), name:label, slug:z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/),
    revision:z.int().positive(), pass_threshold:rate,
  }),
  verdict:z.enum(VERIFY_VERDICTS), gate_verdict:z.enum(["go","hold","stop"]),
  passed:count, failed:count, unevaluable:count, total:count,
  pass_rate:rate.nullable(), baseline_pass_rate:rate.nullable(), regressed:z.boolean(),
  reasons:z.array(z.string()).min(1).max(500),
  evidence:z.array(z.strictObject({
    case:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/),
    result:z.enum(["pass","fail","neutral"]), detail:z.string().min(1).max(500),
    must:z.boolean(), grader:z.enum(GRADER_KINDS),
  })).min(1).max(500),
}).refine(d => {
  if (OPERATE_VERDICT[d.verdict] !== d.gate_verdict ||
      new Set(d.evidence.map(e=>e.case)).size !== d.evidence.length) return false;
  const summary = decideVerdict({
    evidence:d.evidence.map(e=>({...e,key:e.case})), threshold:d.suite.pass_threshold,
    baselinePassRate:d.baseline_pass_rate,
  });
  return summary.verdict === d.verdict && summary.passed === d.passed && summary.failed === d.failed &&
    summary.total === d.total && summary.unevaluable === d.unevaluable &&
    summary.passRate === d.pass_rate && summary.regressed === d.regressed &&
    evaluationHash(summary.reasons) === evaluationHash(d.reasons);
}, "Decision does not match evidence");

const pins = target.extend({...receiptContext.shape, kid:label, publicKey:z.string().min(1)});
export type ReceiptPins = z.infer<typeof pins>;

/** Authenticate a historical decision. Live release eligibility must be checked separately. */
export async function verifyReceipt(raw:unknown, expected:ReceiptPins) {
  const {kid, publicKey, ...binding} = pins.parse(expected);
  const {receipt,...body} = z.looseObject({receipt:z.string().max(16384)}).parse(raw);
  const key = await importSPKI(publicKey,"EdDSA");
  const verified = await jwtVerify(receipt,key,{
    algorithms:["EdDSA"], typ:receiptType, issuer:binding.iss, audience:binding.aud, maxTokenAge:lifetime,
  });
  const protectedHeader = header.parse(verified.protectedHeader);
  const payload = claims.parse(verified.payload);
  if (protectedHeader.kid !== kid || payload.exp !== payload.iat + lifetime ||
      payload.decision_sha256 !== evaluationHash(body)) throw Error("Invalid receipt");
  const decision = decisionV1.parse(body);
  const actual = {...receiptContext.strip().parse(payload), ...target.strip().parse(decision)};
  if (evaluationHash(actual) !== evaluationHash(binding)) throw Error("Receipt scope mismatch");
  return {decision, issuedAt:payload.iat, expiresAt:payload.exp};
}
