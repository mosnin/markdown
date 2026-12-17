import { createHash } from "node:crypto";
import type { IngestEventRequest, IngestResult, OpenSessionRequest } from "./session_ingest_service";

// Correlate an HTTP response with a single dispatch. Keep event content out of
// this digest. Only ingest decides whether stored evidence is equivalent.
export function withRelayReceipt(body: {
  receipt_nonce?: string;
  session_id?: string;
  session?: OpenSessionRequest;
  expected_session?: OpenSessionRequest;
  events: IngestEventRequest[];
}, result: IngestResult) {
  if (body.receipt_nonce === undefined) return result;
  const scope = body.expected_session ?? body.session;
  const tuple = [
    "poggle.relay.receipt.v1", body.receipt_nonce, body.session_id ?? null,
    scope?.project ?? null, scope?.external_id ?? null, scope?.account_label ?? null,
    body.events.map(event => event.client_event_id),
    result.session_id, result.accepted, result.duplicates, result.last_sequence,
  ];
  const receipt = "v1:" + createHash("sha256").update(JSON.stringify(tuple)).digest("hex");
  return { ...result, receipt };
}
