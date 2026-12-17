import { z } from "zod";
import { scoped, type Database } from "./db";
import { EvaluationMissing } from "./evaluations";
import type { EvalCase, EvalResult, EvalRun } from "@/server/domain/types/eval";

// These projections are for workspace members in server rendered pages only.
// Agent credentials use actor and client scoped lookup in Evaluations.
type Header = {
  id:string; slug:string; revision:number; digest:string; name:string;
  pass_threshold:number; baseline_pass_rate:number|null;
};
type Run = Pick<EvalRun,"id"|"suite_id"|"verdict"|"subject_urn"|"pass_rate"|"created_at">;
type Evidence = Pick<EvalResult,"detail"|"must"|"result"> & {case:string};
type Decision = Pick<EvalRun,"verdict"|"pass_rate"|"baseline_pass_rate"|"passed"|"failed"|"unevaluable"|"reasons"> & {
  subject:string; subject_revision:string; suite_digest:string; operation:string; evidence:Evidence[];
};

const fields = `s.id,s.slug,s.revision,s.digest,s.definition->>'name' AS name,
  (s.definition->>'pass_threshold')::float8 AS pass_threshold,
  (s.definition->>'baseline_pass_rate')::float8 AS baseline_pass_rate`;
const summary = `d.run_id AS id,d.suite_id,d.result->>'subject' AS subject_urn,
  d.result->>'verdict' AS verdict,(d.result->>'pass_rate')::float8 AS pass_rate,d.created_at`;
const display = (s:Header) => ({
  id:s.id, slug:s.slug, revision:s.revision, digest:s.digest, name:s.name,
  pass_threshold:s.pass_threshold, description:"Revision "+s.revision,
});
const dated = (r:Run) => ({...r,created_at:new Date(r.created_at).toISOString()});

export class EvaluationReview {
  constructor(private db:Database, private workspace:string) {}

  overview() {
    return scoped(this.db,this.workspace,async sql=>{
      const rows=await sql.query<Header & {latest:Run|null}>(`
        WITH current_suites AS (
          SELECT DISTINCT ON (slug) * FROM poggle.eval_revisions
          WHERE workspace_id=$1 ORDER BY slug,revision DESC LIMIT 500
        )
        SELECT ${fields},row_to_json(recent) AS latest FROM current_suites s
        LEFT JOIN LATERAL (
          SELECT ${summary} FROM poggle.eval_decisions d
          WHERE d.workspace_id=s.workspace_id AND d.suite_id=s.id
          ORDER BY d.created_at DESC,d.run_id DESC LIMIT 1
        ) recent ON true ORDER BY s.slug`,[this.workspace]);
      return {suites:rows.rows.map(display),runs:rows.rows.flatMap(r=>r.latest?[dated(r.latest)]:[])};
    });
  }

  async suite(slug:string, pin?:string) {
    if (pin!==undefined && (!/^[1-9][0-9]{0,9}$/.test(pin) || Number(pin)>2147483647))
      throw new EvaluationMissing();
    return scoped(this.db,this.workspace,async sql=>{
      const s=(await sql.query<Header & {cases:Pick<EvalCase,"key"|"expected"|"grader"|"must">[]}>(`
        SELECT ${fields},s.definition->'cases' AS cases FROM poggle.eval_revisions s
        WHERE s.workspace_id=$1 AND s.slug=$2 AND ($3::integer IS NULL OR revision=$3)
        ORDER BY s.revision DESC LIMIT 1`,[this.workspace,slug,pin??null])).rows[0];
      if(!s) throw new EvaluationMissing();
      const runs=await sql.query<Run>(`SELECT ${summary} FROM poggle.eval_decisions d
        WHERE d.workspace_id=$1 AND d.suite_id=$2 ORDER BY d.created_at DESC,d.run_id DESC LIMIT 25`,
        [this.workspace,s.id]);
      return {suite:display(s),cases:s.cases.map(c=>({...c,id:c.key})),runs:runs.rows.map(dated),
        baseline:s.baseline_pass_rate===null?null:{pass_rate:s.baseline_pass_rate}};
    });
  }

  async run(runId:string) {
    if (!z.uuid().safeParse(runId).success) throw new EvaluationMissing();
    return scoped(this.db,this.workspace,async sql=>{
      const row=(await sql.query<Header & {result:Decision;created_at:string}>(`
        SELECT ${fields},d.result,d.created_at FROM poggle.eval_decisions d
        JOIN poggle.eval_revisions s ON s.workspace_id=d.workspace_id AND s.id=d.suite_id
        WHERE d.workspace_id=$1 AND d.run_id=$2`,[this.workspace,runId])).rows[0];
      if(!row || row.result.suite_digest!==row.digest) throw new EvaluationMissing();
      const {evidence,...result}=row.result;
      return {suite:display(row), run:{...result,subject_urn:result.subject,created_at:new Date(row.created_at).toISOString()},
        results:evidence.map((e,i)=>({...e,id:String(i),case_key:e.case,output:null}))};
    });
  }
}
