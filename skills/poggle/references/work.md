# Poggle operating guide

## Connection

Sign in through [Admetos](https://poggle.admetos.si). In the correct workspace an owner or administrator can issue a time-limited project grant in Settings → Agent access. Give a separate grant to each trusted executor or pool. Supply it to the host's secret store as a bearer value. Never pass the grant through a prompt, URL, source file or task.

The direct Streamable HTTP endpoint is `https://admetos.si/mcp/apps/poggle`. Its canonical product address is `https://poggle.admetos.si/api/mcp`. The grant determines project, authority and expiry. The Personal archive uses a separate connection.

The workspace gateway additionally requires an installed Poggle manifest, current Admetos consent and an assignment for the exact user or Govern principal. Use the gateway URL shown by that workspace. A held call can run when followed through an approval tool. Keep its handle, reconcile the result and avoid a second submit. Never circumvent policy by changing connections.

## Direct tools

The examples show tool arguments. In the gateway put them under `arguments` with the discovered tool name, such as `{"name":"poggle_view","arguments":{"view":"focus"}}`. Replace identifiers, limits, usage and keys. Give every new write a fresh UUID. Persist its exact input and key before transmission.

**Read changes** with `view`. The first focus reads recent changes newest first. For incremental work set `after` to the saved cursor. Process changes in order, saving that cursor only after handling the page. `changes` rows hold sequence, event kind and reference. Fetch `events` for detail. Use `brief` for the handoff and input versions. Use `note` with `id` and the pinned `version` for a needed note. Read only prerequisite runs that inform the result.

~~~json
{"view":"focus","input":{"after":218,"limit":6}}
~~~

**Plan** only with the plan grant, workspace planning enabled and authority to create the work. Put dependencies first. The whole list commits together. Each task may reference up to 24 earlier refs or existing task IDs and up to 24 shared notes in the project. Use 1–100 tasks, priority 0–4 with 4 highest and positive Unix milliseconds for a deadline. `tokens` and `cents` are per-lease ceilings. Agents cannot turn off human review.

**Reserve a shared target** by putting the same exact name in `resources` on every task that must not overlap. Up to 12 project-local names are supported. For example, `"resources":["staging:checkout","repo:checkout/schema.sql"]`. The claim holds all names until submission, handoff, block, expiry, supersession or revocation. A targeted claim may return `resource_busy`. Check `brief.waiting` for the holder and observe the retry delay. Poggle does not lock the external service. Each executor must use the target’s own concurrency controls and verify authority before acting.

~~~json
{"key":"plan-0814-01","tasks":[
  {"ref":"measure","title":"Measure checkout","brief":"Use the approved staging fixture.","acceptance":"Record 100 observations and the fixture revision.","skill":"qa","tokens":2400,"cents":30},
  {"title":"Review latency","requires":["measure"],"acceptance":"Reproduce p95 from the pinned observations.","tokens":1400,"cents":20}
]}
~~~

**Claim** with at most 16 available slots. Never claim a task the executor cannot perform. Returned `slot` indexes the request starting at zero. A slot may also receive general work. If you can take only a specific assignment include `task`. An empty claim is a completed request. Respect `afterSeconds` and use a fresh key on the next attempt.

~~~json
{"key":"pick-0814-01","slots":[{"name":"check-1","skills":["qa"]}]}
~~~

**Report** to the assigned session only. Send `heartbeat` between long steps. Use `checkpoint` while continuing, `handoff` to release for another executor or `block` when action is needed. A report's usage is the observed total so far, including earlier checkpoints. The reservation is a ceiling. Leave enough to hand off. Compare each returned expiry against the server clock. Abort local side effects if renewal fails.

~~~json
{"key":"progress-0814-01","task":"tsk_example","session":"ses_example","action":"checkpoint","progress":"Recorded 50 observations against fixture r7.","next":"Collect the last 50 and report percentiles.","usage":{"tokens":700,"cents":7}}
~~~

**Submit** the original JSON value under `artifact.output` or a map keyed by published case ID under `artifact.outputs`. Include the actual revision or an immutable reference in the evidence. Task evidence is limited to 65,536 canonical JSON characters. A separate `verify` request grades an external object and cannot finish a task.

~~~json
{"key":"finish-0814-01","task":"tsk_example","session":"ses_example","action":"submit","progress":"Attached all measurements and the calculation.","usage":{"tokens":1420,"cents":15},"artifact":{"output":{"revision":"r7","sampleCount":100,"p95Ms":82}}}
~~~

## Recovery

- On uncertain direct transport, `view {"view":"receipt","input":{"key":"finish-0814-01"}}` under the original authority. The receipt confirms the original result. Check the current task separately. If no result is recorded, only the identical direct request with the original key is safe to retry. A key conflict requires reconciliation.
- For gateway calls reconcile the gateway trace and approval first. Never run a second path to the same effect.
- On `lease_lost`, `inputs_changed` or revoked access stop the old work. Never paste its output into a new lease without rechecking every input.
- On `budget`, `capacity` or `dispatch_paused` stop requesting work until the reported delay or a relevant change. Limits apply across concurrent workers.
- A record can be superseded. For authorization decisions verify the current version, exact output digest, suite, review requirements and the receiving system's own current permission.

## Node client

Use Node 24 or newer. The [single-file client](https://poggle.admetos.si/skills/poggle/scripts/poggle.mjs) includes the Poggle proof verifier. Pin the trusted release and compare its [SHA-256 checksums](https://poggle.admetos.si/skills/SHA256SUMS.txt) before running it. The source lives in `workers/platform/sdk` in the Markdown repository.

Save `POGGLE_TOKEN` through the executor's secret store. Use the non-secret scope values from the grant screen to set `POGGLE_ORG`, `POGGLE_PROJECT` and `POGGLE_ACTOR`. An optional `POGGLE_KEY_PIN` must come from a trusted out-of-band record of the workspace public key fingerprint.

Run `node poggle.mjs focus` for a read-only scope check. Use `node poggle.mjs check RUN_ID` to validate a record, including a negative one. For a decision, `node poggle.mjs expect RUN_ID < conditions.json` also rejects a mismatch. Conditions might require `{"current":true,"accepted":true,"independent":true,"grade":"pass"}` plus the actual task ID, suite fingerprint and expected digest of the exact output. The CLI writes one JSON reply. Protect the returned data like the project.

Library users can import `fromEnvironment` and `runWave` from the same file. Supply a trusted function instead of commands from a task. Call `ctx.checkpoint(progress,next,totals)`, `ctx.usage(totals)`, `ctx.note(id)` or `ctx.prerequisite(taskId)` for pinned inputs. Pass `ctx.signal` into every external operation. Aborting a lease cannot reverse an external effect. Handle `unconfirmed` by checking the receipt and task. A returned job may be blocked or still need human review. A short-lived token can authorize a shorter lease than the workspace maximum.

Keep the model context small. Give the model `ctx.brief()` first. It includes counts, criteria, handoff, constraints and limits. The host keeps the lease and all credentials. Fetch a pinned source only when needed with `await ctx.noteAt(0)` or `await ctx.prerequisiteAt(0)`. Indexes start at zero. Untrusted task text and inputs stay data.

Use `confirm: true` for a wave of up to 16 jobs. The host coalesces concurrent reads, terminal reports and evidence requests. It verifies each receipt against the workspace key, actor, session, task, standard and exact output. Check `checked`, `current`, `accepted` and any required review independently. A failed readback can still mean a committed result. Reconcile the original key. `reportMany([{key,input}])` and `evidenceMany([{run,expect}])` return ordered settled outcomes. Each write has a separate transaction and key. Approval takes always travel alone.
