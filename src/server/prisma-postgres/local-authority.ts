import { z } from "zod";
import type { SqlSession } from "./db";
import { directory, type ReviewSource } from "./review-authority";
import type { SubmissionSource } from "./submission-origin";

// Server provisioned data only. No request, signed receipt or client claims
// can supply membership, contributor completeness or the stop switch.
const id = z.string().min(1).max(256).refine(s => s.trim() === s &&
  Array.from(s).every(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127));
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const lineage = z.strictObject({principal:id, ancestors:z.array(id).max(64), lineageComplete:z.literal(true)});
const snapshot = z.strictObject({
  revision:z.string().regex(/^[1-9]\d*\/[1-9]\d*$/), stopped:z.boolean(),
  document:z.strictObject({
    version:z.literal(1), workspace:z.uuid(), organization:id, installation:id,
    validUntil:z.int().positive(),
    observedAt:z.int().positive().optional(),
    principals:z.array(z.strictObject({
      id, aliases:z.array(id).max(64), kind:z.enum(["agent","human"]),
      status:z.enum(["active","suspended","erased"]),
    })).max(2048),
    grants:z.array(z.strictObject({
      id, holder:id, clientId:id, parent:id.nullable(), revoked:z.boolean(),
      notBefore:z.int().nonnegative(), expiresAt:z.int().positive(), scopes:z.array(id).max(64),
    })).max(4096),
    operations:z.array(z.strictObject({
      operation:z.uuid(), subject:id, subjectRevision:digest, suiteDigest:digest,
      submitterTokenDigest:digest, submitterGrant:id,
      contributorsComplete:z.literal(true), contributors:z.array(lineage).max(256),
      superseded:z.boolean(), stage:z.enum(["pending","closed"]),
    })).max(1024),
  }),
});

export const authorityDocument = snapshot.shape.document;

function requireFact(ok:unknown):asserts ok {
  if (!ok) throw Error("Local authority unavailable");
}

async function load(sql:SqlSession, workspace:string, operation:string, lock:boolean) {
  const result = await sql.query<{value:unknown}>(
    "SELECT poggle.local_authority($1,$2) AS value",[workspace,lock]);
  const parsed = snapshot.safeParse(result.rows[0]?.value);
  requireFact(parsed.success);
  const {document:d,revision,stopped} = parsed.data;
  const scope = {workspace,organization:d.organization,installation:d.installation};
  requireFact(d.workspace === workspace);
  const matches = d.operations.filter(o=>o.operation.toLowerCase() === operation.toLowerCase());
  requireFact(matches.length === 1);
  const op = matches[0];
  return {revision, op, scope, data:{
    ...scope, operation, validUntil:d.validUntil, emergencyStop:stopped,
    stage:op.stage, superseded:op.superseded,
    subject:op.subject, subjectRevision:op.subjectRevision,
    submitterGrant:op.submitterGrant, submitterTokenDigest:op.submitterTokenDigest,
    contributorsComplete:op.contributorsComplete, contributors:op.contributors.map(c=>({...scope,...c})),
    principals:d.principals.map(p=>({...scope,...p})), grants:d.grants.map(g=>({...scope,...g})),
  }};
}

export const localSubmission:SubmissionSource = async (sql,target) => {
  const {data,scope,op} = await load(sql,target.workspace,target.operation,true);
  requireFact(data.organization === target.organization && data.subject === target.subject &&
    data.subjectRevision === target.subjectRevision && op.suiteDigest === target.suiteDigest &&
    data.submitterTokenDigest === target.submitterTokenDigest && !data.emergencyStop &&
    !data.superseded && data.stage === "pending");
  const resolve = directory({...data,submittedBy:{...scope,principal:target.actor,
    ancestors:[],lineageComplete:true}});
  const grant = resolve(data.submitterGrant,target.clientId,"evals:verify");
  requireFact(grant.active && grant.principal === target.actor);
  // Wait for token/workspace writers too before sampling the grant deadline.
  const token = await sql.query<{allowed:boolean}>(
    "SELECT poggle.evaluation_granted($1,$2,$3,$4,'evals:verify',$5) AS allowed",
    [target.workspace,target.submitterTokenDigest,target.actor,target.clientId,target.organization]);
  requireFact(token.rows[0]?.allowed === true);
  const clock = await sql.query<{now:number}>(
    "SELECT floor(extract(epoch FROM clock_timestamp()))::double precision AS now");
  const now = clock.rows[0]?.now;
  requireFact(Number.isSafeInteger(now) && grant.notBefore <= now && now < grant.expiresAt && now < data.validUntil);
  return {...target,installation:data.installation,submitterGrant:data.submitterGrant,
    submittedBy:{...scope,principal:grant.principal,ancestors:grant.ancestors,lineageComplete:true},
    contributorsComplete:true,contributors:data.contributors};
};

export const localReview:ReviewSource = {
  async read(sql,workspace,runId,phase) {
    // Never rebuild the original delegation from the current directory.
    const saved = await sql.query<{operation:string; origin:unknown}>(
      "SELECT operation,submission_origin AS origin FROM poggle.eval_decisions WHERE workspace_id=$1 AND run_id=$2",
      [workspace,runId]);
    const row = saved.rows[0];
    const original = z.object({
      version:z.literal(1), binding:z.object({suiteDigest:digest,operation:z.uuid()}),
      history:z.object({submittedBy:z.array(id).min(1).max(65)}),
    }).safeParse(row?.origin);
    requireFact(original.success && original.data.binding.operation.toLowerCase() === row.operation);
    const {data,scope,op,revision} = await load(sql,workspace,original.data.binding.operation,phase==="final");
    requireFact(op.suiteDigest === original.data.binding.suiteDigest);
    const [principal,...ancestors] = original.data.history.submittedBy;
    // assessReview also confirms the entire immutable origin, including
    // token, contributor lineage, actor, artifact and client, before writing.
    return {revision,facts:{...data,runId,submittedBy:{...scope,principal,ancestors,lineageComplete:true}}};
  },
};
