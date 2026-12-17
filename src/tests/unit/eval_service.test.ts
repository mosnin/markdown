import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const repo = vi.hoisted(() => ({
  createEvalSuite: vi.fn(),
  getEvalRun: vi.fn(),
  getEvalSuite: vi.fn(),
  listEvalCases: vi.fn(),
  listEvalResults: vi.fn(),
  listEvalRuns: vi.fn(),
  listEvalSuites: vi.fn(),
  recordEvalRun: vi.fn(),
  setEvalSuiteBaseline: vi.fn(),
  upsertEvalCases: vi.fn(),
}));
vi.mock("@/server/repositories/eval_repository", () => repo);
vi.mock("@/server/services/admetos_bus_service", () => ({ scheduleAdmetosEvent: vi.fn() }));

import { fakeModelGrader } from "@/lib/evals/model_grader";
import { ValidationError, NotFoundError } from "@/server/domain/errors";
import { setBaseline, storedGrader, verify } from "@/server/services/eval_service";

const admin = {} as SupabaseClient;
const actor = { workspaceId: "ws-1", userId: "user-1", clientId: null };
const URN = "urn:admetos:operate:task:abc123";
const SUITE = {
  id: "suite-1",
  workspace_id: "ws-1",
  slug: "invoice-totals",
  name: "Invoice totals",
  pass_threshold: 1,
  baseline_run_id: null,
};

function storedCase(key: string, fields: Record<string, unknown>) {
  return { id: `case-${key}`, suite_id: SUITE.id, key, input: null, expected: null, grader: null, must: false, ...fields };
}

beforeEach(() => {
  vi.clearAllMocks();
  repo.getEvalSuite.mockResolvedValue(SUITE);
  repo.recordEvalRun.mockResolvedValue("run-1");
  repo.listEvalCases.mockResolvedValue([
    storedCase("total", { expected: 42 }),
    storedCase("currency", { grader: { kind: "contains", expected: "EUR" } }),
  ]);
});

describe("verify", () => {
  it("never lets a legacy client write a parallel verdict in native mode", async () => {
    vi.stubEnv("POGGLE_VERIFICATION_STORE", "prisma");
    try {
      await expect(verify(admin,actor,{urn:URN,suite:SUITE.slug})).rejects.toThrow("pinned suite");
      expect(repo.getEvalSuite).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
  it("never drops an unreadable required case from the denominator", async () => {
    repo.listEvalCases.mockResolvedValue([storedCase("smoke", {expected:"OK"}),
      storedCase("critical", {must:true,grader:{kind:"retired"}})]);
    const publish=vi.fn();
    await expect(verify(admin, actor, {urn:URN,suite:SUITE.slug,output:"OK"}, {publish})).rejects.toBeInstanceOf(ValidationError);
    expect(repo.recordEvalRun).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
  it("passes, records the run with its evidence and publishes verification.passed", async () => {
    const publish = vi.fn();
    const res = await verify(admin, actor, { urn: URN, suite: "invoice-totals", outputs: { total: 42, currency: "12 EUR" } }, { publish });
    expect(res).toMatchObject({ run_id: "run-1", verdict: "pass", gate_verdict: "go", pass_rate: 1, total: 2 });
    expect(res.evidence.map((e) => [e.case, e.result, e.grader])).toEqual([
      ["total", "pass", "equals"],
      ["currency", "pass", "contains"],
    ]);
    expect(repo.recordEvalRun).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({ suite_id: "suite-1", workspace_id: "ws-1", subject_urn: URN, created_by: "user-1" }),
    );
    expect(publish).toHaveBeenCalledWith({ workspaceId: "ws-1", event: "verification.passed", recordId: "run-1" });
  });

  it("fails and publishes verification.failed", async () => {
    const publish = vi.fn();
    const res = await verify(admin, actor, { urn: URN, suite: "invoice-totals", outputs: { total: 41, currency: "EUR" } }, { publish });
    expect(res).toMatchObject({ verdict: "fail", gate_verdict: "stop", failed: 1 });
    expect(res.evidence[0]).toMatchObject({ case: "total", result: "fail" });
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ event: "verification.failed" }));
  });

  it("holds without publishing when a case could not be checked", async () => {
    repo.listEvalCases.mockResolvedValue([
      storedCase("total", { expected: 42 }),
      storedCase("tone", { grader: { kind: "model", rubric: "polite" } }),
    ]);
    const publish = vi.fn();
    const res = await verify(admin, actor, { urn: URN, suite: "invoice-totals", output: 42 }, { publish });
    expect(res).toMatchObject({ verdict: "hold", gate_verdict: "hold", unevaluable: 1 });
    expect(publish).not.toHaveBeenCalled();
  });

  it("asks the injected model grader for model cases", async () => {
    repo.listEvalCases.mockResolvedValue([storedCase("tone", { grader: { kind: "model", rubric: "polite" } })]);
    const res = await verify(admin, actor, { urn: URN, suite: "invoice-totals", output: "Thanks" }, {
      publish: vi.fn(),
      model: fakeModelGrader((req) => req.output === "Thanks"),
    });
    expect(res.verdict).toBe("pass");
  });

  it("holds against a baseline it falls below", async () => {
    repo.getEvalSuite.mockResolvedValue({ ...SUITE, pass_threshold: 0.5, baseline_run_id: "run-0" });
    repo.getEvalRun.mockResolvedValue({ id: "run-0", pass_rate: 1 });
    const res = await verify(admin, actor, { urn: URN, suite: "invoice-totals", outputs: { total: 42, currency: "USD" } }, { publish: vi.fn() });
    expect(res).toMatchObject({ verdict: "hold", regressed: true, baseline_pass_rate: 1, pass_rate: 0.5 });
  });

  it("refuses a subject that is not an Admetos URN, and an unknown suite", async () => {
    await expect(verify(admin, actor, { urn: "task-1", suite: "x" })).rejects.toBeInstanceOf(ValidationError);
    repo.getEvalSuite.mockResolvedValue(null);
    await expect(verify(admin, actor, { urn: URN, suite: "nope", output: 1 })).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.recordEvalRun).not.toHaveBeenCalled();
  });
});

describe("setBaseline", () => {
  it("refuses a run with nothing checked", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    repo.getEvalRun.mockResolvedValue({ id, suite_id: SUITE.id, pass_rate: null });
    repo.listEvalResults.mockResolvedValue([]);
    await expect(setBaseline(admin, actor, id)).rejects.toBeInstanceOf(ValidationError);
    expect(repo.setEvalSuiteBaseline).not.toHaveBeenCalled();
  });
});

describe("storedGrader", () => {
  it("reads expected alone as equals and drops a grader it cannot run", () => {
    expect(storedGrader({ grader: null, expected: "x" })).toEqual({ kind: "equals", expected: "x" });
    expect(storedGrader({ grader: { kind: "regex", pattern: "(" }, expected: null })).toBeNull();
  });
});
