"use client";

import { useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

const unresolved = {
  evidence_conflict: "Zero pending does not resolve this conflict. Unrelated delivery cannot clear it. Preserve both versions and the marker. Stop writers. Verify the original session and evidence before running poggle retry to check saved receipts. Keep unresolved differences for review.",
  conflict: "The conflict is unresolved. Check the original account and session. Recover any missing events before retrying.",
  access: "The access refusal is unresolved. Independent delivery does not clear it. Check the original session and recover any missing events before retrying.",
  destination: "The destination refusal is unresolved. Verify the original destination and recover any missing events before retrying.",
};

const advice = {
  no_session: "No active session here. Check the original checkout and session.",
  empty: "No events queued in this snapshot.",
  pending: "Run poggle retry in the original checkout, then check again.",
  backlog: "A large queue remains. Each poggle retry sends a limited batch. Check again before repeating.",
  access: "Delivery held. Earlier success does not clear a newer refusal. Keep edits separate. Verify the original session and restore authorized access to the original destination before running poggle retry. Check status again.",
  evidence_conflict: "An event ID has conflicting versions. Preserve both versions and the conflict marker if present. A saved receipt may still block a correction after cleanup, even if no marker was created. If a reply was lost, delivery is unknown. Another writer may still be waiting for a reply. Even after it exits, a lost reply can leave the original unresolved. Stop writers. Keep corrections separate for review. Restore only verified originals in the original session. Unrelated work cannot clear a conflict. Run poggle retry to check receipts and send eligible independent notes. Older markers without an event binding need review.",
  evidence_unknown: "Earlier evidence could not be verified. A stale receipt cannot confirm delivery. Keep the queue intact and save edits separately. Check the original relay and retry only verified originals with poggle retry.",
  conflict: "Delivery held. Check the original account and session before retrying. Keep the queue intact.",
  destination: "Delivery held. Verify the original destination and event details before retrying.",
  unreadable: "Queue unreadable. Preserve the files and restore access before retrying.",
  damaged: "Queue damaged. Preserve the queue, holds, conflict markers, acknowledgement journals and dispatch records, including temporary files. Restore the original names and events before retrying or closing.",
};

const snapshotFields = {
  observed_at: z.iso.datetime(),
  session_id: z.string().regex(/^(?!\.{1,2}$)[a-zA-Z0-9._-]{1,200}$/).nullable(),
  state: z.enum(["no_session", "empty", "pending", "backlog", "access", "conflict", "evidence_conflict", "evidence_unknown", "destination", "unreadable", "damaged"]),
  pending: z.number().int().nonnegative().nullable(),
  legacy_held: z.boolean(),
};
// v1 remains exact, but does not establish sibling queue coverage.
const snapshot = z.discriminatedUnion("schema", [
  z.strictObject({ schema: z.literal("poggle.relay.status.v1"), ...snapshotFields }),
  z.strictObject({
    schema: z.literal("poggle.relay.status.v2"), ...snapshotFields,
    other_queues: z.enum(["held", "none", "unknown"]),
  }),
]).refine(({ state, pending, session_id }) => {
  if (state === "no_session" || state === "damaged" || state === "unreadable") return pending === null && session_id === null;
  if (pending === null) return false;
  if (state === "empty") return pending === 0;
  if (state === "backlog") return pending > 400;
  if (state === "pending") return pending > 0 && pending <= 400;
  return true;
});

type Snapshot = z.infer<typeof snapshot>;
const lifetime = 5 * 60_000;
const expired = "Snapshot expired. Run poggle status --json-v2 again.";
const invalid = "Invalid snapshot. Paste only the JSON from poggle status --json-v2 (or --json for an older snapshot).";
const unavailable = "Session unavailable in this list. Check the workspace and refresh session history.";

export function QueueInspector({ sessionIds }: { sessionIds: string[] }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const label = useId();
  const [result, setResult] = useState<Snapshot | string | null>(null);
  const data = typeof result === "object" ? result : null;

  // A server refresh can preserve this client component while changing its
  // scoped session list. Discard the observation before rendering it again.
  // Restoring visibility requires a fresh inspection.
  if (data?.session_id && !sessionIds.includes(data.session_id)) {
    setResult(unavailable);
  }

  useEffect(() => {
    if (!data) return;
    const end = Date.parse(data.observed_at) + lifetime;
    const check = () => {
      if (Date.now() >= end) setResult(expired);
    };
    const timer = window.setTimeout(check, Math.max(0, end - Date.now()));
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [data]);

  function inspect() {
    if (!input.current) return;
    const raw = input.current.value;
    input.current.value = "";
    try {
      const value = snapshot.parse(JSON.parse(raw));
      const age = Date.now() - Date.parse(value.observed_at);
      if (!Number.isFinite(age) || age < 0) return setResult("Check the device clock and capture a fresh snapshot.");
      if (age >= lifetime) return setResult(expired);
      if (value.session_id && !sessionIds.includes(value.session_id)) {
        return setResult(unavailable);
      }
      setResult(value);
    } catch {
      setResult(invalid);
    }
  }

  return (
    <details className="mb-5 rounded-12 border border-hairline bg-raised text-sm text-ink">
      <summary className="focus-ring-canvas cursor-pointer rounded-12 px-4 py-3 font-medium">
        Check a local queue
      </summary>
      <div className="flex min-w-0 max-w-2xl flex-col gap-3 px-4 pb-4">
        <p>Run <code>poggle status --json-v2</code> in the original checkout. Paste only its output.
          This check stays in this tab. Snapshots expire after five minutes. Keep the original queue until the evidence matches.</p>
        <label htmlFor={label} className="font-medium">Queue snapshot</label>
        <Textarea id={label} ref={input} autoComplete="off" spellCheck={false}
          maxLength={1024} className="max-h-40" onChange={() => setResult(null)} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="lg" className="min-h-11" onClick={inspect}>Inspect queue</Button>
          <Button type="button" size="lg" className="min-h-11" variant="outline" onClick={() => {
            if (input.current) input.current.value = "";
            setResult(null);
            input.current?.focus();
          }}>Clear</Button>
        </div>
        {typeof result === "string" && <p role="alert">{result}</p>}
        {data && (
          <div role="status" className="space-y-1 rounded-lg bg-muted p-3 [overflow-wrap:anywhere]">
            <p className="font-medium">Local snapshot · {data.pending ?? "Unknown"} pending</p>
            <p>{data.session_id ? "Session in this list · " + data.session_id : "No confirmed session link."}</p>
            {data.state === "evidence_unknown" && data.pending === 0 && (
              <p className="font-medium">An earlier delivery is still unresolved. An empty queue does not confirm it. Recover any missing original events before retrying.</p>
            )}
            {data.pending === 0 && (data.state === "access" || data.state === "destination" || data.state === "conflict" || data.state === "evidence_conflict")
              ? <p className="font-medium">{unresolved[data.state]}</p>
              : <p>{advice[data.state]}</p>}
            {data.schema === "poggle.relay.status.v1" ? (
              <p>Other queues were not reported by this snapshot. Capture a new one with <code>poggle status --json-v2</code>.</p>
            ) : !data.session_id ? (
              <p>Other queues cannot be matched to this list without a confirmed session link.</p>
            ) : data.other_queues === "held" ? (
              <p className="font-medium">Another local queue in this binding is held. Resume the original session to inspect and recover it. Do not retry it from this session.</p>
            ) : data.other_queues === "unknown" ? (
              <p className="font-medium">Other queues could not be checked. Preserve the original queues until you can inspect them.</p>
            ) : (
              <p>No other queue artifacts observed in this local binding.</p>
            )}
            {data.legacy_held && <p>A separate older queue is held. Its original destination is unknown.</p>}
            <p className="text-xs">Captured {data.observed_at}. Delivery and completion are unverified.</p>
          </div>
        )}
      </div>
    </details>
  );
}
