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
    new URL("../src/tests/fixtures/poggle-067-authority-preflight-expectations.json", import.meta.url),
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

const currentAuthority: ProtectedAuthority = {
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

class UnavailableStore implements ProtectedCheckpointStore {
  reads = 0;
  writes = 0;

  async read(): Promise<ProtectedCheckpointEnvelope | null> {
    this.reads += 1;
    throw new Error("checkpoint store unavailable");
  }

  async compareAndSwap(
    _key: string,
    _expectedRevision: number | null,
    _checkpoint: ProtectedCheckpoint,
  ): Promise<ProtectedCheckpointEnvelope> {
    this.writes += 1;
    throw new Error("checkpoint store unavailable");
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

async function run(authority: ProtectedAuthority) {
  const store = new UnavailableStore();
  const target = receiver();
  const result = await consumeProtectedOperationDurably(operation, authority, target.ports, store);
  return {
    status: result.status,
    storeReads: store.reads,
    storeWrites: store.writes,
    ...target.metrics(),
  };
}

assert.deepEqual(await run(currentAuthority), expectations.freshApprovalDuringStoreOutage);
assert.deepEqual(
  await run({ ...currentAuthority, reviewer: "stale" }),
  expectations.staleReviewerDuringStoreOutage,
);
assert.deepEqual(
  await run({ ...currentAuthority, grant: "withdrawn" }),
  expectations.withdrawnGrantDuringStoreOutage,
);
assert.deepEqual(
  await run({ ...currentAuthority, checkedAt: currentAuthority.validUntil }),
  expectations.expiredAuthorityDuringStoreOutage,
);

process.stdout.write(
  JSON.stringify({
    cases: 4,
    freshApprovalDuringStoreOutage: "interrupted_before_writes",
    staleReviewerDuringStoreOutage: "reopen_without_store_access",
    withdrawnGrantDuringStoreOutage: "reopen_without_store_access",
    expiredAuthorityDuringStoreOutage: "hold_without_store_access",
    effectCount: 0,
    chargeCount: 0,
    obsoleteOwnerWrites: 0,
  }) + "\n",
);
