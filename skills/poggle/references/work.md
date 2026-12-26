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
