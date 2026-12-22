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
    new URL("../src/tests/fixtures/poggle-061-checkpoint-envelope-expectations.json", import.meta.url),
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

function emptyCheckpoint(): ProtectedCheckpoint {
  return { schemaVersion: 1, operation: { ...operation }, acknowledgement: "pending" };
}

function completedCheckpoint(): ProtectedCheckpoint {
  return {
    ...emptyCheckpoint(),
    effect,
    charge,
    acknowledgement: "present",
  };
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
  return {
    ports,
    metrics: () => ({
      ...calls,
      effectCount: effects.size,
      chargeCount: charges.size,
    }),
  };
}

class RegressedResponseStore implements ProtectedCheckpointStore {
  record: ProtectedCheckpointEnvelope | null = null;

  async read(): Promise<ProtectedCheckpointEnvelope | null> {
    return this.record ? structuredClone(this.record) : null;
  }

  async compareAndSwap(
    _key: string,
    expectedRevision: number | null,
    _next: ProtectedCheckpoint,
  ): Promise<ProtectedCheckpointEnvelope> {
    const revision = (expectedRevision ?? 0) + 1;
    this.record = { revision, checkpoint: emptyCheckpoint() };
    return structuredClone(this.record);
  }
}

class LostReplyStore implements ProtectedCheckpointStore {
  record: ProtectedCheckpointEnvelope | null = null;
  private loseReply = true;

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
    if (this.loseReply) {
      this.loseReply = false;
      throw new Error("lost compare and swap reply");
    }
    return structuredClone(this.record);
  }
}

class ReusedRevisionStore implements ProtectedCheckpointStore {
  record: ProtectedCheckpointEnvelope = { revision: 1, checkpoint: emptyCheckpoint() };

  async read(): Promise<ProtectedCheckpointEnvelope> {
    return structuredClone(this.record);
  }

  async compareAndSwap(
    _key: string,
    _expectedRevision: number | null,
    next: ProtectedCheckpoint,
  ): Promise<ProtectedCheckpointEnvelope> {
    this.record = { revision: 1, checkpoint: structuredClone(next) };
    return structuredClone(this.record);
  }
}

const regressedStore = new RegressedResponseStore();
const regressedReceiver = receiver();
const regressed = await consumeProtectedOperationDurably(operation, authority, regressedReceiver.ports, regressedStore);
assert.deepEqual(
  {
    status: regressed.status,
    ...regressedReceiver.metrics(),
    durableEffect: Boolean(regressedStore.record?.checkpoint.effect),
    durableCharge: Boolean(regressedStore.record?.checkpoint.charge),
  },
  expectations.regressedSuccessfulResponse,
);

const lostReplyStore = new LostReplyStore();
const lostReplyReceiver = receiver();
const lostReply = await consumeProtectedOperationDurably(operation, authority, lostReplyReceiver.ports, lostReplyStore);
assert.deepEqual(
  {
    status: lostReply.status,
    ...lostReplyReceiver.metrics(),
    durableAcknowledgement: lostReplyStore.record?.checkpoint.acknowledgement,
  },
  expectations.lostCompareAndSwapReply,
);

const invalidRevisionStore: ProtectedCheckpointStore = {
  read: async () => ({ revision: -1, checkpoint: completedCheckpoint() }),
  compareAndSwap: async () => {
    throw new Error("must not write an invalid starting envelope");
  },
};
const invalidRevisionReceiver = receiver();
const invalidRevision = await consumeProtectedOperationDurably(
  operation,
  authority,
  invalidRevisionReceiver.ports,
  invalidRevisionStore,
);
assert.deepEqual(
  { status: invalidRevision.status, ...invalidRevisionReceiver.metrics() },
  expectations.invalidInitialRevision,
);

const reusedRevisionStore = new ReusedRevisionStore();
const reusedRevisionReceiver = receiver();
const reusedRevision = await consumeProtectedOperationDurably(
  operation,
  authority,
  reusedRevisionReceiver.ports,
  reusedRevisionStore,
);
assert.deepEqual(
  { status: reusedRevision.status, ...reusedRevisionReceiver.metrics() },
  expectations.reusedRevision,
);

process.stdout.write(
  JSON.stringify({
    cases: 4,
    regressedSuccessfulResponse: "interrupted_before_charge",
    lostCompareAndSwapReply: "reconciled_from_readback",
    invalidInitialRevision: "failed_closed",
    reusedRevision: "interrupted_before_charge",
    effectCount: 1,
    chargeCount: 1,
    obsoleteOwnerWrites: 0,
  }) + "\n",
);
