import { isPrismaVerificationEnabled } from "@/server/prisma-postgres/db";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { slugify } from "@/lib/slugify";
import { OBJECT_URN_PATTERN } from "@/lib/admetos/objects";
import { parseGrader, type Grader } from "@/lib/evals/graders";
import { unconfiguredModelGrader, type ModelGrader } from "@/lib/evals/model_grader";
import { OPERATE_VERDICT, runSuite, type VerifyVerdict } from "@/lib/evals/verdict";
import { ConflictError, NotFoundError, ValidationError } from "@/server/domain/errors";
import type { EvalCase, EvalResult, EvalRun, EvalSuite } from "@/server/domain/types/eval";
import {
  createEvalSuite,
  getEvalRun,
  getEvalSuite,
  listEvalCases,
  listEvalResults,
  listEvalRuns,
  listEvalSuites,
  recordEvalRun,
  setEvalSuiteBaseline,
  upsertEvalCases,
} from "@/server/repositories/eval_repository";
import { scheduleAdmetosEvent } from "@/server/services/admetos_bus_service";

/**
 * Eval suites and the verification gate. One service under the API, the MCP
 * tools and the pages, so all three answer the same way.
 *
 * Callers check scope and role; this checks that everything named lives in
 * the caller's workspace, and answers not found otherwise (existence is
 * information).
 */

// Legacy callers (including older MCP tools) cannot issue a second verdict
// or mutate a different suite store while native verification is selected.
function requireLegacyEvaluationStore() {
  if (isPrismaVerificationEnabled())
    throw new ValidationError("Use the native evaluation API with a pinned suite revision");
}

export type EvalActor = { workspaceId: string; userId: string | null; clientId: string | null };

export const MAX_CASES_PER_SUITE = 500;
export const MAX_CASES_PER_CALL = 100;
/** The serialized size of what one verify call may hand over to grade. */
export const MAX_VERIFY_PAYLOAD = 512_000;

const CaseInput = z.object({
  key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/, "a case key is letters, digits, dot, dash or underscore"),
  input: z.unknown().optional(),
  expected: z.unknown().optional(),
  grader: z.unknown().optional(),
  must: z.boolean().optional(),
});
export type EvalCaseInput = z.infer<typeof CaseInput>;

const SuiteInput = z.object({
  name: z.string().trim().min(1).max(200),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/).optional(),
  description: z.string().max(2000).optional(),
  pass_threshold: z.number().min(0).max(1).optional(),
  cases: z.array(z.unknown()).max(MAX_CASES_PER_CALL).optional(),
});

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "23505";
}

function checkedCases(raw: unknown[]): { key: string; input: unknown; expected: unknown; grader: Grader; must: boolean }[] {
  const seen = new Set<string>();
  return raw.map((c, i) => {
    const parsed = CaseInput.safeParse(c);
    if (!parsed.success) throw new ValidationError(`case ${i + 1}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    const { key, input, expected, grader, must } = parsed.data;
    if (seen.has(key)) throw new ValidationError(`case ${key} is given twice`);
    seen.add(key);
    const g = parseGrader(grader, expected);
    if (!g.ok) throw new ValidationError(`case ${key}: ${g.error}`);
    return { key, input: input ?? null, expected, grader: g.grader, must: must ?? false };
  });
}

/** The grader a stored case runs: its own, or equals against `expected`. */
export function storedGrader(c: Pick<EvalCase, "grader" | "expected">): Grader | null {
  const g = parseGrader(c.grader ?? undefined, c.expected ?? undefined);
  return g.ok ? g.grader : null;
}

export async function createSuite(
  admin: SupabaseClient,
  actor: EvalActor,
  raw: unknown,
): Promise<{ suite: EvalSuite; cases: EvalCase[] }> {
  requireLegacyEvaluationStore();
  const parsed = SuiteInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "invalid suite");
  const input = parsed.data;
  const cases = checkedCases(input.cases ?? []);
  let suite: EvalSuite;
  try {
    suite = await createEvalSuite(admin, {
      workspace_id: actor.workspaceId,
      slug: input.slug ?? slugify(input.name),
      name: input.name,
      description: input.description ?? null,
      pass_threshold: input.pass_threshold ?? 1,
      created_by: actor.userId,
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError("a suite with this slug already exists");
    throw err;
  }
  const written = await writeCases(admin, suite, cases, 0);
  return { suite, cases: written };
}

async function writeCases(
  admin: SupabaseClient,
  suite: EvalSuite,
  cases: ReturnType<typeof checkedCases>,
  startAt: number,
): Promise<EvalCase[]> {
  return upsertEvalCases(admin, cases.map((c,index) => ({
    suite_id: suite.id, workspace_id: suite.workspace_id,
    key: c.key, input: c.input, expected: c.expected,
    grader: c.grader.kind === "equals" && c.expected !== undefined && c.grader.ignoreCase === undefined ? null : c.grader,
    must: c.must, position: startAt + index,
  })));
}

export async function addCases(
  admin: SupabaseClient,
  actor: EvalActor,
  suiteRef: string,
  raw: unknown,
): Promise<EvalCase[]> {
  requireLegacyEvaluationStore();
  if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("cases must be a non-empty array");
  if (raw.length > MAX_CASES_PER_CALL) throw new ValidationError(`at most ${MAX_CASES_PER_CALL} cases per call`);
  const suite = await requireSuite(admin, actor, suiteRef);
  const cases = checkedCases(raw);
  const existing = await listEvalCases(admin, suite.id);
  const known = new Set(existing.map((c) => c.key));
  const fresh = cases.filter((c) => !known.has(c.key)).length;
  if (existing.length + fresh > MAX_CASES_PER_SUITE) {
    throw new ValidationError(`a suite holds at most ${MAX_CASES_PER_SUITE} cases`);
  }
  return writeCases(admin, suite, cases, existing.length);
}

export async function requireSuite(admin: SupabaseClient, actor: EvalActor, suiteRef: string): Promise<EvalSuite> {
  if (typeof suiteRef !== "string" || suiteRef.length === 0 || suiteRef.length > 100) {
    throw new ValidationError("suite is required");
  }
  const suite = await getEvalSuite(admin, actor.workspaceId, suiteRef);
  if (!suite) throw new NotFoundError("Suite", suiteRef);
  return suite;
}

export async function listSuites(admin: SupabaseClient, actor: EvalActor): Promise<EvalSuite[]> {
  return listEvalSuites(admin, actor.workspaceId);
}

export async function getSuiteDetail(
  admin: SupabaseClient,
  actor: EvalActor,
  suiteRef: string,
): Promise<{ suite: EvalSuite; cases: EvalCase[]; runs: EvalRun[]; baseline: EvalRun | null }> {
  const suite = await requireSuite(admin, actor, suiteRef);
  const [cases, runs, baseline] = await Promise.all([
    listEvalCases(admin, suite.id),
    listEvalRuns(admin, actor.workspaceId, { suiteId: suite.id, limit: 25 }),
    suite.baseline_run_id ? getEvalRun(admin, actor.workspaceId, suite.baseline_run_id) : Promise.resolve(null),
  ]);
  return { suite, cases, runs, baseline };
}

export type VerifyResult = {
  run_id: string;
  subject: string;
  suite: { id: string; slug: string; name: string };
  verdict: VerifyVerdict;
  /** The same answer in Operate's gate vocabulary: go, hold or stop. */
  gate_verdict: "go" | "hold" | "stop";
  pass_rate: number | null;
  baseline_pass_rate: number | null;
  regressed: boolean;
  passed: number;
  failed: number;
  unevaluable: number;
  total: number;
  reasons: string[];
  evidence: { case: string; result: "pass" | "fail" | "neutral"; detail: string; must: boolean; grader: string }[];
};

const VerifyInput = z.object({
  urn: z.string().max(256).regex(OBJECT_URN_PATTERN, "urn must be an Admetos object URN (urn:admetos:<app>:<kind>:<id>)"),
  suite: z.string().min(1).max(100),
  output: z.unknown().optional(),
  outputs: z.record(z.string(), z.unknown()).optional(),
});

/**
 * `verify(urn, suite)`: grade what the caller hands over (one `output` every
 * case reads, or `outputs` keyed by case) against the suite, record the run
 * and its evidence, and answer pass, hold or fail. A pass or a fail is
 * published to Admetos as verification.passed or verification.failed when
 * the workspace is in an Admetos org.
 */
export async function verify(
  admin: SupabaseClient,
  actor: EvalActor,
  raw: unknown,
  deps: { model?: ModelGrader; publish?: typeof scheduleAdmetosEvent } = {},
): Promise<VerifyResult> {
  requireLegacyEvaluationStore();
  const parsed = VerifyInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "invalid request");
  const input = parsed.data;
  let size = 0;
  try {
    size = JSON.stringify({ output: input.output, outputs: input.outputs })?.length ?? 0;
  } catch {
    throw new ValidationError("output must be JSON");
  }
  if (size > MAX_VERIFY_PAYLOAD) throw new ValidationError("the outputs are too large to grade in one call");

  const suite = await requireSuite(admin, actor, input.suite);
  const stored = await listEvalCases(admin, suite.id);
  const cases = stored.map((c) => {
    const grader = storedGrader(c);
    if (!grader) throw new ValidationError("Cannot verify a suite containing an unreadable grader");
    return { id: c.id, key: c.key, input: c.input, grader, must: c.must };
  });
  const baseline = suite.baseline_run_id ? await getEvalRun(admin, actor.workspaceId, suite.baseline_run_id) : null;

  const { evidence, summary } = await runSuite({
    cases,
    given: { output: input.output, outputs: input.outputs },
    threshold: suite.pass_threshold,
    baselinePassRate: baseline?.pass_rate ?? null,
    model: deps.model ?? unconfiguredModelGrader,
  });

  const runId = await recordEvalRun(admin, {
    suite_id: suite.id,
    workspace_id: actor.workspaceId,
    subject_urn: input.urn,
    summary,
    evidence,
    created_by: actor.userId,
    client_id: actor.clientId,
  });

  if (summary.verdict !== "hold") {
    await (deps.publish ?? scheduleAdmetosEvent)({
      workspaceId: actor.workspaceId,
      event: summary.verdict === "pass" ? "verification.passed" : "verification.failed",
      recordId: runId,
    });
  }

  return {
    run_id: runId,
    subject: input.urn,
    suite: { id: suite.id, slug: suite.slug, name: suite.name },
    verdict: summary.verdict,
    gate_verdict: OPERATE_VERDICT[summary.verdict],
    pass_rate: summary.passRate,
    baseline_pass_rate: summary.baselinePassRate,
    regressed: summary.regressed,
    passed: summary.passed,
    failed: summary.failed,
    unevaluable: summary.unevaluable,
    total: summary.total,
    reasons: summary.reasons,
    evidence: evidence.map((e) => ({ case: e.key, result: e.result, detail: e.detail, must: e.must, grader: e.grader })),
  };
}

export async function getRunDetail(
  admin: SupabaseClient,
  actor: EvalActor,
  runId: string,
): Promise<{ run: EvalRun; suite: EvalSuite; results: EvalResult[] }> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId)) {
    throw new NotFoundError("Run", runId.slice(0, 40));
  }
  const run = await getEvalRun(admin, actor.workspaceId, runId);
  if (!run) throw new NotFoundError("Run", runId);
  const [suite, results] = await Promise.all([
    getEvalSuite(admin, actor.workspaceId, run.suite_id),
    listEvalResults(admin, run.id),
  ]);
  if (!suite) throw new NotFoundError("Run", runId);
  return { run, suite, results };
}

/** Make a run its suite's baseline: later runs below its pass rate hold. */
export async function setBaseline(
  admin: SupabaseClient,
  actor: EvalActor,
  runId: string,
): Promise<{ suite: string; baseline_run_id: string; baseline_pass_rate: number | null }> {
  requireLegacyEvaluationStore();
  const { run, suite } = await getRunDetail(admin, actor, runId);
  if (run.pass_rate === null) throw new ValidationError("a run with nothing checked cannot be a baseline");
  await setEvalSuiteBaseline(admin, suite.id, run.id);
  return { suite: suite.slug, baseline_run_id: run.id, baseline_pass_rate: run.pass_rate };
}
