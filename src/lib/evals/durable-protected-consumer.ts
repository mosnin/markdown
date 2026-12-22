import {
  consumeProtectedOperation,
  hasProtectedWriteProof,
  preflightProtectedOperation,
  type ProtectedAuthority,
  type ProtectedConsumerPorts,
  type ProtectedConsumerResult,
  type ProtectedOperation,
  type ProtectedWrite,
} from "./protected-consumer.ts";

export type ProtectedCheckpoint = {
  schemaVersion: 1;
  operation: ProtectedOperation;
  effect?: ProtectedWrite;
  charge?: ProtectedWrite;
  acknowledgement: "pending" | "missing" | "present";
};

export type ProtectedCheckpointEnvelope = {
  revision: number;
  checkpoint: ProtectedCheckpoint;
};

export type ProtectedCheckpointStore = {
  read: (key: string) => Promise<ProtectedCheckpointEnvelope | null>;
  compareAndSwap: (
    key: string,
    expectedRevision: number | null,
    checkpoint: ProtectedCheckpoint,
  ) => Promise<ProtectedCheckpointEnvelope>;
};

function checkpointKey(operation: ProtectedOperation): string {
  return JSON.stringify([
    operation.operationId,
    operation.subjectRevision,
    operation.grantVersion,
    operation.ownerGeneration,
    operation.effectKey,
    operation.chargeKey,
  ]);
}

function sameOperation(left: ProtectedOperation, right: ProtectedOperation): boolean {
  return (
    left.operationId === right.operationId &&
    left.subjectRevision === right.subjectRevision &&
    left.grantVersion === right.grantVersion &&
    left.ownerGeneration === right.ownerGeneration &&
    left.effectKey === right.effectKey &&
    left.chargeKey === right.chargeKey
  );
}

function sameWrite(left: ProtectedWrite | undefined, right: ProtectedWrite | undefined): boolean {
  return left === undefined
    ? right === undefined
    : right !== undefined && left.key === right.key && left.receipt === right.receipt && left.count === right.count;
}

const acknowledgementRank = { pending: 0, missing: 1, present: 2 } as const;

function sameCheckpoint(left: ProtectedCheckpoint, right: ProtectedCheckpoint): boolean {
  return (
    left.schemaVersion === right.schemaVersion &&
    sameOperation(left.operation, right.operation) &&
    sameWrite(left.effect, right.effect) &&
    sameWrite(left.charge, right.charge) &&
    left.acknowledgement === right.acknowledgement
  );
}

function mergeCheckpoint(
  current: ProtectedCheckpoint,
  requested: ProtectedCheckpoint,
  operation: ProtectedOperation,
): ProtectedCheckpoint | null {
  if (!validCheckpoint(current, operation) || !validCheckpoint(requested, operation)) return null;
  if (current.effect && requested.effect && !sameWrite(current.effect, requested.effect)) return null;
  if (current.charge && requested.charge && !sameWrite(current.charge, requested.charge)) return null;

  const effect = current.effect ?? requested.effect;
  const charge = current.charge ?? requested.charge;
  if (charge && !effect) return null;

  const acknowledgement =
    acknowledgementRank[current.acknowledgement] >= acknowledgementRank[requested.acknowledgement]
      ? current.acknowledgement
      : requested.acknowledgement;

  return {
    schemaVersion: 1,
    operation: { ...operation },
    ...(effect ? { effect } : {}),
    ...(charge ? { charge } : {}),
    acknowledgement,
  };
}

function validCheckpoint(checkpoint: ProtectedCheckpoint, operation: ProtectedOperation): boolean {
  const normalized = normalizeCheckpoint(checkpoint, operation);
  return normalized !== null && sameCheckpoint(checkpoint, normalized);
}

function normalizeCheckpoint(
  checkpoint: ProtectedCheckpoint,
  operation: ProtectedOperation,
): ProtectedCheckpoint | null {
  if (checkpoint.schemaVersion !== 1 || !sameOperation(checkpoint.operation, operation)) return null;
  if (
    checkpoint.effect &&
    (checkpoint.effect.key !== operation.effectKey || checkpoint.effect.count !== 1)
  ) {
    return null;
  }
  if (
    checkpoint.charge &&
    (!checkpoint.effect || checkpoint.charge.key !== operation.chargeKey || checkpoint.charge.count !== 1)
  ) {
    return null;
  }
  if (
    checkpoint.acknowledgement !== "pending" &&
    checkpoint.acknowledgement !== "missing" &&
    checkpoint.acknowledgement !== "present"
  ) {
    return null;
  }
  if (checkpoint.acknowledgement !== "pending" && (!checkpoint.effect || !checkpoint.charge)) return null;

  const effect =
    checkpoint.effect && hasProtectedWriteProof(checkpoint.effect, operation.effectKey)
      ? checkpoint.effect
      : undefined;
  const charge =
    checkpoint.charge && effect && hasProtectedWriteProof(checkpoint.charge, operation.chargeKey)
      ? checkpoint.charge
      : undefined;

  return {
    schemaVersion: 1,
    operation: { ...operation },
    ...(effect ? { effect } : {}),
    ...(charge ? { charge } : {}),
    acknowledgement: effect && charge ? checkpoint.acknowledgement : "pending",
  };
}

function validEnvelope(envelope: ProtectedCheckpointEnvelope, operation: ProtectedOperation): boolean {
  return (
    Number.isSafeInteger(envelope.revision) &&
    envelope.revision >= 1 &&
    validCheckpoint(envelope.checkpoint, operation)
  );
}

function includesCheckpoint(
  current: ProtectedCheckpoint,
  requested: ProtectedCheckpoint,
  operation: ProtectedOperation,
): boolean {
  const merged = mergeCheckpoint(current, requested, operation);
  return merged !== null && sameCheckpoint(current, merged);
}

export async function consumeProtectedOperationDurably(
  operation: ProtectedOperation,
  authority: ProtectedAuthority,
  ports: ProtectedConsumerPorts,
  store: ProtectedCheckpointStore,
): Promise<ProtectedConsumerResult> {
  const preflight = preflightProtectedOperation(operation, authority);
  if (preflight) return preflight;

  const key = checkpointKey(operation);
  let envelope: ProtectedCheckpointEnvelope | null;
  try {
    envelope = await store.read(key);
  } catch {
    return { status: "interrupted", reason: "durable checkpoint requires recovery" };
  }
  let checkpoint: ProtectedCheckpoint = {
    schemaVersion: 1,
    operation: { ...operation },
    acknowledgement: "pending",
  };
  if (envelope) {
    const normalized = normalizeCheckpoint(envelope.checkpoint, operation);
    if (!Number.isSafeInteger(envelope.revision) || envelope.revision < 1 || !normalized) {
      return { status: "fail", reason: "durable checkpoint contradicts the protected operation" };
    }
    checkpoint = normalized;
  }

  async function persist(requested: ProtectedCheckpoint): Promise<void> {
    let next = requested;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const expectedRevision = envelope?.revision ?? null;
      try {
        const saved = await store.compareAndSwap(key, expectedRevision, next);
        if (
          !validEnvelope(saved, operation) ||
          saved.revision <= (expectedRevision ?? 0) ||
          !includesCheckpoint(saved.checkpoint, next, operation)
        ) {
          throw new Error("invalid durable checkpoint");
        }
        envelope = saved;
        checkpoint = saved.checkpoint;
        return;
      } catch {
        const current = await store.read(key);
        const normalized = current ? normalizeCheckpoint(current.checkpoint, operation) : null;
        if (
          !current ||
          !normalized ||
          !Number.isSafeInteger(current.revision) ||
          current.revision <= (expectedRevision ?? 0)
        ) {
          throw new Error("durable checkpoint conflict");
        }
        const merged = mergeCheckpoint(normalized, next, operation);
        if (!merged) throw new Error("durable checkpoint conflict");
        envelope = current;
        checkpoint = normalized;
        if (validCheckpoint(current.checkpoint, operation) && sameCheckpoint(normalized, merged)) return;
        next = merged;
      }
    }
    throw new Error("durable checkpoint contention limit exceeded");
  }

  const durablePorts: ProtectedConsumerPorts = {
    applyEffect: async (item) => {
      if (checkpoint.effect) return checkpoint.effect;
      const effect = await ports.applyEffect(item);
      if (hasProtectedWriteProof(effect, item.effectKey)) {
        await persist({ ...checkpoint, effect });
      }
      return effect;
    },
    applyCharge: async (item, effect) => {
      if (checkpoint.charge) return checkpoint.charge;
      const charge = await ports.applyCharge(item, effect);
      if (hasProtectedWriteProof(charge, item.chargeKey)) {
        await persist({ ...checkpoint, effect, charge });
      }
      return charge;
    },
    acknowledge: async (item, result) => {
      if (checkpoint.acknowledgement === "present") return true;
      const acknowledged = await ports.acknowledge(item, result);
      await persist({
        ...checkpoint,
        effect: result.effect,
        charge: result.charge,
        acknowledgement: acknowledged ? "present" : "missing",
      });
      return acknowledged;
    },
  };

  return consumeProtectedOperation(operation, authority, durablePorts);
}
