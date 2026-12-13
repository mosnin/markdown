import type { CaseResult, Grader } from "@/lib/evals/graders";
import type { VerifyVerdict } from "@/lib/evals/verdict";

export interface EvalSuite {
  id: string;
  workspace_id: string;
  slug: string;
  name: string;
  description: string | null;
  pass_threshold: number;
  baseline_run_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface EvalCase {
  id: string;
  suite_id: string;
  workspace_id: string;
  key: string;
  input: unknown;
  expected: unknown;
  grader: Grader | null;
  must: boolean;
  position: number;
  created_at: string;
}

export interface EvalRun {
  id: string;
  suite_id: string;
  workspace_id: string;
  subject_urn: string;
  verdict: VerifyVerdict;
  passed: number;
  failed: number;
  unevaluable: number;
  total: number;
  pass_rate: number | null;
  baseline_pass_rate: number | null;
  regressed: boolean;
  reasons: string[];
  created_by: string | null;
  client_id: string | null;
  created_at: string;
}

export interface EvalResult {
  id: string;
  run_id: string;
  case_id: string | null;
  case_key: string;
  grader: Grader["kind"];
  must: boolean;
  result: CaseResult;
  detail: string;
  output: unknown;
  position: number;
}
