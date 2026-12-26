// Shared decision engine. Each host validates its own reference, evidence
// and measurement provenance before a transition. No network or persistence.
export interface Procedure {
  task: string;
  build: string;
  steps: string[];
  budgetCents: number;
  maxErrorBps: number;
  maxLatencyMs: number;
  maxExposureBps: number;
  minSamples: number;
  freshnessSeconds: number;
}
type Base = { run: string; expected: number; request: string };
export type Reading = Base & {
  action: "sample"; evidence: string; build: string; at: string;
  samples: number; errors: number; latencyMs: number; spentCents: number; exposureBps: number;
};
export type Transition<C extends Procedure> =
  | (Base & { action: "open"; contract: C })
  | (Base & { action: "step" | "submit" | "approve" | "reject" | "stop" | "resume" | "canary" | "complete"; evidence: string })
  | Reading;
export type Lifecycle<C extends Procedure> = {
  contract: C;
  stage: "running" | "review" | "approved" | "canary" | "halted" | "complete";
  contributors: string[];
  step: number;
  spent: number;
  opened: number;
  since: number;
  canaryAt?: number;
  reason?: string;
  reviewer?: string;
  sample?: Reading;
};
export type Check = {
  id: string;
  subject: string;
  effect: string;
  result: string;
  created_at: string;
};
export function blocked(
  s: Lifecycle<Procedure>,
  now: number,
  check: Check | null,
  drift: boolean,
) {
  if (s.stage === "complete") return;
  if (drift) return "Context changed. Check the recorded assumptions.";
  if (s.stage === "halted") return s.reason;
  if (s.stage === "running") return;
  if (
    !check ||
    check.subject !== s.contract.task ||
    check.effect !== "record_exists" ||
    check.result !== "verified" ||
    Date.parse(check.created_at) < s.since ||
    Date.parse(check.created_at) > now ||
    now - Date.parse(check.created_at) > s.contract.freshnessSeconds * 1000 ||
    !Number.isFinite(Date.parse(check.created_at))
  )
    return "Verify the linked Operate task for this run.";
  if (
    s.stage === "canary" &&
    now - (s.sample ? Date.parse(s.sample.at) : (s.canaryAt ?? s.since)) >
      s.contract.freshnessSeconds * 1000
  )
    return "Canary readings expired. Stop the rollout.";
}
export function advance<C extends Procedure>(
  previous: Lifecycle<C> | null,
  c: Transition<C>,
  user: string,
  now: number,
  check: Check | null,
  drift = false,
): Lifecycle<C> {
  if (c.action === "open" && !previous && c.expected === 0)
    return {
      contract: c.contract,
      stage: "running",
      contributors: [user],
      step: 0,
      spent: 0,
      opened: now,
      since: now,
    };
  if (!previous || c.action === "open" || previous.stage === "complete")
    throw Error("Invalid transition");
  const s = structuredClone(previous),
    p = s.contract;
  function halt(reason: string): Lifecycle<C> {
    return { ...s, stage: "halted", reason, reviewer: undefined };
  }
  if (c.action === "stop") return halt(c.evidence);
  if (c.action === "reject") {
    if (s.stage !== "review" || s.contributors.includes(user))
      throw Error("Independent reviewer required");
    return halt(c.evidence);
  }
  if (s.stage === "halted") {
    if (c.action !== "resume" || drift || s.spent > p.budgetCents)
      throw Error("Resolve the hold first");
    return {
      contract: p,
      stage: "running",
      contributors: [...new Set([...s.contributors, user])],
      step: 0,
      spent: s.spent,
      opened: s.opened,
      since: now,
    };
  }
  const hold = blocked(s, now, check, drift);
  if (hold) return halt(hold);
  if (c.action === "sample") {
    const at = Date.parse(c.at);
    if (
      c.build !== p.build ||
      c.errors > c.samples ||
      at < (s.canaryAt ?? s.since) ||
      at > now ||
      now - at > p.freshnessSeconds * 1000 ||
      (s.sample && at <= Date.parse(s.sample.at)) ||
      c.spentCents < s.spent
    )
      throw Error("Invalid telemetry");
    s.spent = c.spentCents;
    s.sample = c;
    if (s.spent > p.budgetCents) return halt("Budget exceeded");
    if (c.errors * 10000 > p.maxErrorBps * c.samples)
      return halt("Error limit exceeded");
    if (c.latencyMs > p.maxLatencyMs) return halt("Latency limit exceeded");
    if (c.exposureBps > (s.stage === "canary" ? p.maxExposureBps : 0))
      return halt("Exposure limit exceeded");
    return s;
  }
  if (s.stage === "running") {
    if (!s.contributors.includes(user)) s.contributors.push(user);
    if (c.action === "step" && s.step < p.steps.length) {
      s.step++;
      return s;
    }
    if (c.action === "submit" && s.step === p.steps.length) {
      s.stage = "review";
      const missing = blocked(s, now, check, drift);
      if (missing) throw Error(missing);
      return s;
    }
  }
  if (
    c.action === "approve" &&
    s.stage === "review" &&
    !s.contributors.includes(user)
  )
    return { ...s, stage: "approved", reviewer: user };
  if (c.action === "canary" && s.stage === "approved")
    return { ...s, stage: "canary", canaryAt: now, sample: undefined };
  if (
    c.action === "complete" &&
    s.stage === "canary" &&
    s.sample &&
    s.sample.exposureBps > 0 &&
    s.sample.samples >= p.minSamples
  )
    return { ...s, stage: "complete" };
  throw Error(
    "Transition blocked. Check the procedure, reviewer and sample size.",
  );
}
