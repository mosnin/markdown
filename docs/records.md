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
