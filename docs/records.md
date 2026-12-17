# Workspace records

Start in Records at /app/records. Give an observation a title, a stable subject and a type such as research.interview.v1. Write notes and save. Reopen it to append a revision. A subject can be a local name or an external URN. Neither an Admetos connection nor a product is required.

The workspace owns its history. External systems own their respective business objects. A custom record saying a release passed has no power to advance a gate. The origin, workspace and actor come from the server. Record type names outside the reserved poggle namespace are caller labels. Check actor and client before relying on any claim.

## Extend the journal

An OAuth application can request records:write to append custom records and records:read to inspect workspace history including assurance. These are workspace permissions. Avoid secrets, raw customer data and sensitive material from restricted boxes. Existing Admetos token mappings receive no new permissions. Use a separately consented Poggle OAuth client.

POST /api/v1/records accepts a complete revision.

~~~json
{
  "id":"4ee454bf-5988-4591-9acf-a957736d432a",
  "request":"07092bfe-8feb-4907-af06-fea4fcc99d24",
  "expected":0,
  "kind":"research.interview.v1",
  "subject":"study:17",
  "title":"Returning to a paused review",
  "payload":{"observation":"Reviewer reopened all six claims","durationSeconds":71}
}
~~~

Keep the id, kind and subject stable. Set expected to the last sequence and generate a new request UUID for each edit. Retry the same body after an uncertain response. Reload after a conflict. Payloads are nonempty JSON objects up to 16 KiB. Applications own field semantics. Use a new version and id for a breaking schema change and cite the previous id in the payload.

GET /api/v1/records returns the latest 50 entries. Filter by subject, kind or origin. For history pass id and origin (custom by default, or assurance). Pass before equal to the oldest returned sequence to page backwards. Identity includes origin. Revisions are full snapshots. Native workflows can join record_history with their own validated storage and a reserved type. They must supply their own transition and authority checks.

## Reopen a specific revision

Select a custom revision in Records to open a read only snapshot. Use **View latest and history** to return to the current record before editing. Copy the revision link to cite the same content after later changes. Generated links carry the workspace id. Switching workspaces requires returning to the original workspace to open the link.

For the same snapshot, GET `/api/v1/records?id=4ee454bf-5988-4591-9acf-a957736d432a&revision=1` with `records:read` and the expected workspace header. The result is a one element history array. Origin defaults to custom. A revision requires an id, a positive decimal sequence and no before cursor. Invalid or duplicate filters return 400. Missing revisions return 404 without substituting newer content. On 503 retry the same read. A snapshot confers no authority.

## Optional product assurance

Open /app/assurance from Records or Checks. Paste the contract from Product Pro. An OAuth client with assurance:write may also POST /api/v1/assurance with action open, contract, a new run UUID, a request UUID and expected 0. Subsequent commands use the same run, a fresh request, expected equal to the latest sequence, and evidence describing the observation or citing an artifact. GET /api/v1/assurance?run=UUID uses records:read. It returns checkpoints newest first with an optional before cursor and live signals. Use the unpaginated head when deciding what to do.

1. Confirm each ordered step with evidence. Check Operate task calls the existing state verifier against the workspace graph. Its record_exists result establishes existence only. Operate retains assignees, WIP, task status and scheduling.
2. Submit against fresh evidence. A different signed in workspace writer checks the stated definition of done and evidence, then approves or rejects. Poggle checks identities and presence of evidence. The reviewer judges substance. Contributors cannot approve their own work.
3. A human records canary start. A monitor supplies samples for the exact build. For example, replace the identifiers, timestamp and sequence below with current values.

~~~json
{
  "run":"ae3930b0-7e83-4d3a-97fa-d887dbe03457",
  "request":"09020c96-fde3-4905-ae80-aca0a0d2d58a",
  "expected":7, "action":"sample", "evidence":"monitor window 12",
  "at":"2026-12-15T12:00:00Z", "build":"demo17",
  "samples":200, "errors":1, "latencyMs":341,
  "spentCents":1200, "exposureBps":250
}
~~~

4. Error rate and exposure use basis points. Spend is cumulative. Exposure must be zero before canary. The latest fresh canary window must have positive exposure and enough samples for human completion. Recheck the task before freshness expires. The minute watcher records holds for drift, stale task proof after submission, and expired canary readings. A manual stop is available. Resume after resolution restarts the checklist and preserves spend. A budget overrun needs a new contract.
5. These controls govern Poggle progression only. Telemetry comes from the caller. An external rollout controller must independently stop traffic or roll back. No automatic deployment, live SLA feed, notification or changes to other applications are included.

## Activation and limits

Apply the assurance migration in an isolated Supabase environment before enabling the routes and registering the Inngest worker. Run scripts/test-records.mjs from the repository root with @electric-sql/pglite available for an isolated SQL smoke test. Run the records, assurance and OAuth unit tests. Validate workspace access, OAuth consent, graph connectivity, worker registration and telemetry delivery before production use. Benchmark the watcher on realistic history sizes.

The service can append and read. Database administrators and workspace deletion can still remove data. This journal records accepted checkpoints, including holds, and does not retain every failed request. It is not a compliance archive. Concurrent signal changes may only appear at the next check. Keep existing notes, workflows and verification tools usable independently.

## Admetos delivery

Apply both record migrations in order after the existing identity, outbox and context migrations. The product assurance workflow requires the workspace owner's linked Admetos organization at opening and each forward transition. The ordinary record journal remains independent. A client can GET /api/v1/records?workspace=identity with records:read to confirm the destination. Pass X-Poggle-Workspace on every request to refuse an unexpected workspace.

Register the updated Poggle manifest before opting into publication. An administrator opts in by adding a record_publications row for a specific workspace_id, its matching org_id and one origin (custom or assurance). The app role has no permission to grant this. No rows means no new revision events. Existing history is never backfilled.

For each opted in revision the database creates a separate random notice id and calls the existing Admetos outbox. The normal drain sends com.admetos.poggle.revision.recorded using the existing bus configuration. The notice includes the origin, sequence, opaque revision id and normal envelope metadata. Subject text, product names, evidence, source identifiers and payloads remain private. An authenticated workspace member can follow the revision link to the recorded point in history. An event is never a verdict.

To test, create a disposable record and confirm exactly one notice and one outbox row. Retry with the same request and confirm counts stay unchanged. Check delivery and retry state on admetos_outbox. The shared enqueue helper can log a warning and allow a commit to succeed without queueing an event. Treat the journal as authoritative. Check for notices with missing outbox rows before retention pruning. Removing the binding prevents new notices and suppresses pending ones when checked by the drain. Already delivered events cannot be recalled.

## Recovering a save

Keep the edit tab open. A refused or unconfirmed revision retains its draft
in this tab and reuses its request ID and original expected sequence. Restore
write access with the same account and workspace before retrying. Compare a
conflict in a separate tab. Explicitly keep or update an encrypted browser
draft before closing. It can be recovered for 24 hours by the original
authenticated writer in the same workspace and record. Recovery does not
append a revision. Review before restoration; the original request and
sequence are preserved. A server-only 32-byte base64
POGGLE_DRAFT_ENCRYPTION_KEY must be stable across deployments. Missing,
rotated, or invalid keys fail closed; existing ciphertext cannot be recovered
after rotation. Browser storage is not a durable journal and tab coordination
is best effort, not an atomic cross-tab lock.

For HTTP writes, keep the workspace header, identity, body and request UUID
unchanged after a lost response or `503 save_unconfirmed`. An identical replay
returns the stored revision. A stale sequence or changed request returns
`409 record_conflict`. Read the original and current revisions and reconcile
the change before starting a fresh request. Invalid input returns 400.
A record save grants no execution or review authority.
