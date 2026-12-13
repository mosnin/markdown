import { describe, expect, it } from "vitest";
import { fakeModelGrader } from "@/lib/evals/model_grader";
import {
  decideVerdict,
  keptOutput,
  MAX_KEPT_OUTPUT,
  OPERATE_VERDICT,
  outputFor,
  runSuite,
  type CaseEvidence,
} from "@/lib/evals/verdict";

function ev(key: string, result: CaseEvidence["result"], must = false): CaseEvidence {
  return { key, result, detail: result, must, grader: "equals" };
}

describe("decideVerdict", () => {
  it("holds a suite with no cases", () => {
    expect(decideVerdict({ evidence: [], threshold: 1 }).verdict).toBe("hold");
  });

  it("passes when every case passes", () => {
    const s = decideVerdict({ evidence: [ev("a", "pass"), ev("b", "pass")], threshold: 1 });
    expect(s).toMatchObject({ verdict: "pass", passRate: 1, passed: 2, failed: 0, regressed: false });
    expect(s.reasons).toEqual(["All 2 cases passed."]);
  });

  it("fails on a required case even above the threshold", () => {
    const evidence = [ev("a", "pass"), ev("b", "pass"), ev("c", "pass"), ev("d", "fail", true)];
    const s = decideVerdict({ evidence, threshold: 0.5 });
    expect(s.verdict).toBe("fail");
    expect(s.reasons[0]).toMatch(/^Required case d failed/);
  });

  it("fails when the threshold is out of reach even if every unchecked case passed", () => {
    const s = decideVerdict({ evidence: [ev("a", "fail"), ev("b", "fail"), ev("c", "neutral")], threshold: 0.5 });
    expect(s.verdict).toBe("fail");
  });

  it("holds when a case could not be checked and the threshold is still reachable", () => {
    const s = decideVerdict({ evidence: [ev("a", "pass"), ev("b", "neutral")], threshold: 1 });
    expect(s).toMatchObject({ verdict: "hold", unevaluable: 1, passRate: 1 });
  });

  it("fails below the threshold", () => {
    const s = decideVerdict({ evidence: [ev("a", "pass"), ev("b", "fail")], threshold: 0.8 });
    expect(s).toMatchObject({ verdict: "fail", passRate: 0.5 });
  });

  it("holds a regression below the baseline that still meets the threshold", () => {
    const evidence = [ev("a", "pass"), ev("b", "pass"), ev("c", "pass"), ev("d", "fail")];
    const s = decideVerdict({ evidence, threshold: 0.7, baselinePassRate: 1 });
    expect(s).toMatchObject({ verdict: "hold", regressed: true, passRate: 0.75, baselinePassRate: 1 });
    expect(decideVerdict({ evidence, threshold: 0.7, baselinePassRate: 0.75 }).verdict).toBe("pass");
  });

  it("maps onto Operate's gate verdicts", () => {
    expect(OPERATE_VERDICT).toEqual({ pass: "go", hold: "hold", fail: "stop" });
  });
});

describe("outputs", () => {
  it("a per-case output wins over the shared one", () => {
    expect(outputFor("a", { output: 1, outputs: { a: 2 } })).toBe(2);
    expect(outputFor("b", { output: 1, outputs: { a: 2 } })).toBe(1);
    expect(outputFor("b", {})).toBeUndefined();
  });

  it("keeps a bounded copy of the output", () => {
    expect(keptOutput(undefined)).toBeNull();
    expect(keptOutput({ a: 1 })).toEqual({ a: 1 });
    expect(String(keptOutput("x".repeat(MAX_KEPT_OUTPUT + 10)))).toHaveLength(MAX_KEPT_OUTPUT + 3);
  });
});

describe("runSuite", () => {
  const cases = [
    { key: "total", input: "sum", grader: { kind: "numeric" as const, expected: 42, tolerance: 0 }, must: true },
    { key: "tone", input: "reply", grader: { kind: "model" as const, rubric: "polite" }, must: false },
  ];

  it("grades each case and returns evidence in order", async () => {
    const { evidence, summary } = await runSuite({
      cases,
      given: { outputs: { total: 42, tone: "Thanks!" } },
      threshold: 1,
      model: fakeModelGrader(() => true),
    });
    expect(evidence.map((e) => [e.key, e.result])).toEqual([["total", "pass"], ["tone", "pass"]]);
    expect(summary.verdict).toBe("pass");
  });

  it("holds when no model grader is configured", async () => {
    const { summary } = await runSuite({ cases, given: { outputs: { total: 42, tone: "Thanks!" } }, threshold: 0.5 });
    expect(summary.verdict).toBe("hold");
  });

  it("fails when the required case fails, whatever the model says", async () => {
    const { summary } = await runSuite({
      cases,
      given: { outputs: { total: 41, tone: "Thanks!" } },
      threshold: 0.5,
      model: fakeModelGrader(() => true),
    });
    expect(summary.verdict).toBe("fail");
  });
});
