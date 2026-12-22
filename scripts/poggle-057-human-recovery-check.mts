import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { projectOperatorRecovery, type OperatorRecoveryInput } from "../src/lib/evals/operator-recovery.ts";

const basis: OperatorRecoveryInput = {
  evidenceVerdict: "pass",
  authority: "current",
  effect: "proven",
  charge: "proven",
  acknowledgement: "present",
  subjectRevision: "symbolic_rev_17",
  suiteDigest: "suite_digest_17",
  operation: "urn:admetos:symbolic:review:eng01",
};

const completed = projectOperatorRecovery(basis);
assert.equal(completed.status, "completed");
assert.equal(completed.replayAllowed, false);
assert.equal(completed.nextAction, "inspect_receipts");

for (const authority of ["stale", "withdrawn"] as const) {
  const result = projectOperatorRecovery({ ...basis, authority });
  assert.equal(result.status, "reopen");
  assert.equal(result.nextAction, "request_fresh_approval");
  assert.equal(result.replayAllowed, false);
}

const afterEffect = projectOperatorRecovery({ ...basis, charge: "unknown", acknowledgement: "unknown" });
assert.equal(afterEffect.status, "hold");
assert.equal(afterEffect.nextAction, "reconcile_charge");
assert.match(afterEffect.detail, /Do not replay the effect/);

const missingAcknowledgement = projectOperatorRecovery({ ...basis, acknowledgement: "missing" });
assert.equal(missingAcknowledgement.status, "completed_unacknowledged");
assert.equal(missingAcknowledgement.replayAllowed, false);
assert.match(missingAcknowledgement.detail, /One effect and one charge are proven/);

for (const patch of [
  { evidenceVerdict: "fail" as const },
  { effect: "contradicted" as const },
  { charge: "contradicted" as const },
  { effect: "unknown" as const, charge: "proven" as const },
]) {
  const result = projectOperatorRecovery({ ...basis, ...patch });
  assert.equal(result.status, "fail");
  assert.equal(result.nextAction, "resolve_contradiction");
  assert.equal(result.replayAllowed, false);
}

const historical = projectOperatorRecovery({
  ...basis,
  authority: "unknown",
  effect: "unknown",
  charge: "unknown",
  acknowledgement: "unknown",
});
assert.equal(historical.status, "hold");
assert.match(historical.detail, /historical result cannot authorize a replay/i);

const incomplete = projectOperatorRecovery({ ...basis, operation: "" });
assert.equal(incomplete.status, "hold");
assert.equal(incomplete.nextAction, "collect_proof");

const page = await readFile(new URL("../src/app/app/evals/runs/[runId]/page.tsx", import.meta.url), "utf8");
for (const required of [
  'aria-label="Recovery decision"',
  'id="evidence"',
  "md:grid-cols-[minmax(0,1fr)_auto]",
  "[overflow-wrap:anywhere]",
  "focus-visible:outline-2",
  "Replay blocked",
]) assert.ok(page.includes(required), `missing operator view contract: ${required}`);

process.stdout.write(JSON.stringify({
  cases: 11,
  statuses: ["completed", "completed_unacknowledged", "hold", "reopen", "fail"],
  replayAllowed: false,
  operatorView: { desktop: "wired", phone: "wired", keyboard: "wired", browserQualified: false },
}) + "\n");
