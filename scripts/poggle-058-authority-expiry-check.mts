import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  consumeProtectedOperation,
  type ProtectedAuthority,
  type ProtectedOperation,
} from "../src/lib/evals/protected-consumer.ts";

const expected = JSON.parse(
  await readFile(
    new URL("../src/tests/fixtures/poggle-058-authority-expiry-expectations.json", import.meta.url),
    "utf8",
  ),
);

const original: ProtectedOperation = {
  operationId: "urn:admetos:symbolic:review:eng01",
  subjectRevision: "symbolic_rev_17",
  grantVersion: 3,
  ownerGeneration: "owner_original_1",
  effectKey: "effect:eng01:025",
  chargeKey: "charge:eng01:025",
};
const replacement: ProtectedOperation = {
  ...original,
  grantVersion: 4,
  ownerGeneration: "owner_replacement_1",
};
const authority: ProtectedAuthority = {
  continuity: "current",
  reviewer: "fresh",
  grant: "active",
  grantVersion: original.grantVersion,
  ownerGeneration: original.ownerGeneration,
  observedAt: 100,
  checkedAt: 150,
  validUntil: 200,
};

function receiver(options: { interruptOnceAfterEffect?: boolean } = {}) {
  const effects = new Map<string, string>();
  const charges = new Map<string, string>();
  let interrupted = false;
  let obsoleteOwnerWrites = 0;
  const allowedOwners = new Set([original.ownerGeneration, replacement.ownerGeneration]);
  const api = {
    applyEffect: async (item: ProtectedOperation) => {
      if (!allowedOwners.has(item.ownerGeneration)) obsoleteOwnerWrites += 1;
      if (!effects.has(item.effectKey)) effects.set(item.effectKey, `effect-receipt:${item.effectKey}`);
      if (options.interruptOnceAfterEffect && !interrupted) {
        interrupted = true;
        throw new Error("lost reply after effect");
      }
      return { key: item.effectKey, receipt: effects.get(item.effectKey)!, count: effects.size };
    },
    applyCharge: async (item: ProtectedOperation) => {
      if (!allowedOwners.has(item.ownerGeneration)) obsoleteOwnerWrites += 1;
      if (!charges.has(item.chargeKey)) charges.set(item.chargeKey, `charge-receipt:${item.chargeKey}`);
      return { key: item.chargeKey, receipt: charges.get(item.chargeKey)!, count: charges.size };
    },
    acknowledge: async () => true,
  };
  return { api, effects, charges, obsoleteOwnerWrites: () => obsoleteOwnerWrites };
}

{
  const fixture = receiver();
  const result = await consumeProtectedOperation(original, authority, fixture.api);
  assert.equal(result.status, expected.freshAllowed);
  assert.equal(fixture.effects.size, expected.effectCount);
  assert.equal(fixture.charges.size, expected.chargeCount);
  assert.equal(fixture.obsoleteOwnerWrites(), expected.obsoleteOwnerWrites);
}

for (const patch of [
  { checkedAt: authority.validUntil, expected: expected.expiredAtBoundary },
  { observedAt: authority.checkedAt + 1, expected: expected.futureObservation },
  { checkedAt: Number.NaN, expected: expected.invalidClock },
] as const) {
  const fixture = receiver();
  const result = await consumeProtectedOperation(original, { ...authority, ...patch }, fixture.api);
  assert.equal(result.status, patch.expected);
  assert.equal(fixture.effects.size, 0);
  assert.equal(fixture.charges.size, 0);
  assert.equal(fixture.obsoleteOwnerWrites(), expected.obsoleteOwnerWrites);
}

{
  const fixture = receiver({ interruptOnceAfterEffect: true });
  const interrupted = await consumeProtectedOperation(original, authority, fixture.api);
  assert.equal(interrupted.status, expected.interruptedAfterEffect);
  assert.equal(fixture.effects.size, expected.effectCount);
  assert.equal(fixture.charges.size, 0);

  const expired = await consumeProtectedOperation(
    original,
    { ...authority, checkedAt: authority.validUntil },
    fixture.api,
  );
  assert.equal(expired.status, expected.expiredRecovery);
  assert.equal(fixture.effects.size, expected.effectCount);
  assert.equal(fixture.charges.size, 0);

  const recovered = await consumeProtectedOperation(
    replacement,
    {
      ...authority,
      grantVersion: replacement.grantVersion,
      ownerGeneration: replacement.ownerGeneration,
      observedAt: 210,
      checkedAt: 220,
      validUntil: 300,
    },
    fixture.api,
  );
  assert.equal(recovered.status, expected.freshReplacementRecovery);
  assert.equal(fixture.effects.size, expected.effectCount);
  assert.equal(fixture.charges.size, expected.chargeCount);
  assert.equal(fixture.obsoleteOwnerWrites(), expected.obsoleteOwnerWrites);
}

process.stdout.write(
  `${JSON.stringify({
    cases: 7,
    protectedConsumerClock: "pass",
    interruptedRecovery: "pass",
    effectCount: expected.effectCount,
    chargeCount: expected.chargeCount,
    obsoleteOwnerWrites: expected.obsoleteOwnerWrites,
  })}\n`,
);
