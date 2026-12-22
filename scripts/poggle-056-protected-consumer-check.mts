import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { reconcileEng01Evidence, type Eng01ExpectedRecord, type Eng01Observation } from "../src/lib/evals/eng01-evidence.ts";
import { consumeProtectedOperation, type ProtectedAuthority, type ProtectedOperation } from "../src/lib/evals/protected-consumer.ts";

const frozen = JSON.parse(
  await readFile(new URL("../src/tests/fixtures/poggle-eng01-056-expectations.json", import.meta.url), "utf8"),
);
const expected = frozen.expected;

const operation: ProtectedOperation = {
  operationId: frozen.operation,
  subjectRevision: frozen.subjectRevision,
  grantVersion: frozen.grantVersion,
  ownerGeneration: frozen.ownerGeneration,
  effectKey: "effect:eng01",
  chargeKey: "charge:eng01",
};
const authority: ProtectedAuthority = {
  continuity: "current",
  reviewer: "fresh",
  grant: "active",
  grantVersion: operation.grantVersion,
  ownerGeneration: operation.ownerGeneration,
  observedAt: 100,
  checkedAt: 150,
  validUntil: 200,
};

function ports(options: { interruptAfterEffect?: boolean; acknowledge?: boolean } = {}) {
  const effects = new Map<string, string>();
  const charges = new Map<string, string>();
  let interrupted = false;
  let obsoleteOwnerWrites = 0;
  const api = {
    applyEffect: async (item: ProtectedOperation) => {
      if (item.ownerGeneration !== operation.ownerGeneration) obsoleteOwnerWrites += 1;
      if (!effects.has(item.effectKey)) effects.set(item.effectKey, "effect-receipt");
      if (options.interruptAfterEffect && !interrupted) {
        interrupted = true;
        throw new Error("lost reply after effect");
      }
      return { key: item.effectKey, receipt: effects.get(item.effectKey)!, count: effects.size };
    },
    applyCharge: async (item: ProtectedOperation) => {
      if (item.ownerGeneration !== operation.ownerGeneration) obsoleteOwnerWrites += 1;
      if (!charges.has(item.chargeKey)) charges.set(item.chargeKey, "charge-receipt");
      return { key: item.chargeKey, receipt: charges.get(item.chargeKey)!, count: charges.size };
    },
    acknowledge: async () => options.acknowledge !== false,
  };
  return { api, effects, charges, obsoleteOwnerWrites: () => obsoleteOwnerWrites };
}

{
  const fixture = ports();
  const result = await consumeProtectedOperation(operation, authority, fixture.api);
  assert.equal(result.status, expected.freshAllowedApproval);
  assert.equal(fixture.effects.size, expected.effectCount);
  assert.equal(fixture.charges.size, expected.chargeCount);
}

for (const [patch, status] of [
  [{ reviewer: "stale" }, expected.staleReviewer],
  [{ grant: "withdrawn" }, expected.withdrawnGrant],
  [{ ownerGeneration: "owner_obsolete" }, expected.obsoleteOwner],
] as const) {
  const fixture = ports();
  const result = await consumeProtectedOperation(operation, { ...authority, ...patch } as ProtectedAuthority, fixture.api);
  assert.equal(result.status, status);
  assert.equal(fixture.effects.size, 0);
  assert.equal(fixture.charges.size, 0);
  assert.equal(fixture.obsoleteOwnerWrites(), expected.obsoleteOwnerWrites);
}

{
  const fixture = ports({ interruptAfterEffect: true });
  const first = await consumeProtectedOperation(operation, authority, fixture.api);
  assert.equal(first.status, expected.interruptionAfterEffectFirstAttempt);
  const recovered = await consumeProtectedOperation(operation, authority, fixture.api);
  assert.equal(recovered.status, expected.interruptionAfterEffectRecovery);
  assert.equal(fixture.effects.size, expected.effectCount);
  assert.equal(fixture.charges.size, expected.chargeCount);
}

{
  const fixture = ports({ acknowledge: false });
  const result = await consumeProtectedOperation(operation, authority, fixture.api);
  assert.equal(result.status, expected.missingAcknowledgementWithProvenDelivery);
  assert.equal(fixture.effects.size, expected.effectCount);
  assert.equal(fixture.charges.size, expected.chargeCount);
}

{
  const fixture = ports();
  const results = await Promise.all([
    consumeProtectedOperation(operation, authority, fixture.api),
    consumeProtectedOperation(operation, authority, fixture.api),
  ]);
  assert.deepEqual(results.map((result) => result.status), ["completed", "completed"]);
  assert.equal(fixture.effects.size, expected.effectCount);
  assert.equal(fixture.charges.size, expected.chargeCount);
}

const records: Eng01ExpectedRecord[] = ["025-a", "025-b", "025-c"].map((recordId, index) => ({
  recordId,
  operation: frozen.operation,
  subjectRevision: frozen.subjectRevision,
  nativeRevision: `symbolic_native_${25 + index}`,
  grantVersion: frozen.grantVersion,
  ownerGeneration: frozen.ownerGeneration,
  receipt: `receipt_${recordId}`,
  effectId: `effect_${recordId}`,
  chargeId: `charge_${recordId}`,
}));
const observations: Eng01Observation[] = records.flatMap((record) =>
  (["ui", "api", "mcp"] as const).map((surface) => ({
    ...record,
    surface,
    effectCount: 1,
    chargeCount: 1,
    acknowledged: !(record.recordId === "025-c" && surface === "mcp"),
  })),
);

const pass = reconcileEng01Evidence(records, observations, { due: expected.due, graded: expected.graded });
assert.equal(pass.verdict, "pass");
assert.equal(pass.coverage.ungraded, expected.ungraded);
assert.equal(pass.coverage.coverageBasisPoints, expected.coverageBasisPoints);
assert.equal(pass.diagnostics.length, 1);

const missing = reconcileEng01Evidence(records, observations.filter((row) => !(row.recordId === "025-a" && row.surface === "ui")), {
  due: expected.due,
  graded: expected.graded,
});
assert.equal(missing.verdict, expected.missingMandatoryProof);

const contradiction = observations.map((row) =>
  row.recordId === "025-b" && row.surface === "api" ? { ...row, chargeId: "charge_contradiction" } : row,
);
assert.equal(
  reconcileEng01Evidence(records, contradiction, { due: expected.due, graded: expected.graded }).verdict,
  expected.contradictedRecord,
);

const conflictingDuplicate = [...observations, { ...observations[0], receipt: "receipt_conflict" }];
assert.equal(
  reconcileEng01Evidence(records, conflictingDuplicate, { due: expected.due, graded: expected.graded }).verdict,
  expected.contradictedRecord,
);

process.stdout.write(
  JSON.stringify({
    cases: 12,
    protectedOperation: "pass",
    evidenceReconciliation: "pass",
    effectCount: expected.effectCount,
    chargeCount: expected.chargeCount,
    obsoleteOwnerWrites: expected.obsoleteOwnerWrites,
    coverage: pass.coverage,
    acknowledgementDiagnostics: pass.diagnostics.length,
  }) + "\n",
);
