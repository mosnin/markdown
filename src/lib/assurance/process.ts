import { advance, type Check, type Lifecycle } from "./lifecycle";
export { blocked, type Check } from "./lifecycle";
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
export type Snapshot = Lifecycle<z.infer<typeof contract>>;

export function apply(
  previous: Snapshot | null,
  c: Command,
  user: string,
  now: number,
  check: Check | null,
  drift = false,
): Snapshot {
  return advance(previous, c, user, now, check, drift);
}
