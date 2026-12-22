export type RecoveryAuthority = "current" | "stale" | "withdrawn" | "unknown";
export type RecoveryProof = "proven" | "contradicted" | "unknown";
export type RecoveryAcknowledgement = "present" | "missing" | "unknown";

export type OperatorRecoveryInput = {
  evidenceVerdict: "pass" | "hold" | "fail";
  authority: RecoveryAuthority;
  effect: RecoveryProof;
  charge: RecoveryProof;
  acknowledgement: RecoveryAcknowledgement;
  subjectRevision: string;
  suiteDigest: string;
  operation: string;
};

export type OperatorRecoveryProjection = {
  status: "completed" | "completed_unacknowledged" | "hold" | "reopen" | "fail";
  headline: string;
  detail: string;
  nextAction: "inspect_receipts" | "collect_proof" | "request_fresh_approval" | "reconcile_charge" | "resolve_contradiction";
  actionLabel: string;
  actionHref: "#evidence";
  replayAllowed: false;
};

function present(value: string): boolean {
  return value.length > 0 && value.length <= 512 && value.trim() === value;
}

function projection(
  status: OperatorRecoveryProjection["status"],
  headline: string,
  detail: string,
  nextAction: OperatorRecoveryProjection["nextAction"],
  actionLabel: string,
): OperatorRecoveryProjection {
  return { status, headline, detail, nextAction, actionLabel, actionHref: "#evidence", replayAllowed: false };
}

/**
 * Turn historical verification and current receiver facts into one human
 * recovery decision. This projection never grants execution authority. It
 * keeps a past pass separate from current authority, and it never recommends
 * replay after an effect has been proven.
 */
export function projectOperatorRecovery(input: OperatorRecoveryInput): OperatorRecoveryProjection {
  if (!present(input.subjectRevision) || !present(input.suiteDigest) || !present(input.operation)) {
    return projection(
      "hold",
      "Recovery identity is incomplete",
      "Keep the operation held until its subject revision, suite digest, and operation identity are available.",
      "collect_proof",
      "Review missing identity",
    );
  }

  if (input.evidenceVerdict === "fail" || input.effect === "contradicted" || input.charge === "contradicted") {
    return projection(
      "fail",
      "Recovery evidence is contradicted",
      "Do not replay. Resolve the mismatched revision, effect, or charge against the native record.",
      "resolve_contradiction",
      "Inspect contradiction",
    );
  }

  if (input.authority === "stale" || input.authority === "withdrawn") {
    return projection(
      "reopen",
      "Approval is no longer current",
      "The historical decision remains visible, but a fresh authorized reviewer must reopen it before any new write.",
      "request_fresh_approval",
      "Review authority",
    );
  }

  if (input.authority === "unknown" || input.evidenceVerdict === "hold") {
    return projection(
      "hold",
      "Current recovery state is unconfirmed",
      "This historical result cannot authorize a replay. Confirm current authority and mandatory receiver proof first.",
      "collect_proof",
      "Review required proof",
    );
  }

  if (input.effect === "unknown" && input.charge === "proven") {
    return projection(
      "fail",
      "Charge and effect disagree",
      "A proven charge without a proven effect is contradictory. Do not replay or issue another charge.",
      "resolve_contradiction",
      "Inspect contradiction",
    );
  }

  if (input.effect === "proven" && input.charge === "unknown") {
    return projection(
      "hold",
      "Effect delivered, charge unresolved",
      "Do not replay the effect. Reconcile the charge with the same operation and current authority.",
      "reconcile_charge",
      "Reconcile charge proof",
    );
  }

  if (input.effect !== "proven" || input.charge !== "proven") {
    return projection(
      "hold",
      "Receiver outcome is unknown",
      "Inspect the receiver before retrying. Missing telemetry is not proof that the effect is absent.",
      "collect_proof",
      "Review receiver evidence",
    );
  }

  if (input.acknowledgement !== "present") {
    return projection(
      "completed_unacknowledged",
      "Delivered, acknowledgement unavailable",
      "One effect and one charge are proven. Do not replay; recover only the acknowledgement path.",
      "inspect_receipts",
      "Inspect delivery receipts",
    );
  }

  return projection(
    "completed",
    "Delivery is proven",
    "One effect and one charge are proven under current authority. No replay is permitted.",
    "inspect_receipts",
    "Inspect delivery receipts",
  );
}
