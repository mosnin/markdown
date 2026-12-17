import { describe, it, expect } from "vitest";
import { apply, command, type Snapshot } from "../../lib/assurance/process";
const now = Date.now(),
  task = "urn:admetos:operate:task:one";
const check = {
  subject: task,
  effect: "record_exists",
  result: "verified",
  id: "c",
  created_at: new Date(now).toISOString(),
};
const contract = {
  title: "R",
  org: "demo",
  companyProduct: "p",
  company: "c",
  product: "p",
  revision: "a".repeat(64),
  task,
  build: "abc",
  steps: ["Run tests"],
  done: "All passed",
  minSamples: 10,
  maxErrorBps: 100,
  maxLatencyMs: 500,
  budgetCents: 100,
  maxExposureBps: 500,
  freshnessSeconds: 60,
  sources: [],
};
const base = {
  run: crypto.randomUUID(),
  expected: 0,
  request: crypto.randomUUID(),
};
const start = () =>
  apply(
    null,
    command.parse({ ...base, action: "open", contract }),
    "author",
    now,
    null,
  );
function act(
  s: Snapshot,
  action: string,
  user = "author",
  extra = {},
  time = now,
) {
  return apply(
    s,
    command.parse({ ...base, action, evidence: "report", ...extra }),
    user,
    time,
    check,
  );
}
const review = () => act(act(start(), "step"), "submit");
const canary = () => act(act(review(), "approve", "other"), "canary");
const sample = {
  at: new Date(now).toISOString(),
  build: "abc",
  samples: 100,
  errors: 0,
  latencyMs: 100,
  spentCents: 50,
  exposureBps: 100,
};
describe("Process assurance", () => {
  it("requires procedure and independent review", () => {
    expect(() => act(start(), "submit")).toThrow();
    expect(() => act(review(), "approve")).toThrow();
    expect(() => act(review(), "reject")).toThrow();
    expect(act(review(), "reject", "independent").stage).toBe("halted");
    expect(act(review(), "stop").stage).toBe("halted");
    expect(() => act(canary(), "complete")).toThrow();
    expect(act(act(canary(), "sample", "bot", sample), "complete").stage).toBe(
      "complete",
    );
  });
  it("refuses an unrelated check and reacts to drift", () => {
    const c = command.parse({ ...base, action: "submit", evidence: "test" });
    expect(() =>
      apply(act(start(), "step"), c, "author", now, {
        ...check,
        subject: "other",
      }),
    ).toThrow();
    expect(apply(review(), c, "author", now, check, true).stage).toBe("halted");
  });
  it.each([
    { spentCents: 101 },
    { latencyMs: 501 },
    { exposureBps: 501 },
    { errors: 2 },
  ])("trips on %o", (bad) => {
    expect(act(canary(), "sample", "bot", { ...sample, ...bad }).stage).toBe(
      "halted",
    );
  });
  it("does not reuse a signoff after a stop", () => {
    const s = act(act(canary(), "stop"), "resume");
    expect(s.reviewer).toBeUndefined();
    expect(s.step).toBe(0);
  });
  it("checks stale readings and build", () => {
    expect(() =>
      act(canary(), "sample", "bot", { ...sample, build: "other" }),
    ).toThrow();
    expect(act(canary(), "complete", "author", {}, now + 70000).stage).toBe(
      "halted",
    );
  });
});
