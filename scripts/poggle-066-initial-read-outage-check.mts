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
    new URL("../src/tests/fixtures/poggle-066-initial-read-outage-expectations.json", import.meta.url),
    "utf8",
  ),
);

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

function completedCheckpoint(): ProtectedCheckpoint {
  return {
    schemaVersion: 1,
    operation: { ...operation },
    effect,
    charge,
    acknowledgement: "present",
  };
}

class InitialReadOutageStore implements ProtectedCheckpointStore {
  record: ProtectedCheckpointEnvelope | null;
  private unavailable = true;

  constructor(record: ProtectedCheckpointEnvelope | null) {
    this.record = record;
  }

  async read(): Promise<ProtectedCheckpointEnvelope | null> {
    if (this.unavailable) {
      this.unavailable = false;
      throw new Error("checkpoint store unavailable");
    }
    return this.record ? structuredClone(this.record) : null;
  }

  async compareAndSwap(
    _key: string,
    expectedRevision: number | null,
    checkpoint: ProtectedCheckpoint,
  ): Promise<ProtectedCheckpointEnvelope> {
    assert.equal(this.record?.revision ?? null, expectedRevision);
    this.record = { revision: (expectedRevision ?? 0) + 1, checkpoint: structuredClone(checkpoint) };
    return structuredClone(this.record);
  }
}

function receiver() {
  const calls = { effectCalls: 0, chargeCalls: 0, acknowledgementCalls: 0, obsoleteOwnerWrites: 0 };
  const effects = new Map<string, ProtectedWrite>();
  const charges = new Map<string, ProtectedWrite>();
  const ports: ProtectedConsumerPorts = {
    applyEffect: async (item) => {
      calls.effectCalls += 1;
      if (item.ownerGeneration !== operation.ownerGeneration) calls.obsoleteOwnerWrites += 1;
      effects.set(item.effectKey, effect);
      return effect;
    },
    applyCharge: async (item) => {
      calls.chargeCalls += 1;
      if (item.ownerGeneration !== operation.ownerGeneration) calls.obsoleteOwnerWrites += 1;
      charges.set(item.chargeKey, charge);
      return charge;
    },
    acknowledge: async () => {
      calls.acknowledgementCalls += 1;
      return true;
    },
  };
  return { ports, metrics: () => ({ ...calls }), effects, charges };
}

const freshStore = new InitialReadOutageStore(null);
const freshTarget = receiver();
const freshOutage = await consumeProtectedOperationDurably(operation, authority, freshTarget.ports, freshStore);
assert.deepEqual({ status: freshOutage.status, ...freshTarget.metrics() }, expectations.freshOutage);
const freshRetry = await consumeProtectedOperationDurably(operation, authority, freshTarget.ports, freshStore);
assert.deepEqual({ status: freshRetry.status, ...freshTarget.metrics() }, expectations.freshRetry);
assert.equal(freshTarget.effects.size, 1);
assert.equal(freshTarget.charges.size, 1);

const completedStore = new InitialReadOutageStore({ revision: 4, checkpoint: completedCheckpoint() });
const completedTarget = receiver();
const completedOutage = await consumeProtectedOperationDurably(operation, authority, completedTarget.ports, completedStore);
assert.deepEqual({ status: completedOutage.status, ...completedTarget.metrics() }, expectations.completedOutage);
const completedRetry = await consumeProtectedOperationDurably(operation, authority, completedTarget.ports, completedStore);
assert.deepEqual({ status: completedRetry.status, ...completedTarget.metrics() }, expectations.completedRetry);

process.stdout.write(
  JSON.stringify({
    cases: 4,
    initialReadOutage: "interrupted_before_writes",
    freshRetry: "one_effect_one_charge",
    completedRetry: "used_durable_proof_without_resubmit",
    effectCount: freshTarget.effects.size,
    chargeCount: freshTarget.charges.size,
    obsoleteOwnerWrites: freshTarget.metrics().obsoleteOwnerWrites,
  }) + "\n",
);
