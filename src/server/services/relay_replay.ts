import { RelayEvidenceError } from "@/server/domain/errors/relay_evidence_error";
import { isDeepStrictEqual } from "node:util";
import { type SupabaseClient } from "@supabase/supabase-js";
import {
  readEventEvidence,
  type EventInput,
  type EventEvidence,
} from "@/server/repositories/session_event_repository";

const fields = [
  "event_type", "summary", "payload", "actor", "files", "importance",
  "tokens_in", "tokens_out", "cost_usd",
] as const;

export type ReplayEvidence = EventInput & { incomplete: boolean };

function compare(event: ReplayEvidence, saved: EventEvidence) {
  // Compare the persisted, sanitized representation. A server generated time
  // changes on every attempt and is not part of the caller's evidence.
  if (event.incomplete || saved.redacted_at !== null || saved.payload?.truncated === true ||
      saved.payload?.redaction_error === true ||
      fields.some(key => saved[key] === undefined) ||
      !Number.isFinite(Date.parse(saved.occurred_at))) {
    throw new RelayEvidenceError("evidence_unknown");
  }
  if (fields.some(key => !isDeepStrictEqual(event[key], saved[key])) ||
      (event.tool_name || null) !== saved.tool_name ||
      (event.occurred_at !== undefined &&
        Date.parse(event.occurred_at) !== Date.parse(saved.occurred_at))) {
    throw new RelayEvidenceError("evidence_conflict");
  }
}

// Known conflicts must not dispatch their batch. After the RPC, every skipped
// key needs its own scoped evidence even when another writer won the race.
export async function checkReplay(
  client: SupabaseClient,
  workspace: string,
  session: string,
  events: ReplayEvidence[],
  inserted?: EventInput[],
) {
  const pending = new Map<string, ReplayEvidence>();
  for (const event of events) {
    if (event.client_event_id) pending.set(event.client_event_id, event);
  }
  if (inserted) {
    for (const row of inserted) {
      if (row.client_event_id && !pending.delete(row.client_event_id)) {
        throw new RelayEvidenceError("evidence_unknown");
      }
    }
    if (events.length - inserted.length !== pending.size) {
      throw new RelayEvidenceError("evidence_unknown");
    }
  }
  if (!pending.size) return 0;

  let rows: EventEvidence[];
  try {
    rows = await readEventEvidence(client, workspace, session, [...pending.keys()]);
  } catch {
    throw new RelayEvidenceError("evidence_unknown");
  }
  let highest = 0;
  for (const row of rows) {
    const key = row.client_event_id;
    const expected = key && pending.get(key);
    if (!key || !expected || !Number.isSafeInteger(row.sequence) || row.sequence < 1 ||
        row.workspace_id !== workspace || row.session_id !== session) {
      throw new RelayEvidenceError("evidence_unknown");
    }
    compare(expected, row);
    highest = Math.max(highest, row.sequence);
    pending.delete(key);
  }
  if (inserted && pending.size) throw new RelayEvidenceError("evidence_unknown");
  return highest;
}
