export type ProtectedAuthority = {
  continuity: "current" | "reopen" | "hold";
  reviewer: "fresh" | "stale";
  grant: "active" | "withdrawn";
  grantVersion: number;
  ownerGeneration: string;
  observedAt: number;
  checkedAt: number;
  validUntil: number;
};

export type ProtectedOperation = {
  operationId: string;
  subjectRevision: string;
  grantVersion: number;
  ownerGeneration: string;
  effectKey: string;
  chargeKey: string;
};

export type ProtectedWrite = {
  key: string;
  receipt: string;
  count: number;
};

export type ProtectedConsumerPorts = {
  applyEffect: (operation: ProtectedOperation) => Promise<ProtectedWrite>;
  applyCharge: (operation: ProtectedOperation, effect: ProtectedWrite) => Promise<ProtectedWrite>;
  acknowledge: (
    operation: ProtectedOperation,
    result: { effect: ProtectedWrite; charge: ProtectedWrite },
  ) => Promise<boolean>;
};

export type ProtectedConsumerResult = {
  status: "completed" | "completed_unacknowledged" | "interrupted" | "hold" | "reopen" | "fail";
  effect?: ProtectedWrite;
  charge?: ProtectedWrite;
  reason?: string;
};

function validIdentity(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && value.trim() === value;
}

export function hasProtectedWriteProof(write: ProtectedWrite, key: string): boolean {
  return write?.key === key && validIdentity(write.receipt) && write.count === 1;
}

export function preflightProtectedOperation(
  operation: ProtectedOperation,
  authority: ProtectedAuthority,
): ProtectedConsumerResult | null {
  if (
    !validIdentity(operation.operationId) ||
    !validIdentity(operation.subjectRevision) ||
    !validIdentity(operation.ownerGeneration) ||
    !validIdentity(operation.effectKey) ||
    !validIdentity(operation.chargeKey) ||
    !Number.isSafeInteger(operation.grantVersion) ||
    operation.grantVersion < 1
  ) {
    return { status: "fail", reason: "invalid protected operation" };
  }
  if (
    !Number.isSafeInteger(authority.observedAt) ||
    !Number.isSafeInteger(authority.checkedAt) ||
    !Number.isSafeInteger(authority.validUntil) ||
    authority.observedAt < 0 ||
    authority.checkedAt < authority.observedAt ||
    authority.checkedAt >= authority.validUntil
  ) {
    return { status: "hold", reason: "authority time is unconfirmed or expired" };
  }
  if (authority.continuity === "hold") return { status: "hold", reason: "approval continuity is unconfirmed" };
  if (
    authority.continuity === "reopen" ||
    authority.reviewer !== "fresh" ||
    authority.grant !== "active" ||
    authority.grantVersion !== operation.grantVersion ||
    authority.ownerGeneration !== operation.ownerGeneration
  ) {
    return { status: "reopen", reason: "current approval authority does not match" };
  }
  return null;
}

/**
 * Execute a protected effect and its charge with stable idempotency keys.
 * Current authority is checked before any write port is called, including an
 * explicit consumer clock check against the authority window. The ports must
 * return the already committed receipt when retried. This lets recovery finish
 * after an interruption without a second effect or charge. An acknowledgement
 * is telemetry: once both durable receipts are proven, losing it cannot reverse
 * delivery or authorize a replay.
 */
export async function consumeProtectedOperation(
  operation: ProtectedOperation,
  authority: ProtectedAuthority,
  ports: ProtectedConsumerPorts,
): Promise<ProtectedConsumerResult> {
  const preflight = preflightProtectedOperation(operation, authority);
  if (preflight) return preflight;

  let effect: ProtectedWrite;
  try {
    effect = await ports.applyEffect(operation);
  } catch {
    return { status: "interrupted", reason: "effect outcome requires recovery" };
  }
  if (!hasProtectedWriteProof(effect, operation.effectKey)) {
    return { status: "hold", reason: "effect receipt is missing or ambiguous" };
  }

  let charge: ProtectedWrite;
  try {
    charge = await ports.applyCharge(operation, effect);
  } catch {
    return { status: "interrupted", effect, reason: "charge outcome requires recovery" };
  }
  if (!hasProtectedWriteProof(charge, operation.chargeKey)) {
    return { status: "hold", effect, reason: "charge receipt is missing or ambiguous" };
  }

  try {
    const acknowledged = await ports.acknowledge(operation, { effect, charge });
    return acknowledged
      ? { status: "completed", effect, charge }
      : { status: "completed_unacknowledged", effect, charge, reason: "acknowledgement unavailable" };
  } catch {
    return { status: "completed_unacknowledged", effect, charge, reason: "acknowledgement unavailable" };
  }
}
