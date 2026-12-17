import { z } from "zod";
const id = z.string().regex(/^[A-Za-z0-9._~-]{1,128}$/);
const text = z.string().trim().min(1).max(500);
const count = z.number().int().nonnegative();
export const contract = z.strictObject({
  org: id,
  product: id,
  companyProduct: id,
  sources: z
    .array(
      z.strictObject({
        app: z.enum(["companyos", "operate", "scalar", "marketer"]),
        pin: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    )
    .max(12),
  company: id,
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  build: id,
  title: text,
  task: z.string().regex(/^urn:admetos:operate:task:[A-Za-z0-9._~-]{1,128}$/),
  scalar: z
    .string()
    .regex(/^urn:admetos:scalar:(contact|company):[A-Za-z0-9._~-]{1,128}$/)
    .optional(),
  campaign: id.optional(),
  advice: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  steps: z.array(text).min(1).max(20),
  done: text,
  budgetCents: count,
  maxErrorBps: count.max(10000),
  maxLatencyMs: count.positive(),
  maxExposureBps: count.min(1).max(1000),
  minSamples: count.positive(),
  freshnessSeconds: count.min(30).max(86400),
});
const base = { run: z.uuid(), expected: count, request: z.uuid() };
export const command = z.discriminatedUnion("action", [
  z.strictObject({ ...base, action: z.literal("open"), contract }),
  z.strictObject({
    ...base,
    action: z.enum([
      "step",
      "submit",
      "approve",
      "reject",
      "stop",
      "resume",
      "canary",
      "complete",
    ]),
    evidence: text,
  }),
  z.strictObject({
    ...base,
    action: z.literal("sample"),
    evidence: text,
    build: id,
    at: z.iso.datetime({ offset: true }),
    samples: count.positive(),
    errors: count,
    latencyMs: count,
    spentCents: count,
    exposureBps: count.max(10000),
  }),
]);
export type Command = z.infer<typeof command>;
export type Snapshot = {
  contract: z.infer<typeof contract>;
  stage: "running" | "review" | "approved" | "canary" | "halted" | "complete";
  contributors: string[];
  step: number;
  spent: number;
  opened: number;
  since: number;
  canaryAt?: number;
  reason?: string;
  reviewer?: string;
  sample?: Extract<Command, { action: "sample" }>;
};
export type Check = {
  id: string;
  subject: string;
  effect: string;
  result: string;
  created_at: string;
};
export function blocked(
  s: Snapshot,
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
export function apply(
  previous: Snapshot | null,
  c: Command,
  user: string,
  now: number,
  check: Check | null,
  drift = false,
): Snapshot {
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
  function halt(reason: string): Snapshot {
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
