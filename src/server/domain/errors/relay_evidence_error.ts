import { AppError } from "./index";

export class RelayEvidenceError extends AppError {
  constructor(reason: "evidence_conflict" | "evidence_unknown") {
    super(reason === "evidence_conflict"
      ? "Different evidence already uses this event ID. Keep both versions for review."
      : "Cannot verify earlier evidence. Keep the queued event and check access.", reason);
  }
}
