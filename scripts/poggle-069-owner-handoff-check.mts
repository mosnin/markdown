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
    new URL("../src/tests/fixtures/poggle-069-owner-handoff-expectations.json", import.meta.url),
    "utf8",
  ),
).expected;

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

function authority(operation: ProtectedOperation, observedAt: number): ProtectedAuthority {
  return {
    continuity: "current",
    reviewer: "fresh",
    grant: "active",
    grantVersion: operation.grantVersion,
    ownerGeneration: operation.ownerGeneration,
    observedAt,
    checkedAt: observedAt + 10,
    validUntil: observedAt + 100,
  };
}

class MemoryStore implements ProtectedCheckpointStore {
  records = new Map<string, ProtectedCheckpointEnvelope>();

  async read(key: string): Promise<ProtectedCheckpointEnvelope | null> {
    const value = this.records.get(key);
    return value ? structuredClone(value) : null;
  }

  async compareAndSwap(
    key: string,
    expectedRevision: number | null,
    checkpoint: ProtectedCheckpoint,
  ): Promise<ProtectedCheckpointEnvelope> {
    const current = this.records.get(key);
    assert.equal(current?.revision ?? null, expectedRevision);
    const value = { revision: (current?.revision ?? 0) + 1, checkpoint: structuredClone(checkpoint) };
    this.records.set(key, value);
    return structuredClone(value);
  }
}

const effect: ProtectedWrite = { key: original.effectKey, receipt: "effect-receipt", count: 1 };
const charge: ProtectedWrite = { key: original.chargeKey, receipt: "charge-receipt", count: 1 };
const effects = new Set<string>();
const charges = new Set<string>();
let loseOriginalChargeReply = true;
let obsoleteOwnerWrites = 0;

const ports: ProtectedConsumerPorts = {
  applyEffect: async (operation) => {
    if (![original.ownerGeneration, replacement.ownerGeneration].includes(operation.ownerGeneration)) {
      obsoleteOwnerWrites += 1;
    }
    effects.add(operation.effectKey);
    return effect;
  },
  applyCharge: async (operation) => {
    if (![original.ownerGeneration, replacement.ownerGeneration].includes(operation.ownerGeneration)) {
      obsoleteOwnerWrites += 1;
    }
    charges.add(operation.chargeKey);
    if (operation.ownerGeneration === original.ownerGeneration && loseOriginalChargeReply) {
      loseOriginalChargeReply = false;
      throw new Error("lost reply after original charge");
    }
    return charge;
  },
  acknowledge: async () => true,
};

const store = new MemoryStore();
const interrupted = await consumeProtectedOperationDurably(original, authority(original, 100), ports, store);
assert.equal(interrupted.status, expectations.interruptedOriginal);

const staleReplacement = await consumeProtectedOperationDurably(
  replacement,
  { ...authority(replacement, 300), reviewer: "stale" },
  ports,
  store,
);
assert.equal(staleReplacement.status, expectations.staleReplacement);
assert.equal(store.records.size, expectations.checkpointGenerationsBeforeFreshRecovery);

const recovered = await consumeProtectedOperationDurably(replacement, authority(replacement, 300), ports, store);
assert.equal(recovered.status, expectations.freshReplacementRecovery);
assert.equal(effects.size, expectations.effectCount);
assert.equal(charges.size, expectations.chargeCount);
assert.equal(obsoleteOwnerWrites, expectations.obsoleteOwnerWrites);
assert.equal(store.records.size, expectations.checkpointGenerations);

process.stdout.write(
  JSON.stringify({
    cases: 3,
    original: interrupted.status,
    staleReplacement: staleReplacement.status,
    replacement: recovered.status,
    effectCount: effects.size,
    chargeCount: charges.size,
    obsoleteOwnerWrites,
    checkpointGenerations: store.records.size,
  }) + "\n",
);
