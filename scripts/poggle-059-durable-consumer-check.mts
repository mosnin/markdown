import assert from "node:assert/strict";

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
} from "../src/lib/evals/protected-consumer.ts";
import { consumeProtectedOperation } from "../src/lib/evals/protected-consumer.ts";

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

class SnapshotStore implements ProtectedCheckpointStore {
  private records = new Map<string, ProtectedCheckpointEnvelope>();

  constructor(snapshot?: string) {
    if (snapshot) this.records = new Map(JSON.parse(snapshot));
  }

  snapshot(): string {
    return JSON.stringify([...this.records]);
  }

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
    if ((current?.revision ?? null) !== expectedRevision) throw new Error("stale checkpoint revision");
    const value = { revision: (current?.revision ?? 0) + 1, checkpoint: structuredClone(checkpoint) };
    this.records.set(key, value);
    return structuredClone(value);
  }
}

function receiver(options: { interruptEffectOnce?: boolean; interruptChargeOnce?: boolean; acknowledge?: boolean } = {}) {
  const effects = new Map<string, string>();
  const charges = new Map<string, string>();
  let effectCalls = 0;
  let chargeCalls = 0;
  let acknowledgementCalls = 0;
  let effectInterrupted = false;
  let chargeInterrupted = false;
  let obsoleteOwnerWrites = 0;

  const ports: ProtectedConsumerPorts = {
    applyEffect: async (item) => {
      effectCalls += 1;
      if (item.ownerGeneration !== operation.ownerGeneration) obsoleteOwnerWrites += 1;
      if (!effects.has(item.effectKey)) effects.set(item.effectKey, `effect-receipt:${item.effectKey}`);
      if (options.interruptEffectOnce && !effectInterrupted) {
        effectInterrupted = true;
        throw new Error("lost reply after effect");
      }
      return { key: item.effectKey, receipt: effects.get(item.effectKey)!, count: effects.size };
    },
    applyCharge: async (item) => {
      chargeCalls += 1;
      if (item.ownerGeneration !== operation.ownerGeneration) obsoleteOwnerWrites += 1;
      if (!charges.has(item.chargeKey)) charges.set(item.chargeKey, `charge-receipt:${item.chargeKey}`);
      if (options.interruptChargeOnce && !chargeInterrupted) {
        chargeInterrupted = true;
        throw new Error("lost reply after charge");
      }
      return { key: item.chargeKey, receipt: charges.get(item.chargeKey)!, count: charges.size };
    },
    acknowledge: async () => {
      acknowledgementCalls += 1;
      return options.acknowledge !== false;
    },
  };

  return {
    ports,
    effects,
    charges,
    metrics: () => ({ effectCalls, chargeCalls, acknowledgementCalls, obsoleteOwnerWrites }),
  };
}

let cases = 0;

{
  const target = receiver({ acknowledge: false });
  assert.equal((await consumeProtectedOperation(operation, authority, target.ports)).status, "completed_unacknowledged");
  assert.equal(
    (await consumeProtectedOperation(operation, authority, { ...target.ports, acknowledge: async () => true })).status,
    "completed",
  );
  assert.equal(target.metrics().effectCalls, 2);
  assert.equal(target.metrics().chargeCalls, 2);
  assert.equal(target.effects.size, 1);
  assert.equal(target.charges.size, 1);
}

{
  const store = new SnapshotStore();
  const target = receiver();
  const result = await consumeProtectedOperationDurably(operation, authority, target.ports, store);
  assert.equal(result.status, "completed");
  assert.equal(target.effects.size, 1);
  assert.equal(target.charges.size, 1);
  assert.deepEqual(target.metrics(), { effectCalls: 1, chargeCalls: 1, acknowledgementCalls: 1, obsoleteOwnerWrites: 0 });
  cases += 1;
}

for (const patch of [{ reviewer: "stale" as const }, { grant: "withdrawn" as const }]) {
  const store = new SnapshotStore();
  const target = receiver();
  const result = await consumeProtectedOperationDurably(operation, { ...authority, ...patch }, target.ports, store);
  assert.equal(result.status, "reopen");
  assert.deepEqual(target.metrics(), { effectCalls: 0, chargeCalls: 0, acknowledgementCalls: 0, obsoleteOwnerWrites: 0 });
  cases += 1;
}

{
  const store = new SnapshotStore();
  const target = receiver();
  const result = await consumeProtectedOperationDurably(
    operation,
    { ...authority, checkedAt: authority.validUntil },
    target.ports,
    store,
  );
  assert.equal(result.status, "hold");
  assert.deepEqual(target.metrics(), { effectCalls: 0, chargeCalls: 0, acknowledgementCalls: 0, obsoleteOwnerWrites: 0 });
  cases += 1;
}

{
  const firstStore = new SnapshotStore();
  const target = receiver({ acknowledge: false });
  const first = await consumeProtectedOperationDurably(operation, authority, target.ports, firstStore);
  assert.equal(first.status, "completed_unacknowledged");
  const restoredStore = new SnapshotStore(firstStore.snapshot());
  const before = target.metrics();
  const recovered = await consumeProtectedOperationDurably(operation, authority, { ...target.ports, acknowledge: async () => true }, restoredStore);
  assert.equal(recovered.status, "completed");
  assert.equal(target.effects.size, 1);
  assert.equal(target.charges.size, 1);
  assert.equal(target.metrics().effectCalls, before.effectCalls);
  assert.equal(target.metrics().chargeCalls, before.chargeCalls);
  cases += 1;
}

{
  const store = new SnapshotStore();
  const target = receiver({ interruptEffectOnce: true });
  const first = await consumeProtectedOperationDurably(operation, authority, target.ports, store);
  assert.equal(first.status, "interrupted");
  const recovered = await consumeProtectedOperationDurably(operation, authority, target.ports, new SnapshotStore(store.snapshot()));
  assert.equal(recovered.status, "completed");
  assert.equal(target.effects.size, 1);
  assert.equal(target.charges.size, 1);
  assert.equal(target.metrics().obsoleteOwnerWrites, 0);
  cases += 1;
}

{
  const store = new SnapshotStore();
  const target = receiver({ interruptChargeOnce: true });
  const first = await consumeProtectedOperationDurably(operation, authority, target.ports, store);
  assert.equal(first.status, "interrupted");
  const before = target.metrics();
  const recovered = await consumeProtectedOperationDurably(operation, authority, target.ports, new SnapshotStore(store.snapshot()));
  assert.equal(recovered.status, "completed");
  assert.equal(target.metrics().effectCalls, before.effectCalls);
  assert.equal(target.effects.size, 1);
  assert.equal(target.charges.size, 1);
  cases += 1;
}

{
  const store = new SnapshotStore();
  const target = receiver();
  const result = await consumeProtectedOperationDurably(
    operation,
    { ...authority, ownerGeneration: "owner_obsolete_1" },
    target.ports,
    store,
  );
  assert.equal(result.status, "reopen");
  assert.equal(target.metrics().obsoleteOwnerWrites, 0);
  assert.equal(target.effects.size, 0);
  assert.equal(target.charges.size, 0);
  cases += 1;
}

{
  const store = new SnapshotStore();
  const target = receiver();
  const [left, right] = await Promise.all([
    consumeProtectedOperationDurably(operation, authority, target.ports, store),
    consumeProtectedOperationDurably(operation, authority, target.ports, store),
  ]);
  assert.ok([left.status, right.status].includes("completed"));
  assert.equal(target.effects.size, 1);
  assert.equal(target.charges.size, 1);
  assert.equal(target.metrics().obsoleteOwnerWrites, 0);
  cases += 1;
}

{
  const seeded = new SnapshotStore();
  const seedTarget = receiver();
  assert.equal((await consumeProtectedOperationDurably(operation, authority, seedTarget.ports, seeded)).status, "completed");
  const parsed = JSON.parse(seeded.snapshot());
  parsed[0][1].checkpoint.operation.ownerGeneration = "owner_obsolete_1";
  const corrupted = new SnapshotStore(JSON.stringify(parsed));
  const target = receiver();
  const result = await consumeProtectedOperationDurably(operation, authority, target.ports, corrupted);
  assert.equal(result.status, "fail");
  assert.deepEqual(target.metrics(), { effectCalls: 0, chargeCalls: 0, acknowledgementCalls: 0, obsoleteOwnerWrites: 0 });
  cases += 1;
}

assert.equal(cases, 10);
process.stdout.write(JSON.stringify({
  cases,
  freshAllowed: "completed",
  staleReviewer: "reopen",
  withdrawnGrant: "reopen",
  expiredAuthority: "hold",
  interruptionAfterEffect: "recovered",
  missingAcknowledgement: "recovered_without_effect_or_charge_resubmit",
  effectCount: 1,
  chargeCount: 1,
  obsoleteOwnerWrites: 0,
  concurrentStaleWriter: "bounded_by_compare_and_swap",
  contradictoryCheckpoint: "fail_closed",
  baselineMissingAcknowledgementCalls: { effect: 2, charge: 2 },
  candidateMissingAcknowledgementCalls: { effect: 1, charge: 1 },
}) + "\n");
