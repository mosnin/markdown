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
    new URL("../src/tests/fixtures/poggle-068-proof-persistence-expectations.json", import.meta.url),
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
  checkedAt: 150,
  validUntil: 200,
};

const effect: ProtectedWrite = { key: operation.effectKey, receipt: "effect-receipt", count: 1 };
const charge: ProtectedWrite = { key: operation.chargeKey, receipt: "charge-receipt", count: 1 };

class MemoryStore implements ProtectedCheckpointStore {
  envelope: ProtectedCheckpointEnvelope | null = null;
  reads = 0;
  writes = 0;

  async read(): Promise<ProtectedCheckpointEnvelope | null> {
    this.reads += 1;
    return this.envelope ? structuredClone(this.envelope) : null;
  }

  async compareAndSwap(
    _key: string,
    expectedRevision: number | null,
    checkpoint: ProtectedCheckpoint,
  ): Promise<ProtectedCheckpointEnvelope> {
    const currentRevision = this.envelope?.revision ?? null;
    assert.equal(currentRevision, expectedRevision);
    this.writes += 1;
    this.envelope = { revision: (currentRevision ?? 0) + 1, checkpoint: structuredClone(checkpoint) };
    return structuredClone(this.envelope);
  }
}

function receiver(options: { missingEffectReceiptOnce?: boolean; missingChargeReceiptOnce?: boolean } = {}) {
  const effects = new Set<string>();
  const charges = new Set<string>();
  let effectCalls = 0;
  let chargeCalls = 0;
  let acknowledgementCalls = 0;
  let obsoleteOwnerWrites = 0;

  const ports: ProtectedConsumerPorts = {
    applyEffect: async (item) => {
      effectCalls += 1;
      if (item.ownerGeneration !== operation.ownerGeneration) obsoleteOwnerWrites += 1;
      effects.add(item.effectKey);
      if (options.missingEffectReceiptOnce && effectCalls === 1) return { ...effect, receipt: "" };
      return effect;
    },
    applyCharge: async (item) => {
      chargeCalls += 1;
      if (item.ownerGeneration !== operation.ownerGeneration) obsoleteOwnerWrites += 1;
      charges.add(item.chargeKey);
      if (options.missingChargeReceiptOnce && chargeCalls === 1) return { ...charge, receipt: "" };
      return charge;
    },
    acknowledge: async () => {
      acknowledgementCalls += 1;
      return true;
    },
  };

  return {
    ports,
    metrics: () => ({
      effectCalls,
      chargeCalls,
      acknowledgementCalls,
      effectCount: effects.size,
      chargeCount: charges.size,
      obsoleteOwnerWrites,
    }),
  };
}

{
  const store = new MemoryStore();
  const target = receiver();
  const result = await consumeProtectedOperationDurably(operation, authority, target.ports, store);
  assert.equal(result.status, expectations.freshAllowedApproval);
  assert.equal(target.metrics().effectCount, expectations.effectCount);
  assert.equal(target.metrics().chargeCount, expectations.chargeCount);
  assert.equal(target.metrics().obsoleteOwnerWrites, expectations.obsoleteOwnerWrites);
}

{
  const store = new MemoryStore();
  const target = receiver({ missingEffectReceiptOnce: true });
  const first = await consumeProtectedOperationDurably(operation, authority, target.ports, store);
  assert.equal(first.status, expectations.missingEffectReceipt);
  assert.equal(store.writes, expectations.invalidEffectCheckpointWrites);
  const recovered = await consumeProtectedOperationDurably(operation, authority, target.ports, store);
  assert.equal(recovered.status, expectations.recoveryAfterEffectProofAppears);
  assert.equal(target.metrics().effectCount, expectations.effectCount);
  assert.equal(target.metrics().chargeCount, expectations.chargeCount);
  assert.equal(target.metrics().obsoleteOwnerWrites, expectations.obsoleteOwnerWrites);
}

{
  const store = new MemoryStore();
  const target = receiver({ missingChargeReceiptOnce: true });
  const first = await consumeProtectedOperationDurably(operation, authority, target.ports, store);
  assert.equal(first.status, expectations.missingChargeReceipt);
  assert.equal(store.writes, expectations.invalidChargeCheckpointWrites);
  const recovered = await consumeProtectedOperationDurably(operation, authority, target.ports, store);
  assert.equal(recovered.status, expectations.recoveryAfterChargeProofAppears);
  assert.equal(target.metrics().effectCount, expectations.effectCount);
  assert.equal(target.metrics().chargeCount, expectations.chargeCount);
  assert.equal(target.metrics().obsoleteOwnerWrites, expectations.obsoleteOwnerWrites);
}

process.stdout.write(
  JSON.stringify({
    cases: 5,
    missingProof: "held_without_poisoning_checkpoint",
    recoveredEffectProof: "completed",
    recoveredChargeProof: "completed",
    effectCount: expectations.effectCount,
    chargeCount: expectations.chargeCount,
    obsoleteOwnerWrites: expectations.obsoleteOwnerWrites,
  }) + "\n",
);
