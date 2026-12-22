import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  consumeProtectedOperationDurably,
  type ProtectedCheckpoint,
  type ProtectedCheckpointEnvelope,
  type ProtectedCheckpointStore,
} from "../src/lib/evals/durable-protected-consumer.ts";
import type {
  ProtectedAuthority,
  ProtectedConsumerPorts,
  ProtectedOperation,
  ProtectedWrite,
} from "../src/lib/evals/protected-consumer.ts";

const expectations = JSON.parse(
  await readFile(
    new URL("../src/tests/fixtures/poggle-070-legacy-checkpoint-expectations.json", import.meta.url),
    "utf8",
  ),
).expected;

const operation: ProtectedOperation = {
  operationId: "urn:admetos:symbolic:review:eng01",
  subjectRevision: "symbolic_rev_17",
  grantVersion: 4,
  ownerGeneration: "owner_replacement_1",
  effectKey: "effect:eng01:025",
  chargeKey: "charge:eng01:025",
};

const authority: ProtectedAuthority = {
  continuity: "current",
  reviewer: "fresh",
  grant: "active",
  grantVersion: operation.grantVersion,
  ownerGeneration: operation.ownerGeneration,
  observedAt: 100,
  checkedAt: 110,
  validUntil: 200,
};

const effect: ProtectedWrite = { key: operation.effectKey, receipt: "effect-receipt", count: 1 };
const charge: ProtectedWrite = { key: operation.chargeKey, receipt: "charge-receipt", count: 1 };

class MemoryStore implements ProtectedCheckpointStore {
  writes = 0;
  envelope: ProtectedCheckpointEnvelope | null;

  constructor(envelope: ProtectedCheckpointEnvelope | null) {
    this.envelope = envelope;
  }

  async read(): Promise<ProtectedCheckpointEnvelope | null> {
    return this.envelope ? structuredClone(this.envelope) : null;
  }

  async compareAndSwap(
    _key: string,
    expectedRevision: number | null,
    checkpoint: ProtectedCheckpoint,
  ): Promise<ProtectedCheckpointEnvelope> {
    assert.equal(this.envelope?.revision ?? null, expectedRevision);
    this.writes += 1;
    this.envelope = { revision: (expectedRevision ?? 0) + 1, checkpoint: structuredClone(checkpoint) };
    return structuredClone(this.envelope);
  }
}

function receiver(initial: { effect?: boolean; charge?: boolean } = {}) {
  const effects = new Set<string>(initial.effect ? [operation.effectKey] : []);
  const charges = new Set<string>(initial.charge ? [operation.chargeKey] : []);
  const calls = { effect: 0, charge: 0, acknowledgement: 0, obsoleteOwnerWrites: 0 };

  const ports: ProtectedConsumerPorts = {
    applyEffect: async (item) => {
      calls.effect += 1;
      if (item.ownerGeneration !== operation.ownerGeneration) calls.obsoleteOwnerWrites += 1;
      effects.add(item.effectKey);
      return effect;
    },
    applyCharge: async (item) => {
      calls.charge += 1;
      if (item.ownerGeneration !== operation.ownerGeneration) calls.obsoleteOwnerWrites += 1;
      charges.add(item.chargeKey);
      return charge;
    },
    acknowledge: async () => {
      calls.acknowledgement += 1;
      return true;
    },
  };

  return { ports, effects, charges, calls };
}

function legacyCheckpoint(parts: Partial<ProtectedCheckpoint>): ProtectedCheckpoint {
  return {
    schemaVersion: 1,
    operation: { ...operation },
    acknowledgement: "pending",
    ...parts,
  };
}

const legacyEffectStore = new MemoryStore({
  revision: 1,
  checkpoint: legacyCheckpoint({ effect: { ...effect, receipt: "" } }),
});
const legacyEffectTarget = receiver({ effect: true });
const legacyEffectResult = await consumeProtectedOperationDurably(
  operation,
  authority,
  legacyEffectTarget.ports,
  legacyEffectStore,
);
assert.equal(legacyEffectResult.status, expectations.legacyEffectRecovery);
assert.equal(legacyEffectTarget.effects.size, expectations.effectCount);
assert.equal(legacyEffectTarget.charges.size, expectations.chargeCount);
assert.equal(legacyEffectTarget.calls.obsoleteOwnerWrites, expectations.obsoleteOwnerWrites);
assert.equal(legacyEffectStore.envelope?.revision, expectations.legacyEffectRevision);
assert.equal(legacyEffectStore.envelope?.checkpoint.effect?.receipt, effect.receipt);

const staleStore = new MemoryStore({
  revision: 1,
  checkpoint: legacyCheckpoint({ effect: { ...effect, receipt: "" } }),
});
const staleTarget = receiver({ effect: true });
const stale = await consumeProtectedOperationDurably(
  operation,
  { ...authority, reviewer: "stale" },
  staleTarget.ports,
  staleStore,
);
assert.equal(stale.status, expectations.staleAuthority);
assert.equal(staleStore.writes, expectations.staleWrites);
assert.deepEqual(staleTarget.calls, { effect: 0, charge: 0, acknowledgement: 0, obsoleteOwnerWrites: 0 });

const contradictedStore = new MemoryStore({
  revision: 1,
  checkpoint: legacyCheckpoint({ effect: { ...effect, key: "effect:contradiction" } }),
});
const contradictedTarget = receiver();
const contradicted = await consumeProtectedOperationDurably(
  operation,
  authority,
  contradictedTarget.ports,
  contradictedStore,
);
assert.equal(contradicted.status, expectations.contradictedCheckpoint);
assert.equal(contradictedStore.writes, expectations.contradictedWrites);
assert.deepEqual(contradictedTarget.calls, { effect: 0, charge: 0, acknowledgement: 0, obsoleteOwnerWrites: 0 });

const legacyChargeStore = new MemoryStore({
  revision: 1,
  checkpoint: legacyCheckpoint({
    effect,
    charge: { ...charge, receipt: "" },
    acknowledgement: "missing",
  }),
});
const legacyChargeTarget = receiver({ effect: true, charge: true });
const legacyChargeResult = await consumeProtectedOperationDurably(
  operation,
  authority,
  legacyChargeTarget.ports,
  legacyChargeStore,
);
assert.equal(legacyChargeResult.status, expectations.legacyChargeRecovery);
assert.equal(legacyChargeTarget.effects.size, expectations.effectCount);
assert.equal(legacyChargeTarget.charges.size, expectations.chargeCount);
assert.equal(legacyChargeTarget.calls.effect, 0);
assert.equal(legacyChargeTarget.calls.obsoleteOwnerWrites, expectations.obsoleteOwnerWrites);
assert.equal(legacyChargeStore.envelope?.revision, expectations.legacyChargeRevision);
assert.equal(legacyChargeStore.envelope?.checkpoint.charge?.receipt, charge.receipt);

process.stdout.write(
  JSON.stringify({
    cases: 4,
    legacyEffect: legacyEffectResult.status,
    staleAuthority: stale.status,
    contradiction: contradicted.status,
    legacyCharge: legacyChargeResult.status,
    effectCount: legacyEffectTarget.effects.size,
    chargeCount: legacyEffectTarget.charges.size,
    obsoleteOwnerWrites:
      legacyEffectTarget.calls.obsoleteOwnerWrites + legacyChargeTarget.calls.obsoleteOwnerWrites,
  }) + "\n",
);
