import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { OBJECT_URN_PATTERN } from "@/lib/contracts/object_urn";
import { parseGrader } from "@/lib/evals/graders";
import { OPERATE_VERDICT, runSuite } from "@/lib/evals/verdict";
import { RecordConflict } from "@/lib/records";
import { scoped, type Database, type SqlSession } from "./db";
import { notice, type Actor } from "./verification";

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const definition = z.strictObject({
  slug, name: z.string().trim().min(1).max(200),
  pass_threshold: z.number().min(0).max(1).default(1),
  baseline_pass_rate: z.number().min(0).max(1).optional(),
  cases: z.array(z.strictObject({
    key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/),
    input: z.unknown().optional(), expected: z.unknown().optional(),
    grader: z.unknown().optional(), must: z.boolean().default(false),
  })).min(1).max(500),
});
export const publication = definition.extend({ expected_revision: z.number().int().min(0).max(2147483646) });
export const submission = z.strictObject({
  operation: z.uuid(), suite: slug, suite_digest: digest, subject_revision: digest,
  urn: z.string().max(256).regex(OBJECT_URN_PATTERN),
  output: z.unknown().optional(), outputs: z.record(z.string(), z.unknown()).optional(),
});

export class InvalidEvaluation extends Error {}
export class EvaluationMissing extends Error {}

// Object order may change on the JSONB round trip. Array order is significant.
function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v
  )).digest("hex");
}

function compile(suite: z.infer<typeof definition>) {
  const seen = new Set<string>();
  return suite.cases.map(c => {
    const parsed = parseGrader(c.grader, c.expected);
    if (!parsed.ok || seen.has(c.key)) throw new InvalidEvaluation();
    seen.add(c.key);
    return { key: c.key, must: c.must, input: c.input, grader: parsed.grader };
  });
}

type Revision = { id:string; revision:number; digest:string; definition:unknown; case_count:number };
async function latest(sql:SqlSession, workspace:string, name:string) {
  return (await sql.query<Revision>(
    "SELECT id,revision,digest,definition,case_count FROM poggle.eval_revisions WHERE workspace_id=$1 AND slug=$2 ORDER BY revision DESC LIMIT 1",
    [workspace,name])).rows[0];
}

type Decision = { actor:string; client_id:string; fingerprint:string; result:unknown };
async function prior(sql:SqlSession, actor:Actor, operation:string) {
  const row = (await sql.query<Decision>(
    "SELECT actor,client_id,fingerprint,result FROM poggle.eval_decisions WHERE workspace_id=$1 AND operation=$2",
    [actor.workspaceId,operation])).rows[0];
  if (row && (row.actor !== actor.userId || row.client_id !== actor.clientId)) throw new EvaluationMissing();
  return row;
}

export class Evaluations {
  constructor(private db: Database) {}

  async list(actor:Actor) {
    return scoped(this.db,actor.workspaceId,async sql => (await sql.query(
      `SELECT DISTINCT ON (slug) id,slug,revision,digest AS suite_digest,case_count,
       definition->>'name' AS name FROM poggle.eval_revisions
       WHERE workspace_id=$1 ORDER BY slug,revision DESC LIMIT 500`, [actor.workspaceId])).rows);
  }

  async publish(actor:Actor, raw:unknown) {
    const {expected_revision, ...suite} = publication.parse(raw);
    compile(suite);
    const w = actor.workspaceId;
    return scoped(this.db,w,async sql => {
      const current = await latest(sql,w,suite.slug);
      if ((current?.revision ?? 0) !== expected_revision) throw new RecordConflict();
      const revision = expected_revision + 1;
      // Include revision so reverting to identical content cannot revive an old pin.
      const suiteDigest = hash({revision,suite});
      const row = (await sql.query<{id:string}>(
        `INSERT INTO poggle.eval_revisions
         (workspace_id,slug,revision,digest,definition,case_count,actor,client_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [w,suite.slug,revision,suiteDigest,JSON.stringify(suite),suite.cases.length,actor.userId,actor.clientId])).rows[0];
      return { id:row.id, slug:suite.slug, revision, suite_digest:suiteDigest, case_count:suite.cases.length };
    },true);
  }

  async lookup(actor:Actor, operation:string) {
    z.uuid().parse(operation);
    return scoped(this.db,actor.workspaceId,async sql => {
      const row = await prior(sql,actor,operation);
      if (!row) throw new EvaluationMissing();
      return row.result;
    });
  }

  async byRun(actor:Actor, runId:string) {
    z.uuid().parse(runId);
    return scoped(this.db,actor.workspaceId,async sql => {
      const row = (await sql.query<{result:unknown}>(
        "SELECT result FROM poggle.eval_decisions WHERE workspace_id=$1 AND run_id=$2 AND actor=$3 AND client_id=$4",
        [actor.workspaceId,runId,actor.userId,actor.clientId])).rows[0];
      if (!row) throw new EvaluationMissing();
      return row.result;
    });
  }

  async verify(actor:Actor, raw:unknown) {
    const input = submission.parse(raw);
    const w = actor.workspaceId;
    const fingerprint = hash(input);
    const read = async (sql:SqlSession) => {
      const saved = await prior(sql,actor,input.operation);
      if (saved && saved.fingerprint !== fingerprint) throw new RecordConflict();
      return saved;
    };
    const initial = await scoped(this.db,w,async sql => {
      const saved = await read(sql);
      if (saved) return { saved };
      const row = await latest(sql,w,input.suite);
      if (!row) throw new EvaluationMissing();
      if (row.digest !== input.suite_digest) throw new RecordConflict();
      return { row };
    });
    if (initial.saved) return initial.saved.result;
    const {row} = initial;
    const suite = definition.parse(row.definition);
    if (suite.slug !== input.suite || suite.cases.length !== row.case_count ||
        hash({revision:row.revision,suite}) !== row.digest) throw new InvalidEvaluation();

    // Pure local grading only. No external work or network calls inside the lock.
    const {summary,evidence} = await runSuite({
      cases: compile(suite), given:input, threshold:suite.pass_threshold,
      baselinePassRate:suite.baseline_pass_rate,
    });
    if (evidence.length !== row.case_count) throw new InvalidEvaluation();
    const result = {
      workspace:w, operation:input.operation, run_id:randomUUID(), subject:input.urn,
      subject_revision:input.subject_revision, suite_digest:row.digest,
      suite:{ id:row.id, name:suite.name, slug:suite.slug, revision:row.revision },
      verdict:summary.verdict, gate_verdict:OPERATE_VERDICT[summary.verdict],
      passed:summary.passed, failed:summary.failed, unevaluable:summary.unevaluable,
      total:summary.total, pass_rate:summary.passRate, baseline_pass_rate:summary.baselinePassRate,
      regressed:summary.regressed, reasons:summary.reasons,
      evidence:evidence.map(({key,result,detail,must,grader})=>({case:key,result,detail,must,grader})),
    };
    return scoped(this.db,w,async sql => {
      const saved = await read(sql);
      if (saved) return saved.result;
      if ((await latest(sql,w,input.suite))?.id !== row.id) throw new RecordConflict();
      await sql.query(
        `INSERT INTO poggle.eval_decisions
         (workspace_id,operation,run_id,suite_id,actor,client_id,fingerprint,result)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [w,input.operation,result.run_id,row.id,actor.userId,actor.clientId,fingerprint,JSON.stringify(result)]);
      if (summary.verdict !== "hold") await notice(sql,w,"verification",result.run_id,1);
      return result;
    },true);
  }
}
