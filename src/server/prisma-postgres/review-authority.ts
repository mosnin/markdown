import { createHash, createPublicKey, verify } from "node:crypto";
import { importSPKI } from "jose";
import { confirmSession, reviewSessionDigest, type ReviewerIdentity, type ReviewerSession } from "./review-session";
export type { ReviewerSession } from "./review-session";
import { confirmOrigin } from "./submission-origin";
import { z } from "zod";
import { evaluationHash } from "@/lib/evals/receipt";
import { reviewEligibility, type ReviewState } from "@/lib/evals/review-eligibility";
import { scoped, type Database, type SqlSession } from "./db";

type Scope = Pick<ReviewState,"organization"|"workspace"|"installation">;
type Principal = Scope & {
  id:string;
  aliases:readonly string[];
  kind:"human"|"agent";
  status:"active"|"suspended"|"erased";
};
type Delegation = Scope & {
  id:string;
  holder:string;
  parent:string|null;
  clientId:string;
  scopes:readonly string[];
  notBefore:number;
  expiresAt:number;
  revoked:boolean;
};
export type ReviewFacts = Omit<ReviewState,"submitter"|"reviewer"|"now"|"suiteDigest"> & {
  principals:readonly Principal[];
  grants:readonly Delegation[];
  // Immutable server side references captured for this operation at submission.
  submitterGrant:string;
  submitterTokenDigest:string;
};

type Stored = {result_sha:string; submission_origin:unknown; run_id:string; result:unknown; suite_id:string; reviewed:boolean};
type Current = {organization:string; digest:string; observed_at:number};

function key(value:unknown) {
  if (typeof value !== "string" || !value || value.length > 256 || value.trim() !== value ||
      Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
    throw Error("Invalid identity reference");
  return value;
}

export function directory(facts:Pick<ReviewFacts,"workspace"|"organization"|"installation"|"principals"|"grants"|"submittedBy"|"contributors">) {
  const people = new Map<string,Principal>();
  const grants = new Map<string,Delegation>();
  const { organization, workspace, installation } = facts;
  function checkScope(row:Scope) {
    if (row.organization !== organization || row.workspace !== workspace || row.installation !== installation)
      throw Error("Mixed identity scopes");
  }
  if (!Array.isArray(facts.principals) || !Array.isArray(facts.grants)) throw Error("Missing identity records");
  for (const person of facts.principals) {
    checkScope(person);
    if (!Array.isArray(person.aliases) || !["human","agent"].includes(person.kind))
      throw Error("Invalid principal");
    for (const name of [person.id,...person.aliases]) {
      if (people.has(key(name))) throw Error("Ambiguous identity");
      people.set(name,person);
    }
  }
  // Never reinterpret a historical alias using today's owner. Every saved
  // participant and ancestor must already be a canonical, resolvable identity.
  if (!Array.isArray(facts.contributors)) throw Error("Missing contributors");
  for (const snapshot of [facts.submittedBy,...facts.contributors]) {
    if (!Array.isArray(snapshot.ancestors)) throw Error("Missing history");
    for (const id of [snapshot.principal,...snapshot.ancestors]) {
      const person = people.get(key(id));
      if (!person || person.id !== id || person.status !== "active") throw Error("Unverified history");
    }
  }
  for (const grant of facts.grants) {
    checkScope(grant);
    if (grants.has(key(grant.id))) throw Error("Ambiguous grant");
    grants.set(grant.id,grant);
  }

  // Each chain is a single authoritative path. Only explicit null ends it.
  return function resolve(grantId:string, client:string, permission:string) {
    let cursor:string|null = key(grantId);
    const seen = new Set<string>();
    const chain:Principal[] = [];
    let notBefore = 0, expiresAt = Number.MAX_SAFE_INTEGER, active = true;
    while (cursor !== null) {
      const grant:Delegation|undefined = grants.get(key(cursor));
      if (!grant || !Array.isArray(grant.scopes) || !Number.isSafeInteger(grant.notBefore) ||
          !Number.isSafeInteger(grant.expiresAt) || grant.notBefore < 0 || grant.expiresAt <= grant.notBefore)
        throw Error("Missing or malformed grant");
      if (chain.length === 0 && key(grant.clientId) !== key(client)) throw Error("Client mismatch");
      const holder = people.get(key(grant.holder));
      if (!holder || seen.has(holder.id)) throw Error("Unresolved or cyclic delegation");
      seen.add(holder.id);
      chain.push(holder);
      notBefore = Math.max(notBefore,grant.notBefore);
      expiresAt = Math.min(expiresAt,grant.expiresAt);
      active = active && holder.status === "active" && grant.revoked === false && grant.scopes.includes(permission);
      cursor = grant.parent;
    }
    const [leaf,...parents] = chain;
    return {
      organization, workspace, installation, principal:leaf.id, clientId:client,
      ancestors:parents.reverse().map(person=>person.id), lineageComplete:true,
      human:leaf.kind === "human", active, notBefore, expiresAt, scopes:active ? [permission] : [],
    };
  };
}

// The provider reads identity, current artifact and original contributor records
// from trusted storage for this exact run. No request body or token claims.
type ReadFacts = (sql:SqlSession, workspace:string, runId:string)=>Promise<ReviewFacts>;

export async function inspectReview(
  db:Database, session:ReviewerSession, action:"approve"|"reject", readFacts:ReadFacts,
) {
  const { secret, ...identity } = session;
  const binding = { ...identity, pins:{...identity.pins} };
  try {
    return await scoped(db,binding.pins.workspace,async sql=>{
      const live = await confirmSession(sql,binding,secret,false);
      return assessReview(sql,binding,live.expiresAt,action,readFacts);
    });
  } catch {
    return "unconfirmed";
  }
}

async function assessReview(
  sql:SqlSession, binding:ReviewerIdentity, sessionExpiry:number, action:"approve"|"reject",
  readFacts:(sql:SqlSession,workspace:string,runId:string,proof:VerifiedResult)=>Promise<ReviewFacts>,
  phase:"inspect"|"prepare"|"final"="inspect",
) {
  const { workspace, operation, actor, client_id, organization } = binding.pins;
  const saved = await sql.query<Stored>(
    `SELECT run_id,result,suite_id,submission_origin,
       encode(sha256(convert_to(result::text,'UTF8')),'hex') AS result_sha, EXISTS (
       SELECT 1 FROM poggle.eval_reviews r WHERE r.workspace_id=d.workspace_id AND r.run_id=d.run_id
     ) AS reviewed FROM poggle.eval_decisions d
     WHERE workspace_id=$1 AND operation=$2 AND actor=$3 AND client_id=$4`,
    [workspace,operation,actor,client_id]);
  if (saved.rows.length !== 1) return "unconfirmed";
  const row = saved.rows[0];
  return reviewEligibility(row.result,binding,action,async window=>{
    const {publicKey,kid,iss,aud,environment} = binding.pins;
    const spki = await importSPKI(publicKey,"EdDSA",{extractable:true});
    const der = await crypto.subtle.exportKey("spki",spki);
    const fingerprint = createHash("sha256").update(new Uint8Array(der)).digest("hex");
    const context = {organization,kid,iss,aud,environment};
    const facts = await readFacts(sql,workspace,row.run_id,{
      ...window,receiptSha:createHash("sha256").update((row.result as {receipt:string}).receipt).digest("hex"),
      resultSha:row.result_sha,fingerprint,context,
    });
    if (facts.workspace !== workspace || facts.organization !== organization ||
        facts.installation !== binding.installation || facts.runId !== row.run_id ||
        facts.operation !== operation || typeof facts.submitterTokenDigest !== "string" ||
        !/^[a-f0-9]{64}$/.test(facts.submitterTokenDigest)) throw Error("Wrong review context");
    confirmOrigin(row.submission_origin,{
      organization, workspace, actor, clientId:client_id, operation, runId:row.run_id,
      subject:binding.pins.subject, subjectRevision:binding.pins.subject_revision,
      suiteDigest:binding.pins.suite_digest, submitterTokenDigest:facts.submitterTokenDigest,
    },facts);
    const resolve = directory(facts);
    const submitter = resolve(facts.submitterGrant,client_id,"evals:verify");
    const reviewer = resolve(binding.grantId,binding.clientId,"evals:review");
    if (phase === "final") {
      // Lock the original token and workspace before sampling expiry. An
      // already pending revocation must be visible after the lock wait.
      const grant = await sql.query<{allowed:boolean}>(
        "SELECT poggle.evaluation_granted($1,$2,$3,$4,'evals:verify',$5) AS allowed",
        [workspace,facts.submitterTokenDigest,actor,client_id,organization]);
      if (grant.rows[0]?.allowed !== true) throw Error("Grant unavailable");
    }
    // Lock for the final check even on exact replay (no INSERT trigger).
    const trust = await sql.query<{ok:boolean}>(
      "SELECT poggle.review_key_current($1,$2,$3,$4,$5) AS ok",
      [workspace,binding.installation,fingerprint,JSON.stringify(context),phase==="final"]);
    if (trust.rows[0]?.ok!==true) throw Error("Unconfirmed review key");
    // Sample the database clock after waiting for the provider. Republished
    // suites invalidate the original pin, even after reverting content.
    const current = await sql.query<Current>(
      `WITH observed AS MATERIALIZED (SELECT clock_timestamp() AS at_time)
       SELECT w.organization,latest.digest,
         floor(extract(epoch FROM observed.at_time))::double precision AS observed_at
       FROM poggle.eval_revisions original
       JOIN poggle.workspaces w ON w.workspace_id=original.workspace_id
       JOIN poggle.eval_revisions latest ON latest.workspace_id=original.workspace_id
         AND latest.slug=original.slug
       CROSS JOIN observed
       JOIN poggle.api_tokens t ON t.workspace_id=original.workspace_id AND t.digest=$3
         AND t.actor=$4 AND t.client_id=$5 AND t.revoked_at IS NULL
         AND t.expires_at>observed.at_time AND 'evals:verify'=ANY(t.scopes)
       WHERE original.workspace_id=$1 AND original.id=$2
       ORDER BY latest.revision DESC LIMIT 1`,[workspace,row.suite_id,facts.submitterTokenDigest,actor,client_id]);
    const head = current.rows[0];
    if (!head || head.organization !== organization || head.observed_at >= sessionExpiry) throw Error("Workspace unavailable");
    return {...facts,submitter,reviewer,now:head.observed_at,suiteDigest:head.digest,
      stage:phase === "inspect" && row.reviewed ? "closed" : facts.stage};
  });
}

const reviewInput = z.strictObject({
  request_id:z.uuid().transform(id=>id.toLowerCase()),
  action:z.enum(["approve","reject"]),
  reason:z.string().trim().min(1).max(2000).refine(s=>!/[\u0000\ud800-\udfff]/u.test(s)),
});

// The final read MUST lock the authoritative rows for the remainder of this
// transaction, including the stop switch, delegation, membership and artifact.
// No remote calls. The revision identifies immutable, retrievable audit inputs.
export type ReviewSource = {
  read: (sql:SqlSession, workspace:string, runId:string, phase:"prepare"|"final") =>
    Promise<{revision:string; facts:ReviewFacts}>;
};

type VerifiedResult = {
  issuedAt:number; expiresAt:number; resultSha:string; receiptSha:string; fingerprint:string;
  context:Pick<ReviewerIdentity["pins"],"organization"|"kid"|"iss"|"aud"|"environment">;
};

function reviewDigest(binding:ReviewerIdentity, sessionId:string, revision:string, facts:ReviewFacts,
  input:z.infer<typeof reviewInput>, proof:VerifiedResult) {
  return evaluationHash({version:5,binding,sessionId,revision:key(revision),facts,input,proof});
}

const confirmation = z.strictObject({
  spki:z.string().length(59).regex(/^[A-Za-z0-9_-]+$/),
  signature:z.string().length(86).regex(/^[A-Za-z0-9_-]+$/),
});

function authenticate(message:string, raw:unknown) {
  const data = confirmation.parse(raw);
  const spki = Buffer.from(data.spki,"base64url");
  const signature = Buffer.from(data.signature,"base64url");
  const publicKey = createPublicKey({key:spki,format:"der",type:"spki"});
  const bytes = Buffer.from(message,"utf8");
  if (spki.toString("base64url")!==data.spki || signature.toString("base64url")!==data.signature ||
      publicKey.asymmetricKeyType!=="ed25519" || !publicKey.export({format:"der",type:"spki"}).equals(spki) ||
      !verify(null,bytes,publicKey,signature)) throw Error("Unconfirmed operator");
  return {spki,signature,bytes};
}

// Never hold database locks across operator interaction. Both passes derive
// the same UTF8 bytes independently. No signer or caller supplies the digest.
export function prepareReviewIntent(db:Database, session:ReviewerSession, raw:unknown, source:ReviewSource) {
  return processIntent(db,session,raw,source,{preview:true});
}

export async function attestReview(
  db:Database, session:ReviewerSession, raw:unknown, source:ReviewSource, signed?:unknown,
) {
  const result = await processIntent(db,session,raw,source,{preview:false,signed});
  return typeof result==="string" ? result : "unconfirmed";
}

async function processIntent(
  db:Database, session:ReviewerSession, raw:unknown, source:ReviewSource,
  mode:{preview:true}|{preview:false;signed:unknown},
) {
  const parsed = reviewInput.safeParse(raw);
  if (!parsed.success) return "invalid_request";
  const input = parsed.data;
  const {secret,...identity} = session;
  const binding = {...identity,pins:{...identity.pins}};
  const {workspace} = binding.pins;
  try {
    return await scoped(db,workspace,async sql=>{
      // This direct connection has a different privilege set from runtime.
      const role = await sql.query<{safe:boolean}>(`SELECT NOT rolsuper AND NOT rolbypassrls
        AND NOT rolcreaterole AND NOT has_schema_privilege(current_user,'poggle','CREATE')
        AND pg_has_role(current_user,'poggle_review_attester','USAGE')
        AND NOT EXISTS (SELECT 1 FROM pg_roles g
          WHERE g.rolname IN ('poggle_runtime','poggle_review_writer','poggle_evaluation_writer',
            'poggle_session_issuer','poggle_authority_publisher')
          AND pg_has_role(current_user,g.oid,'MEMBER'))
        AND NOT has_function_privilege(current_user,
          'poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text)','EXECUTE')
        AND NOT has_any_column_privilege(current_user,'poggle.review_keys','UPDATE,SELECT,INSERT')
        AND NOT has_table_privilege(current_user,'poggle.review_keys','DELETE,TRUNCATE,TRIGGER')
        AND NOT has_any_column_privilege(current_user,'poggle.review_operators','UPDATE,SELECT,INSERT')
        AND NOT has_table_privilege(current_user,'poggle.review_operators','DELETE,TRUNCATE,TRIGGER')
        AND NOT has_any_column_privilege(current_user,'poggle.review_proofs','UPDATE,SELECT')
        AND NOT has_table_privilege(current_user,'poggle.review_proofs','DELETE,TRUNCATE,TRIGGER')
        AS safe FROM pg_roles WHERE rolname=current_user`);
      if (role.rows[0]?.safe!==true) throw Error("Attester unavailable");
      const live = await confirmSession(sql,binding,secret,false);
      const args:unknown[] = [];
      const intent = {message:"",run:"",digest:""};
      const status = await assessReview(sql,binding,live.expiresAt,input.action,async (tx,w,runId,proof)=>{
        const {revision,facts} = await source.read(tx,w,runId,"prepare");
        const digest = reviewDigest(binding,live.sessionId,revision,facts,input,proof);
        const pins = binding.pins;
        intent.run = runId;
        intent.digest = digest;
        intent.message = JSON.stringify({
          type:"poggle.review.intent.v1",organization:pins.organization,workspace:w,
          installation:binding.installation,environment:pins.environment,issuer:pins.iss,audience:pins.aud,
          reviewer:binding.reviewerId,client:binding.clientId,grant:binding.grantId,session:live.sessionId,
          operation:pins.operation,run:runId,subject:pins.subject,revision:pins.subject_revision,
          suite:pins.suite_digest,receiptSha256:proof.receiptSha,expiresAt:proof.expiresAt,
          authority:revision,digest,request:input.request_id,action:input.action,reason:input.reason,
        });
        args.push(w,runId,digest,
          revision,input.request_id,live.sessionId,binding.reviewerId,binding.clientId,
          binding.grantId,binding.installation,input.action,input.reason,proof.resultSha,
          proof.issuedAt,proof.expiresAt,proof.fingerprint,JSON.stringify(proof.context));
        return facts;
      },"prepare");
      if (status !== "eligible") return status;
      const {message} = intent;
      if (!message) throw Error("Missing intent");
      if (mode.preview) return {message};
      const {spki,bytes,signature} = authenticate(message,mode.signed);
      await sql.query(`INSERT INTO poggle.review_proofs
        (workspace_id,run_id,authority_digest,authority_revision,request_id,session_id,reviewer,
         client_id,grant_id,installation,action,reason_sha,result_sha,issued_at,expires_at,key_fingerprint,key_context,
         operator_spki,intent_message,intent_signature)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,sha256(convert_to($12,'UTF8')),decode($13,'hex'),$14,$15,$16,$17,$18,$19,$20)
        ON CONFLICT DO NOTHING`,[...args,spki,bytes,signature]);
      // Check the actual winning proof, including on duplicate delivery.
      await pinOperator(sql,workspace,intent.run,intent.digest,spki);
      return "attested";
    });
  } catch {
    return "unconfirmed";
  }
}

async function pinOperator(sql:SqlSession, workspace:string, run:string, digest:string, spki:Buffer|null) {
  const check = await sql.query<{ok:boolean}>("SELECT poggle.pin_operator($1,$2,$3,$4) AS ok",
    [workspace,run,digest,spki]);
  if (check.rows[0]?.ok!==true) throw Error("Unconfirmed operator");
}

export async function recordReview(
  db:Database, session:ReviewerSession, raw:unknown, source:ReviewSource,
) {
  const parsed = reviewInput.safeParse(raw);
  if (!parsed.success) return "invalid_request";
  const { request_id, action, reason } = parsed.data;
  const { secret, ...identity } = session;
  const binding = { ...identity, pins:{...identity.pins} };
  const { workspace } = binding.pins;
  try {
    return await scoped(db,workspace,async sql=>{
      const live = await confirmSession(sql,binding,secret,false);
      const audit = { runId:"", revision:"", digest:"" };
      const check = (phase:"prepare"|"final") =>
        assessReview(sql,binding,live.expiresAt,action,async (tx,w,runId,proof)=>{
          const {revision,facts} = await source.read(tx,w,runId,phase);
          if (phase === "final") {
            const current = await confirmSession(tx,binding,secret,true);
            if (current.sessionId !== live.sessionId || current.expiresAt !== live.expiresAt)
              throw Error("Session changed");
          }
          const digest = reviewDigest(binding,live.sessionId,revision,facts,parsed.data,proof);
          if (phase === "prepare") Object.assign(audit,{runId,revision,digest});
          else if (runId !== audit.runId || digest !== audit.digest) throw Error("Authority changed");
          return facts;
        },phase);

      const initial = await check("prepare");
      if (initial !== "eligible") return initial;
      const args = [workspace,audit.runId,request_id,action,reason,binding.reviewerId,
        binding.clientId,binding.grantId,binding.installation,audit.revision,audit.digest,live.sessionId];
      const inserted = await sql.query(
        "SELECT poggle.stage_review($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        [...args,reviewSessionDigest(secret)]);
      if (!inserted.rows.length) {
        const same = await sql.query(
          `SELECT request_id FROM poggle.eval_reviews
           WHERE workspace_id=$1 AND run_id=$2 AND request_id=$3 AND action=$4 AND reason=$5
             AND reviewer=$6 AND client_id=$7 AND grant_id=$8 AND installation=$9
             AND authority_revision=$10 AND authority_digest=$11 AND session_id=$12`,args);
        if (same.rows.length !== 1) return "conflict";
        // Replay has no deferred insert trigger. Lock before final clock checks.
        await pinOperator(sql,workspace,audit.runId,audit.digest,null);
      }
      // Throw inside the transaction. Returning a denial here would commit
      // the tentative audit row after a failed authorization check.
      if (await check("final") !== "eligible") throw Error("Review not confirmed");
      return inserted.rows.length ? "recorded" : "replayed";
    },true);
  } catch {
    return "unconfirmed";
  }
}

type ApprovalImpact = "current" | "reopen" | "hold";

// Internal diagnostic only. Reuse finalization locks and clock checks without
// staging a review. A historical pass or even "current" cannot authorize work.
export async function inspectApprovalImpact(
  db:Database, session:ReviewerSession, source:ReviewSource,
):Promise<ApprovalImpact> {
  const { secret, ...identity } = session;
  const binding = {...identity,pins:{...identity.pins}};
  const { workspace } = binding.pins;
  try {
    return await scoped(db,workspace,async (sql):Promise<ApprovalImpact>=>{
      const live = await confirmSession(sql,binding,secret,false);
      const continuity:{value:ApprovalImpact} = {value:"hold"};
      const status = await assessReview(sql,binding,live.expiresAt,"approve",async (tx,w,run,proof)=>{
        const review = await tx.query<{authority_digest:string}>(
          `SELECT authority_digest FROM poggle.eval_reviews
           WHERE workspace_id=$1 AND run_id=$2 AND action='approve' AND session_id=$3
             AND reviewer=$4 AND client_id=$5 AND grant_id=$6 AND installation=$7`,
          [w,run,live.sessionId,binding.reviewerId,binding.clientId,binding.grantId,binding.installation]);
        if (review.rows.length!==1) throw Error("No bound approval");
        await pinOperator(tx,w,run,review.rows[0].authority_digest,null);
        const {revision,facts} = await source.read(tx,w,run,"final");
        const result = await tx.query<{state:string}>(
          "SELECT poggle.approval_continuity($1,$2,$3,$4,$5) AS state",
          [w,run,revision,proof.fingerprint,JSON.stringify(proof.context)]);
        const state = result.rows[0]?.state;
        if (state!=="current" && state!=="reopen") throw Error("Incomplete history");
        const current = await confirmSession(tx,binding,secret,true);
        if (current.sessionId!==live.sessionId || current.expiresAt!==live.expiresAt)
          throw Error("Session changed");
        continuity.value=state;
        return facts;
      },"final");
      if (status==="eligible") return continuity.value;
      if (status==="stale" || status==="ineligible" || status==="conflict") return "reopen";
      return "hold";
    },true);
  } catch {
    return "hold";
  }
}
