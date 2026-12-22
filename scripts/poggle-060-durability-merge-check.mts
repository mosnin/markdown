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
  await readFile(new URL("../src/tests/fixtures/poggle-060-durability-expectations.json", import.meta.url), "utf8"),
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
  return { schemaVersion: 1, operation: { ...operation }, effect, charge, acknowledgement };
}

class RaceStore implements ProtectedCheckpointStore {
  record: ProtectedCheckpointEnvelope | null;
  private conflict: ProtectedCheckpoint | null;

  constructor(initial: ProtectedCheckpointEnvelope | null, conflict: ProtectedCheckpoint | null) {
    this.record = initial;
    this.conflict = conflict;
  }

  async read(): Promise<ProtectedCheckpointEnvelope | null> {
    return this.record ? structuredClone(this.record) : null;
  }

  async compareAndSwap(
    _key: string,
    expectedRevision: number | null,
    next: ProtectedCheckpoint,
  ): Promise<ProtectedCheckpointEnvelope> {
    if (this.conflict) {
      this.record = { revision: (this.record?.revision ?? 0) + 1, checkpoint: structuredClone(this.conflict) };
      this.conflict = null;
      throw new Error("injected concurrent checkpoint");
    }
    assert.equal(this.record?.revision ?? null, expectedRevision);
    this.record = { revision: (this.record?.revision ?? 0) + 1, checkpoint: structuredClone(next) };
    return structuredClone(this.record);
  }
}

function receiver() {
  const counts = { effectCalls: 0, chargeCalls: 0, acknowledgementCalls: 0 };
  const ports: ProtectedConsumerPorts = {
    applyEffect: async () => {
      counts.effectCalls += 1;
      return effect;
    },
    applyCharge: async () => {
      counts.chargeCalls += 1;
      return charge;
    },
    acknowledge: async () => {
      counts.acknowledgementCalls += 1;
      return true;
    },
  };
  return { counts, ports };
}

const aheadStore = new RaceStore(null, checkpoint("present"));
const aheadTarget = receiver();
const ahead = await consumeProtectedOperationDurably(operation, authority, aheadTarget.ports, aheadStore);
assert.deepEqual(
  {
    status: ahead.status,
    ...aheadTarget.counts,
    checkpointAcknowledgement: aheadStore.record?.checkpoint.acknowledgement,
  },
  expectations.aheadWriter,
);

const acknowledgementStore = new RaceStore({ revision: 1, checkpoint: checkpoint("missing") }, checkpoint("missing"));
const acknowledgementTarget = receiver();
const acknowledgement = await consumeProtectedOperationDurably(
  operation,
  authority,
  acknowledgementTarget.ports,
  acknowledgementStore,
);
assert.deepEqual(
  {
    status: acknowledgement.status,
    ...acknowledgementTarget.counts,
    checkpointAcknowledgement: acknowledgementStore.record?.checkpoint.acknowledgement,
  },
  expectations.acknowledgementRace,
);

process.stdout.write(JSON.stringify({
  cases: 2,
  aheadWriter: "adopted_without_duplicate_charge",
  acknowledgementRace: "persisted_present",
  effectCount: 1,
  chargeCount: 1,
  obsoleteOwnerWrites: 0,
}) + "\n");
