import { gradeDeterministic, outputText, type CaseResult, type Grader } from "./graders";
import { unconfiguredModelGrader, type ModelGrader } from "./model_grader";

/**
 * The gate: `verify(urn, suite)` answers pass, hold or fail, with evidence per
 * case. Pure (the model port is injected), so the API, the MCP tool, the page
 * and the tests derive the same verdict from the same results.
 *
 * The rules, in order:
 *   1. A suite with no cases holds: nothing was checked.
 *   2. A failed case marked `must` fails the gate.
 *   3. If the pass rate could not reach the threshold even were every
 *      unchecked case to pass, the gate fails.
 *   4. Any unchecked case (no output, no model grader) holds: a person or a
 *      rerun decides.
 *   5. Below the threshold fails.
 *   6. Below the suite's baseline holds as a regression: it meets the bar but
 *      is worse than before, which is a person's call.
 *   7. Otherwise it passes.
 *
 * The three answers map onto Operate's gate verdicts (src/lib/gate.ts in the
 * Operate repository) as pass to go, hold to hold and fail to stop, so a
 * product that already speaks Operate's gates reads Poggle's without a table
 * of its own.
 */

export const VERIFY_VERDICTS = ["pass", "hold", "fail"] as const;
export type VerifyVerdict = (typeof VERIFY_VERDICTS)[number];

export const OPERATE_VERDICT: Record<VerifyVerdict, "go" | "hold" | "stop"> = {
  pass: "go",
  hold: "hold",
  fail: "stop",
};

export type EvalCaseDef = {
  id?: string;
  key: string;
  input: unknown;
  grader: Grader;
  must: boolean;
};

export type CaseEvidence = {
  caseId?: string;
  key: string;
  result: CaseResult;
  detail: string;
  must: boolean;
  grader: Grader["kind"];
};

export type VerdictSummary = {
  verdict: VerifyVerdict;
  passed: number;
  failed: number;
  unevaluable: number;
  total: number;
  /** passed / (passed + failed); null when nothing could be checked. */
  passRate: number | null;
  baselinePassRate: number | null;
  regressed: boolean;
  /** Why, in a sentence each, for the person reading the run. */
  reasons: string[];
};

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function pct(n: number): string {
  return `${Math.round(n * 1000) / 10}%`;
}

export function decideVerdict(input: {
  // Suite hosts may supply other deterministic graders with the same result semantics.
  evidence: readonly (Omit<CaseEvidence, "grader"> & { grader: string })[];
  threshold: number;
  baselinePassRate?: number | null;
}): VerdictSummary {
  const threshold = Math.min(1, Math.max(0, input.threshold));
  const baseline = input.baselinePassRate ?? null;
  const total = input.evidence.length;
  const passed = input.evidence.filter((e) => e.result === "pass").length;
  const failed = input.evidence.filter((e) => e.result === "fail").length;
  const unevaluable = total - passed - failed;
  const passRate = passed + failed > 0 ? round4(passed / (passed + failed)) : null;
  const base = { passed, failed, unevaluable, total, passRate, baselinePassRate: baseline };

  if (total === 0) {
    return { ...base, verdict: "hold", regressed: false, reasons: ["The suite has no cases."] };
  }
  const mustFailed = input.evidence.filter((e) => e.must && e.result === "fail");
  if (mustFailed.length > 0) {
    return {
      ...base,
      verdict: "fail",
      regressed: false,
      reasons: mustFailed.map((e) => `Required case ${e.key} failed: ${e.detail}.`),
    };
  }
  const best = (passed + unevaluable) / total;
  if (best < threshold) {
    return {
      ...base,
      verdict: "fail",
      regressed: false,
      reasons: [`${failed} of ${total} cases failed; the suite needs ${pct(threshold)} to pass.`],
    };
  }
  if (unevaluable > 0) {
    return {
      ...base,
      verdict: "hold",
      regressed: false,
      reasons: [`${unevaluable} of ${total} cases could not be checked.`],
    };
  }
  if (passRate !== null && passRate < threshold) {
    return {
      ...base,
      verdict: "fail",
      regressed: false,
      reasons: [`Pass rate ${pct(passRate)} is below ${pct(threshold)}.`],
    };
  }
  if (baseline !== null && passRate !== null && passRate < baseline) {
    return {
      ...base,
      verdict: "hold",
      regressed: true,
      reasons: [`Pass rate ${pct(passRate)} is below the baseline of ${pct(baseline)}.`],
    };
  }
  return {
    ...base,
    verdict: "pass",
    regressed: false,
    reasons: [passRate === 1 ? `All ${total} cases passed.` : `Pass rate ${pct(passRate ?? 0)} meets ${pct(threshold)}.`],
  };
}

/** An output as kept on a result: bounded, so a huge output never bloats a run. */
export const MAX_KEPT_OUTPUT = 8_000;

export function keptOutput(output: unknown): unknown {
  if (output === undefined) return null;
  const text = outputText(output);
  if (text.length <= MAX_KEPT_OUTPUT) return output;
  return `${text.slice(0, MAX_KEPT_OUTPUT)}...`;
}

/**
 * The outputs to grade, one per case: `outputs[key]` for that case, else the
 * single `output` every case reads (a gate check over one artifact).
 */
export function outputFor(
  key: string,
  given: { output?: unknown; outputs?: Record<string, unknown> },
): unknown {
  if (given.outputs && Object.hasOwn(given.outputs, key)) return given.outputs[key];
  return given.output;
}

/** Grade every case of a suite and decide the gate. */
export async function runSuite(input: {
  cases: readonly EvalCaseDef[];
  given: { output?: unknown; outputs?: Record<string, unknown> };
  threshold: number;
  baselinePassRate?: number | null;
  model?: ModelGrader;
}): Promise<{ evidence: (CaseEvidence & { output: unknown })[]; summary: VerdictSummary }> {
  const model = input.model ?? unconfiguredModelGrader;
  const evidence: (CaseEvidence & { output: unknown })[] = [];
  for (const c of input.cases) {
    const output = outputFor(c.key, input.given);
    const grading =
      c.grader.kind === "model" && output !== undefined
        ? await model.grade({ rubric: c.grader.rubric, input: c.input, output })
        : gradeDeterministic(c.grader, output);
    evidence.push({
      ...(c.id ? { caseId: c.id } : {}),
      key: c.key,
      result: grading.result,
      detail: grading.detail.slice(0, 500),
      must: c.must,
      grader: c.grader.kind,
      output: keptOutput(output),
    });
  }
  const summary = decideVerdict({
    evidence,
    threshold: input.threshold,
    baselinePassRate: input.baselinePassRate ?? null,
  });
  return { evidence, summary };
}
