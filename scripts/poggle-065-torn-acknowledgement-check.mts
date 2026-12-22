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
    new URL("../src/tests/fixtures/poggle-065-torn-acknowledgement-expectations.json", import.meta.url),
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

function checkpoint(acknowledgement: ProtectedCheckpoint["acknowledgement"]): ProtectedCheckpoint {
  return {
    schemaVersion: 1,
    operation: { ...operation },
    effect,
    acknowledgement,
  };
}

class MemoryStore implements ProtectedCheckpointStore {
  record: ProtectedCheckpointEnvelope | null;

  constructor(record: ProtectedCheckpointEnvelope | null) {
    this.record = record;
  }

  async read(): Promise<ProtectedCheckpointEnvelope | null> {
    return this.record ? structuredClone(this.record) : null;
  }

  async compareAndSwap(
    _key: string,
    expectedRevision: number | null,
    next: ProtectedCheckpoint,
  ): Promise<ProtectedCheckpointEnvelope> {
    assert.equal(this.record?.revision ?? null, expectedRevision);
    this.record = { revision: (expectedRevision ?? 0) + 1, checkpoint: structuredClone(next) };
    return structuredClone(this.record);
  }
}

function receiver() {
  const calls = { effectCalls: 0, chargeCalls: 0, acknowledgementCalls: 0, obsoleteOwnerWrites: 0 };
  const ports: ProtectedConsumerPorts = {
    applyEffect: async (item) => {
      calls.effectCalls += 1;
      if (item.ownerGeneration !== operation.ownerGeneration) calls.obsoleteOwnerWrites += 1;
      return effect;
    },
    applyCharge: async (item) => {
      calls.chargeCalls += 1;
      if (item.ownerGeneration !== operation.ownerGeneration) calls.obsoleteOwnerWrites += 1;
      return charge;
    },
    acknowledge: async () => {
      calls.acknowledgementCalls += 1;
      return true;
    },
  };
  return { ports, metrics: () => ({ ...calls }) };
}

async function runCase(
  acknowledgement: ProtectedCheckpoint["acknowledgement"],
  expected: Record<string, unknown>,
) {
  const store = new MemoryStore({ revision: 1, checkpoint: checkpoint(acknowledgement) });
  const target = receiver();
  const result = await consumeProtectedOperationDurably(operation, authority, target.ports, store);
  assert.deepEqual({ status: result.status, ...target.metrics() }, expected);
}

await runCase("present", expectations.presentWithoutCharge);
await runCase("missing", expectations.missingWithoutCharge);
await runCase("pending", expectations.pendingWithEffect);

process.stdout.write(
  JSON.stringify({
    cases: 3,
    tornPresent: "failed_closed_before_writes",
    tornMissing: "failed_closed_before_writes",
    pendingEffect: "recovered_charge_and_acknowledgement",
  }) + "\n",
);
