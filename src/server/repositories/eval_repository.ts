import type { SupabaseClient } from "@supabase/supabase-js";
import type { EvalCase, EvalResult, EvalRun, EvalSuite } from "@/server/domain/types/eval";
import type { Grader } from "@/lib/evals/graders";
import type { CaseEvidence, VerdictSummary } from "@/lib/evals/verdict";

/**
 * Eval suites, cases, runs and results. Pure data access; the rules live in
 * src/lib/evals and src/server/services/eval_service.ts.
 *
 * Numeric columns come back from PostgREST as strings or numbers depending on
 * the driver, so every rate is read through `num`.
 */

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function suiteRow(row: Record<string, unknown>): EvalSuite {
  return { ...(row as unknown as EvalSuite), pass_threshold: num(row.pass_threshold) ?? 1 };
}

function runRow(row: Record<string, unknown>): EvalRun {
  return {
    ...(row as unknown as EvalRun),
    pass_rate: num(row.pass_rate),
    baseline_pass_rate: num(row.baseline_pass_rate),
    reasons: Array.isArray(row.reasons) ? (row.reasons as string[]) : [],
  };
}

export interface CreateEvalSuiteInput {
  workspace_id: string;
  slug: string;
  name: string;
  description?: string | null;
  pass_threshold?: number;
  created_by?: string | null;
}

export async function createEvalSuite(supabase: SupabaseClient, input: CreateEvalSuiteInput): Promise<EvalSuite> {
  const { data, error } = await supabase
    .from("eval_suites")
    .insert({
      workspace_id: input.workspace_id,
      slug: input.slug,
      name: input.name,
      description: input.description ?? null,
      pass_threshold: input.pass_threshold ?? 1,
      created_by: input.created_by ?? null,
    })
    .select("*")
    .single();
  if (error) throw error;
  return suiteRow(data as Record<string, unknown>);
}

export async function listEvalSuites(supabase: SupabaseClient, workspaceId: string): Promise<EvalSuite[]> {
  const { data, error } = await supabase
    .from("eval_suites")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  return ((data ?? []) as Record<string, unknown>[]).map(suiteRow);
}

/** A suite by id or slug, only inside the workspace. */
export async function getEvalSuite(
  supabase: SupabaseClient,
  workspaceId: string,
  idOrSlug: string,
): Promise<EvalSuite | null> {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrSlug);
  const { data, error } = await supabase
    .from("eval_suites")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq(isUuid ? "id" : "slug", idOrSlug)
    .maybeSingle();
  if (error) throw error;
  return data ? suiteRow(data as Record<string, unknown>) : null;
}

export async function setEvalSuiteBaseline(
  supabase: SupabaseClient,
  suiteId: string,
  runId: string | null,
): Promise<void> {
  const { error } = await supabase.from("eval_suites").update({ baseline_run_id: runId }).eq("id", suiteId);
  if (error) throw error;
}

export interface UpsertEvalCaseInput {
  suite_id: string;
  workspace_id: string;
  key: string;
  input: unknown;
  expected?: unknown;
  grader: Grader | null;
  must: boolean;
  position: number;
}

/** A case is addressed by its key; writing the same key again replaces it. */
export async function upsertEvalCase(supabase: SupabaseClient, input: UpsertEvalCaseInput): Promise<EvalCase> {
  const { data, error } = await supabase
    .from("eval_cases")
    .upsert(
      {
        suite_id: input.suite_id,
        workspace_id: input.workspace_id,
        key: input.key,
        input: input.input ?? null,
        expected: input.expected === undefined ? null : input.expected,
        grader: input.grader,
        must: input.must,
        position: input.position,
      },
      { onConflict: "suite_id,key" },
    )
    .select("*")
    .single();
  if (error) throw error;
  return data as EvalCase;
}

export async function listEvalCases(supabase: SupabaseClient, suiteId: string): Promise<EvalCase[]> {
  const { data, error } = await supabase
    .from("eval_cases")
    .select("*")
    .eq("suite_id", suiteId)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true })
    .limit(1000);
  if (error) throw error;
  return (data ?? []) as EvalCase[];
}

export interface RecordEvalRunInput {
  suite_id: string;
  workspace_id: string;
  subject_urn: string;
  summary: VerdictSummary;
  evidence: (CaseEvidence & { output: unknown })[];
  created_by: string | null;
  client_id: string | null;
}

/** One run and its evidence, written in one transaction (record_eval_run). */
export async function recordEvalRun(supabase: SupabaseClient, input: RecordEvalRunInput): Promise<string> {
  const s = input.summary;
  const { data, error } = await supabase.rpc("record_eval_run", {
    p_run: {
      suite_id: input.suite_id,
      workspace_id: input.workspace_id,
      subject_urn: input.subject_urn,
      verdict: s.verdict,
      passed: s.passed,
      failed: s.failed,
      unevaluable: s.unevaluable,
      total: s.total,
      pass_rate: s.passRate,
      baseline_pass_rate: s.baselinePassRate,
      regressed: s.regressed,
      reasons: s.reasons,
      created_by: input.created_by,
      client_id: input.client_id,
    },
    p_results: input.evidence.map((e) => ({
      case_id: e.caseId ?? null,
      case_key: e.key,
      grader: e.grader,
      must: e.must,
      result: e.result,
      detail: e.detail,
      output: e.output === undefined ? null : e.output,
    })),
  });
  if (error) throw error;
  return data as string;
}

export async function getEvalRun(
  supabase: SupabaseClient,
  workspaceId: string,
  runId: string,
): Promise<EvalRun | null> {
  const { data, error } = await supabase
    .from("eval_runs")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("id", runId)
    .maybeSingle();
  if (error) throw error;
  return data ? runRow(data as Record<string, unknown>) : null;
}

export async function listEvalRuns(
  supabase: SupabaseClient,
  workspaceId: string,
  opts: { suiteId?: string; subjectUrn?: string; limit?: number } = {},
): Promise<EvalRun[]> {
  let q = supabase
    .from("eval_runs")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false });
  if (opts.suiteId) q = q.eq("suite_id", opts.suiteId);
  if (opts.subjectUrn) q = q.eq("subject_urn", opts.subjectUrn);
  const { data, error } = await q.limit(Math.min(opts.limit ?? 50, 200));
  if (error) throw error;
  return ((data ?? []) as Record<string, unknown>[]).map(runRow);
}

export async function listEvalResults(supabase: SupabaseClient, runId: string): Promise<EvalResult[]> {
  const { data, error } = await supabase
    .from("eval_results")
    .select("*")
    .eq("run_id", runId)
    .order("position", { ascending: true })
    .limit(1000);
  if (error) throw error;
  return (data ?? []) as EvalResult[];
}
