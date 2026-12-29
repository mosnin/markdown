# Poggle verification record

26 December 2026 · Local release exercises

These runs used synthetic records, isolated identities and a controlled clock where noted. No customer workspace or production load is represented. The fleet exercises ran without a model. A separate retrieval exercise uses synthetic content and recorded model outputs. Times are single observations with local hardware and concurrent work. Use the programs to measure your own workload. A passing exercise describes its stated boundary only.

| Exercise | What was checked | Evidence |
| --- | --- | --- |
| Source transfer | 3,333 shared sources in a 9,999-record package used 15,651,664 bytes and 100 pages. Staging took 1.939 s, project creation and restore 0.910 s, then export and readback 3.770 s. Each source digest matched. The original project grant could not read the copy. | [Library results](evidence/library.json) |
| Dictation | Whisper returned the three expected sentences of a 16.5 s synthetic note. It also returned the exact first sentence in the 5.4 s browser sample. Six racing requests with one recording ID used the allowance once in a separate local test. This does not estimate general recognition accuracy. | [Voice tests](../../../workers/platform/test/voice-edge.test.mjs) |
| 50,000 coordinated tasks | 625 simulated actors with 8 slots reached 5,000 simultaneous leases. 55,974 leases finished 50,000 tasks. The test checked all 1,725 stale submissions, 3,642 repeated writes, 1,557 interruptions, 636 returns, 1,086 failed checks, 970 holds and 5,636 reviews. | [Fleet results](evidence/fleet.json) |
| Shared resources | 5,000 tasks from 64 actors contended for 128 targets across 51 rounds. Active assignments peaked at 128. Every expired assignment was rejected on reuse. Independent SQL counts checked readiness. | [Reservation results](evidence/reservations.json) |
| Broad changes | 100,000 tasks in groups of five depend on one note and standard. Changing the standard took 6.109 s, the note 2.760 s and the goal 1.632 s. The test checked inactive leases, 100,000 reopened rows, 20,000 ready roots and a largest SQL input of 7,001 bytes. | [Impact results](evidence/impact.json) |
| Indexed reads | At 16,000 tasks with 64 shared targets, median focus took 0.828 ms and the ready list took 0.268 ms. Only the first claim was timed. | [Read results](evidence/reads.json) |
| Local HTTP and signed evidence | 32 clients with four slots each completed 1,024 tasks through the compiled Worker. Deliberate bad answers and dropped replies exercised rejection and retry. All 1,024 accepted results were audited. The timed segment excludes setup and the final audit. | [Client results](evidence/clients.json) |

The HTTP exercise measured 40 examples using o200k_base. The median assignment was 219 tokens, the brief was 327 and the complete task 695. These counts exclude client instructions, tool definitions, conversation history and output tokens. Use full evidence when deciding acceptance.

## Repeat

Use Node 24 in [workers/platform](../../../workers/platform) with the locked dependencies. Run under an isolated test user with no production credentials. The first two simulation programs use SQLite without a network or external model. The client program uses a local service binding and real Worker storage. Installing gpt-tokenizer separately is optional for context counts.

~~~sh
npm ci
npm run check
npm run simulate -- 50000 625 8
npm run simulate -- 5000 64 4 128
node --import tsx scripts/fanout.ts 100000
node --import tsx scripts/reads.ts 16000
EDGE_BUNDLE=dist/index.js npm run benchmark -- 1024 32 4
~~~

## Context and runner release

These are local exercises on the implementation at `a5dd670` with the revision 5 inventory. In each HTTP exercise the client sends actual requests to an isolated Worker. It signs receipts and checks results against known integer computations. The harness provides the identities, deliberate faults and independent reviews. The timed segment excludes provisioning and the final audit. Rates vary with local contention and are unsuitable as a production service objective.

| Exercise | Result | Evidence |
| --- | --- | --- |
| Previous client | Two 1,024-task runs took 3,827 observed SDK requests each. The runs accepted 45.41 and 55.75 tasks per second. | [First](evidence/wire-baseline_1.json) · [Second](evidence/wire-baseline_2.json) |
| Batched client | The same 32 hosts with four slots each used 1,498 requests per run, including independent receipts. Rates were 99.44 and 88.55 per second. Both rejected 36 deliberately wrong outputs, recovered 15 interrupted replies and audited 1,024 accepted results. | [First](evidence/wire-release5_1.json) · [Second](evidence/wire-release5_2.json) |
| Wider hosts | 32 hosts with eight slots each completed 4,096 tasks. Of 4,238 executions, 142 wrong answers were rejected. The client recovered 57 interrupted replies. The harness reviewed 241 tasks and audited all 4,096 final results. Peak observed active work in this run was 46. | [Wider run](evidence/wire-release5_4k.json) |
| Search | On 100,000 synthetic tasks and 8,400 notes, a common term took 174.525 ms in the initial full ranking experiment and 1.620 ms in the bounded version. The latter ranks recent matches and independently looks up exact titles. An uncached question took 14.57 ms at the median with synthetic vectors, excluding inference and network time. | [Initial](evidence/retrieve0.json) · [Bounded](evidence/retrieve3.json) |
| Relevance | Real Cloudflare Qwen outputs for 42 synthetic note and question pairs and 14 unrelated questions were quantized and replayed against the Worker. The intended source ranked first 38 times and within three all 42 times. None of the unrelated questions returned a match in this set. These examples shaped the tuning. Validate on independent project examples before relying on a ranking. | [Fixture](../../../workers/platform/test/fixtures/search-corpus.json) · [Checks](../../../workers/platform/test/search-edge.test.mjs) |

On the first batched run, a 40-example sample using o200k_base gave a median 43 tokens for the model-facing assignment, 258 for a host lease, 330 for a brief and 704 for a full task. This compares different projections of the same records. Required source text, tools, instructions and generated answers cost additional tokens. The shorter projection depends on a host that retains the full lease and enforces it.

~~~sh
EDGE_BUNDLE=dist/index.js npm run benchmark -- 4096 32 8
node --import tsx scripts/retrieval.ts 100000 8400
EDGE_BUNDLE=dist/index.js node --import tsx --test test/search-edge.test.mjs
~~~

## Integration checks

- At `a5dd670` the compiled Worker passed 102 checks and the Admetos integration passed 9. The browser covered 19 workflows, including expiry, control, protected changes, mobile scope, project search and the required second-person checks.
- Project services at `1d752bf` passed 55 checks, including a real loopback Neo4j projection. A later revision can add cases. The graph test needs `NEO4J_TEST=1` and its own disposable database. It skips the integration when that flag is absent.
- The cross-repository exercise at Admetos `8974b8e` used local Accounts, Govern, the workspace MCP gateway, the private access Worker and the project Worker. It passed nine tests. It does not install a production app.
- The original Fabric1 client from Pipes `e194e7b` and Symbolic client `26cee9d` processed passing, held and failed outcomes. The integration program also checks a permission denial. Their releases, credentials and target systems remain independently managed.
- Desktop and phone checks use a real browser, local HTTPS, a WebSocket and the compiled application. Sign-in uses the test binding. The published public checks covered S256, a redirect to Admetos, required authentication, readiness, manifest, release checksums and the service telemetry acknowledgement.
- The native application was built and checked separately against local PostgreSQL. Its own operator, collaboration, embedding, file and transcription services need their own configuration. Preserve those sources when shipping the project workspace.

## Workflow execution at 0e7b104

The compiled Worker passed 125 checks. The Admetos chain passed nine and Chromium completed 22 scenarios. The editor, scoped claims, late alarms, missed intervals, source drift, held actions, manual reviews and a retried join were exercised. The trigger used a real local Durable Object alarm. The signed-in browser flows used test identities. The documented example also ran through MCP, an intentional handoff to a second grant, the Node client and a separate reviewer.

Run `EDGE_BUNDLE=dist/index.js npm run workflows -- 96 16 12` from the Worker directory after a dry run build. This is an integer reconciliation fixture. It uses synthetic data and makes zero model calls. Each occurrence totals 32 ledgers, collects 15 subtotals, then validates one final total. The reference uses arithmetic series. The executor adds the approved entries and consumes signed prior outputs. One in five occurrences starts with a deliberate off-by-one error and an operator must authorize correction.

| Local exercise | What changed | Evidence |
| --- | --- | --- |
| Compiled release | 16 concurrent runs with 12 slots each. All 4,608 accepted results and 4,512 prerequisite reads checked. 20 wrong totals were rejected, 20 explicit retries succeeded, 192 duplicate starts reused the same occurrences. The unrelated urgent task stayed queued. The run took 36.01 seconds. | [96 runs](evidence/matrix-96.json) |
| Intermediate paired builds | 48 runs, 12 clients and 8 slots each. Both accepted 2,304 steps after rejecting 10 wrong totals. Reusing exact, unexpired records within one invocation cut SDK checks from 6,884 to 2,394, requests from 2,750 to 2,089 and reply bytes from 41,501,428 to 21,311,892. These are development builds before the final check of the canonical specification. | [Fresh evidence](evidence/matrix-baseline-48.json), [reuse within one invocation](evidence/matrix-memo-48.json) |
| Agent policy controls | 144 generated cases and 894 synthetic trials in each cost scenario. The higher handoff price missed the hypothetical target. These are controls for the five decision policies. They do not qualify a particular model, host or production deployment. | [Design, limits and audited results](agent-evaluation/README.md) |

Production checks separately covered the authorization redirect, denied anonymous commands, Admetos MCP alias, readiness, catalog revision 7 and all 17 downloadable assets. The docs release at `dc1b9b3` matched 95 local resources with 40 topics. Human approval of the design remains open.

## Outcome collection at bdb0bb6

The private receiver at Admetos `0ea6fa5` accepts legacy request minutes and version 2 work counters. The worker release passed 129 tests, 10 cross-service and receiver tests with a real closed minute, and 23 browser scenarios. The full local test uses the Accounts app, its consent and installation paths, both compiled Workers, D1 and the workspace alarm. The browser test used local identity and speech fixtures.

The initial instrumented 1,024-task ledger took 45,802 SQLite changes. The indexed outcome rollup took 38,600, compared with 38,602 on `3e22b17`. Run `node --import tsx scripts/meter-bench.ts 1024` in `workers/platform`. The counter includes SQLite internal changes. It excludes HTTP observations, browser polling and the final remote write. This is not a cost invoice. The rollup reads existing event and expense ranges and freezes the result once, moving most counting off the command path.

On local workerd, two short wire trials of the indexed implementation at 32 runners × 4 slots reached 61.48 and 73.20 accepted tasks/s. Matched runs before the telemetry change reached 48.39 and 71.90. The ranges overlap. In the 4,096-task, 32 × 8 trial the indexed implementation reached 119.75/s and the first instrumented implementation 85.05/s. Every final result was audited. The 4,096-task trial ran before a final eligibility filter on the minute enrollment trigger. Neither the simulations nor CPU time on this host predict production SLAs.

See the [capacity study](capacity/README.md) for the independent evidence, shared-reviewer calendar and late-arrival scenarios. The price assumptions are synthetic. The live console uses the workspace’s own usage reports and a locally entered labor cost.

## Project delivery and effect observation

Run `node --import tsx scripts/stream-bench.ts 4096 32` from `workers/platform`. The in-process SQLite trial uses a synthetic clock and 32 project grants. It checks each payload digest and the entire sequence of confirmed record IDs against 4,096 distinct project writes. It injects uncertainty every 19th batch, expiry every 23rd and replayed confirmations every 29th. The receiver commits each ID once. The test checks every position, receipt digest and chain link. One project wake per recipient was sufficient until the journal drained. That count comes from an update trigger. SQLite total changes also includes unrelated indexing.

| Local delivery path | Confirmations | Confirmation replies lost | Batch retries | Events redelivered | Missed or applied twice | Delivery time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Indexed lookup per event kind](evidence/delivery-slow.json) | 131,072 | 282 | 769 | 12,304 | 0 | 57.93 s |
| [Short range then indexed fallback](evidence/delivery-fast.json) | 131,072 | 282 | 769 | 12,304 | 0 | 15.83 s |

One run per variant on a shared host. Times exclude generation of notes. These numbers do not measure network delivery, production throughput, Cloudflare metering or exactly-once execution of external work. The tests in `test/streams.test.ts` separately insert other projects, private records and unrelated event types across the boundaries of the fast path. `test/stream-edge.test.mjs` checks receiver storage across a restart, stable retransmissions, alarms and scoped grants.

The compiled service integration at [Admetos 2c7d3e2](https://github.com/mosnin/Admetos/blob/2c7d3e2/platform/apps/poggle-access/test/worker.test.ts) uses local Accounts, Events and Poggle bindings. A suite verdict crossed the two workers, entered the event service and returned through a separately scoped graph read. The test rejects private task and output content in that projection. The known public document adapter checks a response or bounded phrase. A controlled transition at Operate additionally needs confirmation of the precise occurrence. Live data exchange requires approval at the owning services.

The signed observation test attaches a session-specific receipt to one case while a blind witness reproduces the original answer. Substituted organization, definition, task or session fails verification. The browser test covers owner publication, member restrictions, retirement and the evidence download. Negative and unavailable observations remain distinguishable.

## Approved processors and independent recalculation

Run from `workers/platform` at `fb590c7` with Node 24. The [SQLite study](evidence/reconciliation-3072.json) runs `node --import tsx scripts/processor-bench.ts 32 96 120 "$NEW_DIR"`, where `NEW_DIR` is a new output directory. Each workflow reconciles two unordered sets of rows by key, computes the same whole-cent total from each eligible subset and requires exact agreement. The expected count and sums are generated before either ledger passes through the processor. One study ran 3,072 workflows, made 368,640 key comparisons, repeated 615 starts, recreated the engine 24 times and checked all 12,288 receipts. Local throughput was 99.87 steps/s. An engine recreation keeps the database. It does not simulate host loss.

For a second check, run `data-pro relate "$NEW_DIR/study.json" --out "$NEW_DIR/study-report"` with Data Pro `0d52c3b`. Repeat for `missing` and `duplicate` using new output directories. [Results and controls](evidence/data-pro-3072.json) include a one-to-one join of the expected and received rows. Check distinct IDs, the file digest and exact equality of each pair in the CSV. Removing one row or adding one repeated key must block the join. The aggregate checksum mixes counts and cents. It has no financial interpretation.

Run `npm run release` then `EDGE_BUNDLE=dist/index.js node scripts/processor-matrix.mjs 96 16`. The [isolated workerd trial](evidence/hosted-96.json) uses a local identity, the real alarm path and the distributed verification code. The trial repeated each start, checked and recalculated all 4,608 outputs, and finished in 52.823 s. At 16 concurrent runs, the 95th percentile was 9.914 s per 48-step run. For one run the verifier used 11 requests and 291,027 bytes. The separate calls used 192 requests and 2,688,590 bytes. These are transfer sizes. Neither trial invoked a model or measured production costs, answer quality on unstructured data or a service-level objective.

[Architecture Pro `3c42e69`](evidence/architecture-9.json) found no cycles after separating pure calculations from the Worker and SDK. Its decision remains **hold** for the catalog JSON import at `shared/catalog.ts`. The inventory includes that JSON, TypeScript resolves it, and the catalog tests compare the generated and served files. The scan cannot resolve that relative JSON module.


## Project history and the team connection

Run `node --import tsx scripts/processor-bench.ts 50 250 128 "$NEW_DIR"` in `workers/platform` on each revision. Use a fresh output directory and repeat the independent Data Pro procedure above. Each trial covers 12,500 finite workflows, 50,000 receipts, 1,600,000 key comparisons, 2,500 repeated starts, 109 engine recreations against the existing store and zero model tokens.

| Shared local SQLite host | Step rate | Elapsed | Median alarm | 95th percentile | Worst alarm |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Baseline at fb590c7](evidence/reconciliation-12500.json) | 41.00/s | 1,219.618 s | 141.92 ms | 372.08 ms | 1,284.55 ms |
| [Indexed at 1aa5bd1](evidence/reconciliation-indexed.json) | 65.12/s | 767.807 s | 69.99 ms | 256.65 ms | 1,398.11 ms |

The [history tests](../../../workers/platform/test/history.test.ts) inspect the query plans and open a populated database twice. The deferred foreign key now locates deliveries by actor and request. Note and prerequisite lookups start with the assigned keys. The [baseline](evidence/data-pro-12500.json) and [indexed](evidence/data-pro-indexed.json) Data Pro checks report the same joined values and the same missing and duplicate blockers. Raw arrival order differs. Both joined CSVs hashed to `191412e09912b01103295487b4c3c255cc4d4fc05b3f099140282fd50e23aa12`. The single worst timing was higher in the indexed trial. Background load varied between trials. These results concern local scale and output equality.

With the compiled edge release, run `node scripts/integrations.mjs` against the [recorded checkouts](evidence/clients-10.json). Fabric1, its earlier Pipes client and Symbolic returned the expected pass, hold and fail decisions. Poggle validated nine signed records with the producer URN and expected output digest. The read-only control stayed ungraded. This verifies the grading contract in isolation. It does not establish a live product connection.

The [Admetos integration test](https://github.com/mosnin/Admetos/blob/b0b5baf/platform/apps/poggle-access/test/worker.test.ts) drives the packaged runner through Accounts, team discovery, token exchange, project readback and a submitted assignment. Two independent approvals leave the operation held after a status check. Grant withdrawal stops the next invocation. These tests use local principals and in-memory Govern decisions. [Architecture Pro](evidence/architecture-10.json) still reports the static catalog JSON resolution limitation, with zero cycles.


## Fleet execution and recovery

The [operator runbook](../../../workers/platform/README.md) covers build, controls, deployment and incident handling. Commit `f713867` installed the shared grading dependencies in the Worker package. A clean clone with only `npm ci` in the platform directory passed the local build, release checks and 193 tests. It omitted the optional database test. The licensed compiled run with loopback Neo4j passed all 194 tests, the Admetos service passed 13 and the browser exercise covered 26 flows. The application used Product Pro's environment selection pattern FR11 to keep the destination visible and discard incompatible selections. Browser checks at 390 and 1,366 pixels downloaded a profile, validated it against the packaged client, rejected an extra credential field and cleared the selection on a project change.

[Compare trials](evidence/fleet-comparison.json) · [Larger exercise](evidence/fleet-16384.json) · [Contract checks](evidence/clients-11.json) · [Recovery decisions](evidence/recovery/summary.json)

From the platform directory build the kit and Worker, then run `npm run fleet -- 512 4 8 210` and `FLEET_MODE=waves npm run fleet -- 512 4 8 210`. The same worker pool receives 512 deterministic ledger sums across four project grants, eight slots each. Every sixteenth executor takes an additional 210 ms. Every thirty-first job including the first sends a deliberately incorrect answer. Every thirty-seventh requires review. Automatic failure takes precedence. Four higher-priority controls with incompatible skills or standards must remain queued. The client checks the signature and expected grade and output for every result. An independent table checks exactly one result per task and the expected tally.

| Trial | Median elapsed | Median client requests | Acceptance, blocked, review |
| --- | ---: | ---: | ---: |
| First pool, immediate refill and individual durable commits | 3.521 s | 568 | 482, 17, 13 |
| Grouped waves | 2.939 s | 296 | 482, 17, 13 |
| Pool with grouped commits and 90 ms refill window | 2.561 s | 297 | 482, 17, 13 |

Three timings per configuration. The comparison alternated order across the final three pairs. The tuned pool reduced median elapsed time by 12.9% relative to waves in this fixture. Both prepared the same number of signed checks. Each journal transition finishes its full synchronous SQLite commit before the next operation is allowed. The earlier 512 and 4,096 trials were made during development. Repeat the larger exercise against the final package with `npm run fleet -- 16384 16 32 350`.

| Tasks | Configured hosts × slots | Maximum in flight | Verified | Accepted | Blocked | Review |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2,048 | 1 × 128 | 67 | 2,048 | 1,927 | 67 | 54 |
| 4,096 | 8 × 16 | 128 | 4,096 | 3,856 | 133 | 107 |
| 16,384 | 16 × 32 | 512 | 16,384 | 15,427 | 529 | 428 |

The last run covered 393,216 integer inputs with zero model calls. It used 8,679 client requests and took 84.405 seconds after setup. The 95th percentile request duration rose to 1,039 ms from 208 ms in the 4,096-task trial. In flight spans callback start through evidence verification. Peak concurrent callbacks were 29 in the largest run. Each host in these trials is a separately granted local client with its own journal on the same machine. The numbers exclude public network latency, provider execution, production admission limits and operator review time. They are not service objectives. Use a small approved canary to select concurrency for a real workload.

[Host interruption tests](../../../workers/platform/test/fleet.test.mjs) terminate a separate process after a committed claim, after executor entry, after a checkpoint and after a committed submission. The tests distinguish a paused assignment from a resumable checkpoint and require independent review for an unresolved write. A retired key cannot race past a committed request. A second local writer cannot take the journal. Gateway holds retain a handle for read-only status checks.

Run `INFORMATION_PRO=/path/to/information-pro npm run recovery` with Information Pro `0c625dd`. The [cases and replayable reports](evidence/recovery) enumerate 72 phase, receipt, lease, checkpoint and handler combinations. Of these, two allow an ordinary start, one allows the explicit checkpoint handler, eight demand verification and 61 hold. Each late-signal control produced a conflicting pair at the deadline. All six reports reproduced. This establishes distinguishability for the stated policy. It grants no permission to operate. [Architecture Pro](evidence/architecture-11.json) found zero cycles in the measured implementation. It retained a hold on the relative static JSON catalog import. TypeScript, the actual Worker build, the catalog test and the public readback checked that dependency independently.

## Revision 12 · Dependency traces and current proof

The source for these tests is [fe2cc67](https://github.com/mosnin/markdown/commit/fe2cc6731bd35060d81078bfb0ba15db866278cc). The [project guide](../../../workers/platform/README.md) lists reproduction commands. Measurements are local wall time on a shared development host with synthetic data. The traversal test uses real Poggle commands on Node SQLite. It does not include geographic network latency. The delivery test uses the compiled Worker and packaged client on workerd. Neither exercise uses a production organization.

### Compare complete coverage before optimizing

The [generator](../../../workers/platform/scripts/trace-matrix.mjs) saves a deterministic numeric plan and the distances and predecessors returned by each host walk. The [independent checker](../../../workers/platform/scripts/trace-oracle.py) uses NetworkX 3.7 to compute shortest distances, compare both sets and check every predecessor against the original edges. Random task IDs can change keyset boundaries and which equally short path is selected. The plan and expected distances stay fixed.

| 10,000 tasks and 39,958 edges | 150 compact reads, p95 | Complete downstream walk | Response JSON |
| --- | ---: | ---: | ---: |
| [Initial implementation](evidence/trace/traces10-timing.json) | 13.97 ms | 212 requests | 7,059,931 bytes |
| [Lookup by task ID](evidence/trace/trace10b-timing.json) | 3.185 ms | 207 requests | 7,053,490 bytes |
| [Packed continuations](evidence/trace/trace10c-timing.json) | 3.069 ms | 56 requests | 2,465,624 bytes |

SQLite initially walked the project index for two task-ID lists. Driving those joins from bounded keys removed the project scans. Packed pages reference parent and child indexes. All three [distance](evidence/trace/traces10-oracle.json), [lookup](evidence/trace/trace10b-oracle.json) and [packed](evidence/trace/trace10c-oracle.json) checks cover 34,873 task positions.

The larger graph has 100,000 tasks and 399,950 edges. Both [runs](evidence/trace/trace100c-oracle.json) [agreed](evidence/trace/trace100final-oracle.json) on 349,873 positions across four walks, including an upstream dependency 440 steps from the target. Of 150 compact calls, 125 returned an explicit limit or depth stop. Keeping a short answer and checking a complete graph are different jobs. Use the host for exhaustive coverage.

The first large run measured [2.30 ms p95](evidence/trace/trace100c-timing.json) on compact reads. The [repeat under concurrent build and test load](evidence/trace/trace100final-timing.json) measured 15.711 ms. Both returned under 2,800 bytes for even the largest default response. A complete 100,000-task downstream walk returned about 25.4 MB. These samples do not establish a production service level.

### Test what a reviewer can conclude

[Structures Pro](https://github.com/mosnin/structures-pro/commit/f9c4c30) compared [11 histories](evidence/trace/decision-case.json) and [63 observation combinations](evidence/trace/decision-report.json). The declared model needs coverage, trusted signatures, exact dependency links, the applicable automated check and confirmation at decision time. A check arriving after commitment cannot resolve a stale decision. This result depends on the histories supplied. Exercise the implementation as well.

The [client tests](../../../workers/platform/test/mcp-client.test.mjs) compare a shared dependency across the API, direct MCP and a simulated team gateway. They withhold confirmation after an omitted prerequisite, a changed source, an incorrect digest or an incomplete trace. [Browser tests](../../../workers/platform/test/browser.mjs) exercise a seven-result chain with two simultaneous readers. A note edit reopens the chain and removes stale summaries from both displays. [Local Neo4j tests](../../../workers/platform/test/graph.test.mjs) change a stored priority and remove a result link while preserving the graph head. Both fail readback. A hosted connection remains separate.

[Architecture Pro](evidence/architecture-12.json) found zero dependency cycles across 85 parsed modules. The review remains on hold for its unresolved relative JSON import. The source adapter resolves the checked-in catalog file and the Worker build and catalog tests exercise it. [Client contracts](evidence/clients-12.json) record the repository revisions and pass, hold and fail results for the Symbolic, Pipes and Fabric1 adapters.

### Follow every outcome to the source

The [delivery exercise](../../../workers/platform/scripts/chain-bench.mjs) reads 24 integers per partition, sums them and checks each output against an independently calculated total. Each reducer consumes the exact accepted run IDs from its lease. A separate read-only grant checks the final artifact and all signed dependencies over REST and direct MCP. A source edit then reopens all affected work.

The [first run](evidence/trace/chain4.json) covered 85 results. The [larger run](evidence/trace/chain16.json) and [release repeat](evidence/trace/chain16final.json) each covered 98,304 inputs, 4,369 accepted results, 4,368 dependency edges and 4,369 reopened tasks. The expected sum was 1,228,800. Both transports returned the same verification digest within each run. No model calls were made. The final host summary was 61 tokens with o200k_base. Checking the full records required 18,385,154 response bytes over REST or 19,401,465 over direct MCP in the repeat.

Initially the stale run check walked every old dependency before declining the result. Checking the expected run on the first page cut post-edit traffic for the two checks, including connection setup, from 18 requests and 460,175 response bytes to five requests and 22,298 response bytes.

The release has 64 capability records, 16 agent skills, 14 MCP tools and 16 approved audio files. The production origin served the same kit as the release build. Its SHA-256 digest was `04b3513ee853848c26b082d5785c589167932c9cef531ec81a45a59c50aca3e1`. A live Admetos PKCE redirect and the public read-only release checks exercise the sign-in boundary. The team gateway and Events exercise used an isolated installation and test identities.

## Revision 13 · Comparisons across Admetos

An Operate task can be complete at the source while the last published graph card still says active. A shared declaration cannot establish current access. A caller may also see a different view of the record from another principal. The comparison host treats these as separate questions.

| Check at f11f4f9 | Finding | Limit |
| --- | --- | --- |
| [Engineering sources](evidence/products/contracts.json) | Ten declarations supplied 77 kinds. Eight named readers matched their product policy and input contract. Real projection checks include Operate status mapping, Orbit compact task identity and Glove structured replies. | The records in the exercises are synthetic. Checkouts do not establish live product installations. |
| [Team gateway](https://github.com/mosnin/Admetos/blob/3925242/platform/apps/mcp/src/gateway.ts) and [integration fixture](https://github.com/mosnin/Admetos/blob/c9e473a/platform/apps/poggle-access/test/products.ts) | Isolated Accounts, agent exchanges, team metadata, policy enforcement, graph events, the released kit and both Workers passed. The integration test inspected a Poggle publication and each product adapter. | Product endpoints are local fixtures. Production registration, operator bindings, the team gateway rollout and owner consent remain separate. |
| Worker and client | 217 tests passed with the compiled Worker and a local Neo4j instance. The private adapter suite passed 13 tests. Both Operate views, ambiguous identity, missing fields, profile overrides, changed declarations, timeout and budget handling have explicit cases. | The service test uses local platform identities. The production check validates public files, sign-in dispatch and access denial. |
| Phone and desktop | All 28 browser exercises passed. A reviewer exported a plan, changed the target, approved a graph condition, checked a named occurrence and exported a signed observation on both sizes. | The browser exercised real Worker storage and live updates with test identities and business records. |
| Product Pro and Architecture Pro | Product Pro recorded 57 nodes, 29 flows, 512 references and no missed removals. Owner review is pending. The Architecture Pro source scan reported no cycles and held the static JSON import in shared/catalog.ts. | A separate compilation and test read the actual catalog and resolved all recorded implementation paths. They do not change the Architecture Pro result. |

### Compare costs at a fixed record count

Run [the matrix](../../../workers/platform/scripts/product-matrix.mjs) after the [source audit](../../../workers/platform/scripts/product-contracts.mjs). Use the application checkout in the contract record, the built release kit, Node 24 and optionally gpt-tokenizer with o200k_base. The harness runs the Admetos gateway locally. It advances the gateway clock between quota windows. These figures measure logical reads and local RPC counts. They do not predict production requests per second or provider latency.

- One host, 32 records, four expectations per record. An [early separate-read trial](evidence/products/separate.json) used 133 RPCs and hit ten throttles. The [released grouping](evidence/products/grouped.json) used 69 RPCs, no throttles and the same number of expectations. Each record was read once at each source. This is a count comparison. The final fixture also uses the upstream Operate category spelling and reports the aggregate verdict.
- [Five hosts over 128 quota windows](evidence/products/normal.json), 59 records per host. There were 151,040 expectations, 78,720 gateway RPCs, 37,760 direct reads and 37,760 graph reads. 128,476 matched and 11,726 differed. All 10,838 unknowns were accounted for by 6,864 stale graph checks and 3,974 mismatched record IDs. The aggregate was 41 tokens. No model ran. The host still receives product data, so keep it inside the approved execution environment.
- [Overload](evidence/products/overload.json), three quota windows, five hosts, 64 records per host. The 3,840 checks included 300 held on throttling. An HTTP 429 can affect multiple conditions and cancel unsent work. There is no automatic route change or broader grant. Counts of in-flight requests can vary.

### Release boundaries

Cloudflare version `0ae6f3b0-4e37-4150-87b8-3b0a8870ae38` served catalog 13, 65 entries, 14 MCP tools and 17 skills. The [kit](https://poggle.admetos.si/skills/poggle-kit.zip) had SHA-256 `a09c117624ee0467f23b89d3ee2b50ba1ed23acad8f0ee27c45136315fc678a4`. [Documentation change 68](https://github.com/mosnin/zeroindex-theme/pull/68) expanded the product section to 53 guides and 33 help answers. All 128 checked public resources matched the build. Current deployments may supersede these release identifiers.

## Revision 14 · Monitoring and response

The [incident exercise](../../../workers/platform/scripts/incident-matrix.mjs) translates outage calendars into UTC minute bins. The workload, histograms, traffic gaps and alert policy belong to this Poggle test. Systems Pro revision `2a43ecd` supplied two calendars. The script checks both SHA-256 values. It uses none of the service's production activity. Reproduce it with [the three local commands](../../../workers/platform/README.md#monitor-work-while-the-workspace-is-closed).

For each history we replayed four traffic patterns and four opening streak lengths. Each hour compared service errors, access denials and latency independently. A rolling calculation using the known counts provided the expected verdicts. The browser preview and the real SQL incident ledger both had to match. We restarted the engine in each hour and redelivered identical and older windows. Traffic from monitoring and a different channel was deliberately noisy.

| Calendar | Histories | Simulated hours | Measured input minutes | Repeated frames | New transitions from repeats |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Local](evidence/incidents/local.json) | 64 | 1,024 | 57,912 | 28,361 | 0 |
| [Systems Pro original](evidence/incidents/routes.json) | 144 | 2,304 | 130,308 | 61,567 | 0 |
| [Systems Pro challenge](evidence/incidents/holdout.json) | 192 | 3,072 | 173,740 | 93,985 | 0 |

The 37,765,456 simulated calls were counts in generated bins. The harness performed 1,085,880 SQL condition evaluations and 1,152,000 preview comparisons. It observed 91,248 opening and recovery events. These measurements do not establish a production request rate or a contractual availability target. No model calls were needed.

### What changes with the threshold

Each comparison uses the same complete four-outage histories. An outage counts as detected when the incident is active for at least one of its minutes. A transient opening occurs outside an outage, on an isolated high minute.

| Consecutive minutes required | Outages detected out of 2,304 | Transient openings |
| ---: | ---: | ---: |
| 1 | 2,304 | 432 |
| 2 | 2,304 | 0 |
| 3 | 1,872 | 0 |
| 5 | 1,152 | 0 |

With the two-minute rule, a gap during the first outage reduced detection to 2,016. The low-volume case detected 1,728 and the irregular data loss case detected 2,061. This is why the editor reports the number of eligible spans alongside missing, quiet and low-volume minutes. A silent channel gives no proof of recovery. Evaluate a missing receipt separately.

### Authority and delivery

The [Worker tests](../../../workers/platform/test/incidents.test.ts) cover strict thresholds, concurrent changes, private event visibility, receipt retries, reviews, UTC rollover and history pagination. The [Admetos fixture](https://github.com/mosnin/Admetos/blob/9adcb53/platform/apps/poggle-access/test/worker.test.ts) uses isolated identities, an idle Worker alarm and local D1. It exercised a pending review with the browser closed, an acknowledgement and a deliberate rule shutdown. The exported Admetos counters had neither incident IDs nor the reviewing principal. A separate browser exercise created a real reservation in the local Worker, observed it on a second device, acknowledged the opening and verified that a member could not see it. The editor test uses a synthetic one-hour history so sample gaps can be repeated.

The [Architecture Pro report](evidence/architecture-14.json) found no cycles in the engine and client dependency scan. It still flags the relative JSON catalog import. The scan stages the file and checks its path, but the analyzer resolves JavaScript and TypeScript. The actual compiler, catalog tests and release verifier check the JSON. The separate owner review is open.

### Release checks

- [Poggle `20a13ed`](https://github.com/mosnin/markdown/commit/20a13ed) passed 224 tests with the compiled Worker, including a local Neo4j projection. An isolated checkout passed 223 tests and skipped the optional live graph case. All 29 browser scenarios passed in the release build. The private [Admetos receiver](https://github.com/mosnin/Admetos/commit/9adcb53) passed 14 tests.
- Cloudflare activated the private receiver `80d7dfd0-84f3-4423-b3d7-7f797016025b` before the public Worker `e5c02596-349f-45f8-af40-680ddd469e81`. Browser and preview URLs on the private receiver stayed disabled. The public release verifier checked 66 capabilities, 14 MCP declarations, 17 skills, 24 downloadable files, the SHA-256 of the kit and the Admetos PKCE redirect. Unauthenticated calls did not return project data.
- [Documentation change 72](https://github.com/mosnin/zeroindex-theme/pull/72) published 54 Poggle guides. All 130 checked URLs matched the local files. The complete docs suite against the moving product checkouts also reported two independent differences in Glove and Scalar skill files. The Poggle navigation, exports, examples and release checks passed.
- The browser client registration and the workspace service installation have separate lifecycles. Team events, delegated calls and upstream claims still depend on an active operator registration, workspace consent and the corresponding product credentials. No customer authorization or production load was simulated on the live service.


## Revision 15 · Service access

A signed-in owner can have an active browser session while the app registration, team gateway and machine scopes are still absent. [Service access](https://docs.admetos.si/poggle/activation) gives each decision its own evidence. Its result never grants authority.

| Question | Confirmation | Still required |
| --- | --- | --- |
| Can a project runner receive work? | Local workspace policy, project state and an unexpired work grant | Recheck that exact runner with `doctor`, inspect its permissions and confirm a current assignment |
| Does Accounts list the team tools? | Compare deployed declarations with registration, approved policy and the current catalog | Gateway configuration, consent and execution policy under the intended user or agent |
| Can the team mount answer? | Bounded public discovery matching the resource, issuer and context scopes | An authorized team request |
| Has Accounts authorized an Events scope? | A fresh scoped service token checked inside the private receiver | The source observation or destination acknowledgement |

### Decision coverage

Run `node --import tsx scripts/service-matrix.mjs` from the platform directory. The [simulation](evidence/service-matrix.json) enumerates 18 Boolean inputs with 262,144 assignments. A separate list of prerequisites is compared with all 1,310,720 display decisions. The tool exercise checks every subset of the 14 declarations under both delegated identities, then duplicates, unrelated names, pending approval, invalid policy and changed declarations. Only the two complete sets passed. There were no mismatches across 32,830 tool comparisons. This tests classification without network or model calls. It measures neither issuer availability nor fleet throughput.

The [private tests](https://github.com/mosnin/Admetos/tree/5168528/platform/apps/poggle-access/test) integrate local Accounts, the team gateway, the private receiver, the public Worker and an Events fixture. Removing approvals cleared every aligned tool. Restoring them restored the current catalog. Testing either scope left the other unchecked, and the service tests sent no Events request. A second test included the live alarm, acknowledgement, private monitoring and revocation. The production Accounts directory still showed zero Poggle service clients at the release check. Browser registration is separate.

Product Pro originally found two indistinguishable return paths. The [sign-in change](https://github.com/mosnin/markdown/commit/c030832) now preserves only a named service path and project pointer. The browser test confirms the selected project after sign-in and requires a new selection if it is unavailable. The [Architecture Pro scan](evidence/architecture-15.json) found no cycles. It continues to report the JSON catalog import as unresolved. Source validation, the TypeScript build, catalog tests and release checks cover that import separately.


### Release checks

- [Poggle c030832](https://github.com/mosnin/markdown/commit/c030832) passed all 226 Worker tests, including local Neo4j verification. The separate checkout passed 225 tests and skipped the optional graph projection. All 30 browser flows and 16 private-service tests passed.
- Cloudflare activated the private receiver `bd440e71-3359-44e6-a88f-64952f44e958` before the public Worker `8e5a98ae-4329-47b6-9954-9db659ca22a6`. The release check confirmed 67 capabilities, 14 MCP declarations, 17 skills, 24 matching files and S256 at Admetos sign-in. Unauthenticated calls to both direct MCP routes and the command API returned 401.
- [Documentation change 74](https://github.com/mosnin/zeroindex-theme/pull/74) published 55 guides. All 132 checked resources were byte-identical. The site passed mobile, desktop and static rendering. All 37 documentation tests passed with the published Scalar reference at `1287081`. Testing the newer Scalar application at `dea7417` independently reported one missing Scalar skill in the shared docs.

## Revision 16 · Portable decision history

[Implementation](https://github.com/mosnin/markdown/commit/6369009) · [Guide](https://docs.admetos.si/poggle/result-archive) · [Measurements](evidence/history/chain.json) · [Test cases](../../../workers/platform/test/result-file.test.mjs)

### What a recipient can decide

Information Pro at `0c625dd` evaluated eight specified delivery histories. [A file alone](evidence/history/file.json) put several incompatible decisions in the same observable class. [Its result](evidence/history/file-result.json) was infeasible. With [a separate current check](evidence/history/compared.json), [six classes](evidence/history/compared-result.json) each had an admissible choice, including waiting when current evidence was unavailable. This finite model grants no authority.

The browser and kit now report history independently from current acceptance. A manual step needs its independent decision and explicit permission in the verification policy. A browser import stays on the device. Only an explicitly included final artifact can be extracted. The offline reader uses the expected scope, task, run and trusted key from outside the file.

### Equal work at a fixed delay

Run `EDGE_BUNDLE=dist/index.js node scripts/chain-bench.mjs 16 65` with the release kit. Four local runners consumed 98,304 input values in 4,096 groups from one versioned note and aggregated the results to 1,228,800. Each of 4,369 accepted runs had a passing standard. All 4,368 edges and all decisions agreed between API, MCP and the exported files. A change to the source reopened all 4,369 tasks. Live confirmation failed while the old archive remained verifiable.

| Transport and export settings | Requests | Archive bytes | Export | Offline check |
| --- | ---: | ---: | ---: | ---: |
| API, 12 per page, one read at a time | 366 | 4,461,046 | 28,915 ms | 201 ms |
| API, 24 per page, up to four reads | 185 | 4,357,513 | 6,050 ms | 167 ms |
| Direct MCP, 24 per page, up to four reads | 188 | 4,357,513 | 5,787 ms | 145 ms |

The fixture adds 65 ms per archive request. These are single local workerd measurements with synthetic data. Team gateway reads remain sequential for approval handling. The summary measured 71 tokens with `o200k_base`. No model calls ran. Use `maxTasks:4369` for this particular exercise. Real work depends on grant ceilings, network costs, approval latency, result size, graph shape and source changes.

### Interruption and coverage

Tests exercise a full 24-input frontier with out-of-order responses, budget exhaustion, cancellation on the last response, three interrupted sibling reads, mixed cursors, unrelated results, wrong workspaces, duplicate pages, missing inputs and a changed output. A new CLI file is published only after complete verification. In the two-screen exercise a changed source removed live confirmation on both screens.

Architecture Pro at `3c42e69` reported zero cycles across the parsed Worker and host files. It held its conclusion on the catalog JSON import and the new TypeScript module declaration extension. The TypeScript build resolves both. Catalog tests separately check the route, command and implementation for every record.

### Release checks

- [Revision 16](https://github.com/mosnin/markdown/commit/6369009) passed 230 Worker tests with local Neo4j, 31 browser flows, 16 private receiver tests and the combined local product, metrics and incident round trip. A fresh source checkout passed 229 tests with the optional database test skipped.
- Cloudflare activated `246066d3-4fca-4239-b329-0f954ca756b5`. The public checks confirmed the Admetos redirect with S256, 68 catalog records, 14 MCP declarations, 18 skills and 25 matching kit resources. Public and workspace MCP discovery remain separate from approval or proof of work by a live member.
- [Documentation change 77](https://github.com/mosnin/zeroindex-theme/pull/77) published 56 guides. All 135 checked production resources matched the local build. All 38 documentation tests passed using the reviewed Scalar revision `1287081`. The newer Scalar repository still expects a separate skill which is absent from the documentation tree.

## Revision 17 · Work paths for people and agents

The [release source](https://github.com/mosnin/markdown/commit/1210e7d) and [inventory](https://github.com/mosnin/markdown/commit/380809d) cover 71 capabilities and 34 procedures. Product Pro exercised 65 components, 34 ordinary paths, 34 recoveries, 34 contradictions, 17 handoffs, 16 returns and 589 references. It reported no missed cases. The design decision remains with the owner.

### Context per question

One project reader sent 435 queries through each transport using the release kit against local workerd. The API used 34 requests and MCP used 37 including setup. The returned data matched for every query. For each operation we compared its direct lookup with the first linked capability including all of its bindings. Each operation contributes once, including those without a project tool.

| Returned JSON | Examples | Mean tokens | Largest |
| --- | ---: | ---: | ---: |
| One match by path title | 34 | 34.8 | 39 |
| Full path | 34 | 221.3 | 309 |
| Start | 34 | 64.5 | 77 |
| Decision | 34 | 53.9 | 75 |
| Recovery | 34 | 61.4 | 95 |
| First capability with bindings, by operation | 104 | 150.6 | 216 |
| Single operation | 104 | 29.4 | 46 |

Sizes use `o200k_base` over each compact response object. Connection traffic, questions, discovery schemas, skill instructions and any host or model overhead are excluded. The procedure test also resolves all 19 skills, 71 capability IDs and every minimum tool scope against the read grant. Discovery cannot authorize an operation. Team approval behavior has its own integration test.

### Review the reference

Install the locked dependencies and build the Worker in [the platform directory](../../../workers/platform). Use an optional external installation of `gpt-tokenizer` on `NODE_PATH` to measure tokens. The script reports bytes if unavailable.

~~~sh
EDGE_BUNDLE=dist/index.js node scripts/path-bench.mjs
node scripts/reader-matrix.mjs --sources
~~~

Chromium opened the downloaded document with networking disabled at 1440, 1024, 375 and 320 pixels. Each run visited 837 entries, expanded 262 sections and checked 3,905 internal links. No requests, overflows or page errors were observed. The release check verified 232 distinct Git blobs. This checks the content and its source revisions. A reference alone says nothing about availability in a particular organization.

Architecture Pro reported no cycles in the parsed sources. Its verdict remains on hold for two JSON imports and an unsupported `.mts` declaration. TypeScript and the compiled tests resolve these files. The current product contracts also matched Glove `9092926`, Scalar `10cddad` and Stored `7b1681a`.

### Release checks

- Revision 17 passed 237 compiled Worker tests including local Neo4j, 33 browser flows and 16 access tests. The separate local test using the Accounts, product, incident and telemetry paths passed after 188 seconds. The clean checkout rebuilt the same public map and kit and passed 236 tests with only the optional database check skipped.
- Cloudflare activated `fc48a5ce-032d-4cc3-b94e-863faf5782b8`. Public checks verified Admetos S256 sign-in, unauthenticated denials, readiness, 14 tool declarations and 26 matching kit resources. An initial kit download returned the preceding version during rollout. Subsequent reads and the public checksum confirmed `3230c9dba751282cdf225938a320823847e06b2d551b6b726e2eb88a245578ce`. Check the archive and its published checksum together before updating a runner.
- [Documentation change 80](https://github.com/mosnin/zeroindex-theme/pull/80) published 57 guides and 37 help questions. All 138 checked public responses matched the build. The desktop, phone and no-script checks passed. The repository build and Poggle tests passed. The optional cross-product suite reported two unrelated differences between existing documentation and the later Glove `4fa5541` and Scalar `10cddad` sources. Poggle's integration checks against those product interfaces passed.


## Evidence grading and independent calculation

[Revision 18](https://github.com/mosnin/markdown/commit/0001cf1ae82c1ff381f7d9d50a445276ef4c624c) connects the [Agent Core Pro reference](https://github.com/mosnin/agent-core-pro/tree/89032f3b99e2bc22b1795d90995b0d96d647a344) with a required case in the existing standard. The [published procedure](https://docs.admetos.si/poggle/rubrics) distinguishes a grade from acceptance. The packet contains full-text material and requires explicit export.

- Run `scripts/rubric-matrix.mjs` against the separate Python reference. One million synthetic packets yielded 586,633 passes, 327,805 failures and 85,562 reviews. The two implementations agreed on the decisions, fingerprints, 5,090,910 criterion results and 5,000,000 source locations. A failed mandatory check stopped 11,773 cases above the percentage threshold. These are generated calculation cases without model calls. They do not measure the factual accuracy of a model.
- In `test/processors.test.ts` an alarm computed three balances. The approved input passed, a wrong value failed even at 90%, a missing field held the result, and the join remained queued. The telemetry window showed one pass, one failure and one hold. No material was added to the measurement.
- Run `scripts/rubric-bench.mjs 4096 65` with a local compiled Worker and the distributed kit. Four identities with 16 slots each produced 4,096 task results from eight shared ledgers and a control result. API and MCP agreed on every signed calculation. The expected distribution was 3,328 accepted, 256 required failures, 256 unresolved judgments and 256 awaiting a reviewer. All four example files matched their packet digests and the Python CLI verdict. Revising one input reopened 512 tasks. The client withheld eight of the 64 sampled records. No model calls or live grants were used.

### Matched read comparison

These timings include 65 ms of simulated network delay per request, 64 records and up to 16 concurrent reviews. Each grouped run still verifies a fresh closing receipt for every result. Measurements are from local runs with other test jobs active. Reduced request volume was consistent. Latency depended on machine load.

| Transport | Requests for 64 individual checks | Requests for 64 grouped checks | Response bytes, individual → grouped | First trial, individual → grouped | Final trial, individual → grouped |
| --- | ---: | ---: | ---: | ---: | ---: |
| API | 320 | 28 | 1,025,544 → 656,988 | 2,218 → 1,654 ms | 2,446 → 2,500 ms |
| MCP | 320 | 28 | 1,128,688 → 703,856 | 2,467 → 1,825 ms | 2,562 → 2,153 ms |

The 64-record exception summary occupied 57 tokens with o200k_base. The 886 path and capability reads on the two transports took 34 API and 37 MCP requests. A decision averaged 54.3 tokens, a first step 64.9, recovery 62 and a complete path 222.8. These numbers describe the response content. Client prompts and protocol framing will add cost.

### Release checks

- The Product Pro inventory covers 67 components, 35 decision paths, 83 evidence records and 596 implementation references. The owner design decision remains open. The offline reader resolved 233 source files, 853 records and 4,045 links at 1,440, 1,024, 375 and 320 pixels without a network request.
- Architecture Pro 3c42e69 flagged two unresolved source JSON imports and an unsupported declaration extension. The separate ESM analysis matched 100 executable modules and 308 import references to the source build. It reported zero cycles, unresolved functions and policy violations. Six other source inputs are identified separately in the emitted inventory.
- All 248 compiled Worker tests passed with local Neo4j. A fresh checkout passed 247 with the optional database test skipped. The final browser run covered 34 flows including canceling an export on navigation. All 16 private checks passed, as did the additional local Accounts, team product, incident and metrics integration. Live installation and workspace approval require separate authority.
- Cloudflare activated `592147f6-4c51-4b43-8e3f-fb493a0c877d`. The live 72-action catalog, 14 tools, 20 skills and agent kit matched the release. The kit SHA-256 is `e812a745004b013460577d17dc8b40f068048fdc2f3747af9c09227da2e66c7a`. Sign-in redirected to Admetos with S256, unauthenticated calls were denied and the next central telemetry window included the checks.
- [Docs change 84](https://github.com/mosnin/zeroindex-theme/pull/84) published 58 guides and 38 help questions. All 141 checked Poggle resources matched the build. The 39 documentation tests passed with the reviewed Scalar source. The newer Scalar checkout also asks for an unpublished skill.


## Revision 19 · Approved evidence readings

The [implementation](https://github.com/mosnin/markdown/commit/7fda1e10c2285580b0e7c4fc7c13fb547fa6f684) and [inventory](https://github.com/mosnin/markdown/commit/c590bcc0c4f177cdff7fe8346ddb6a1fd9b4e690) separate three checks. Were the lines copied accurately? Did they answer the question? Did an independent person accept them? Only the first can be inferred from an exact match. The reader starts disabled.

### Model evaluation

These were small, synthetic Cloudflare Workers AI runs using `@cf/zai-org/glm-4.7-flash`, temperature zero, constrained output and no tools. The service received the same serialized messages and request options the Worker constructs. A separate workerd fixture exercised the alarm, AI binding interface and signed lifecycle with fixed replies. No customer records were used.

| Set | Cases | Complete selections within the deadline | Wrong lines | Missing lines | Median / p95 / max ms | Estimated µUSD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial wording, 20 seconds | 48 | 40 | 7 | 1 | 444 / 4,105 / 21,694 | 1,722 |
| Revised instructions, 20 seconds | 48 | 46 | 0 | 0 | 428 / 7,060 / 21,457 | 1,988 |
| Fresh validation, 25 seconds | 48 | 44 | 3 | 3 | 396 / 2,504 / 14,472 | 2,307 |

A larger selection test prompted stricter examples about partial matches. Two correct replies arrived after 20 seconds in the second run. The shipped 25-second limit would admit them. The validation cases were separate from the examples used to tune the instructions. They contained 16 questions, each in three arrangements of 12, 24 or 64 lines. The reader abstained on all 15 negative cases. It returned 45 exact quotations, of which 42 were relevant. It found 42 of the 45 expected lines. Answer sets varied with wording and position. Do not use these figures to guarantee quality on other material.

Elapsed time includes the Cloudflare API path. The per-call price estimate uses $0.0605 per million input tokens and $0.40 per million output tokens. It excludes platform costs, account allowances and human review. From `workers/platform`, reproduce the selected IDs and scoring offline.

~~~sh
npm run reader:study -- --score test/fixtures/reading-calibration.json
npm run reader:study -- --score test/fixtures/reading-validation.json --validation
node --import tsx --test test/reader-study.test.mjs
npm run readers
~~~

### Accounting and recovery

The [local exercise](evidence/readers-19.json) issued 5,120 jobs across eight projects, sixteen runs per project and forty steps per run. It reopened the engine 102 times over the same SQLite database and submitted synthetic replies in reverse order in groups of four. The daily ceiling held at 5,000 attempts. The remaining 120 started on the next UTC day. For 4,771 submissions, simulated reviewers accepted 1,127, returned 252 and left the rest awaiting review. Of 349 stopped jobs, 136 found no supporting lines, 114 returned invalid selections and 99 could not confirm usage, including 47 expired calls. No request was repeated by the scheduler.

Measured usage was 4,315,245 input tokens and 52,722 output tokens. Per-call microdollar estimates added to $0.284665. Rounding each project-day up to cents yielded $0.33. Unconfirmed calls consumed another $0.99 in reservations for a total of $1.32. The simulated engine processed 80 calls per second locally. This excludes inference and network time. All 32 monitoring windows reconciled to the task, accounting and decision totals. Tests also cover cancellation during a call, new funding, a workspace pause, lost usage across midnight, stale approval generations, source edits and repeated receipts.

### Release verification

- Product Pro checked 70 components, 36 paths, 90 facts and 608 references. The owner decision is open. Architecture Pro still reports the unsupported declaration extension and its two source imports. Separate runtime analysis agreed on 104 modules and 340 dependencies.
- All 261 compiled Worker tests passed with local Neo4j. A new checkout passed 260 and skipped the optional database exercise. The private receiver passed 17 tests. The path directory made 902 reads in 34 API and 37 MCP requests. Search results used a median of 35 tokens and p95 of 39 with o200k_base. These counts exclude the transport, prompts, schemas and instructions.
- The offline product map covered 234 source files and 4,215 links at each of 320, 375, 1,024 and 1,440 pixels. The agent and browser tests checked human approval, a compact decision, exact source replay and the current workflow.

- All 35 Chromium flows passed against the compiled application. The integrated local test covered Accounts, installation, delegated calls, signed monitoring receipts, incident handling and evidence reading in a single environment. The separate Admetos plugin procedure is in Pro at `54d845c`.
- On 27 December the private Admetos receiver at `50d087e` served version `6ae4a0c5-8691-4767-ad10-40f12992e167`. The public deployment of `c590bcc` served version `654361fb-44d1-4f1d-8f72-974a4e09100e` at 100%. The signed-out checks covered readiness, the Admetos PKCE redirect and refusal of unauthenticated commands. Both map downloads matched the local build. The 21-skill kit matched SHA-256 `77db0e2a59c7d11a056228c91f03f2f22816fcdb67d80d06cae7764630baad37`.
- Published [docs #87](https://github.com/mosnin/zeroindex-theme/pull/87). All 144 checked public resources matched, including the reader guide. Desktop, mobile and script-free navigation passed. The complete docs suite passed with Scalar `1287081`. With Scalar `72b3820`, 38 of 39 passed because the separate Scalar records skill is missing. Both Poggle checks passed with both checkouts.
- These checks did not install a production organization, exercise a production member or machine identity, or transmit a customer source to the model. The public site and kit are available. The Admetos application registration, organization decision and external service permissions still require their respective owners.

## Revision 20 · Workflow deadlines and product rehearsals

Estimate a first pass with shared staff, exclusive targets, prerequisite reviews and limited work periods. A checked manual start rechecks the expected revision, budget and staffing assumptions before committing. Confirm the historical schedule against the independently pinned workspace key. Starting a run neither reserves future capacity nor establishes a delivery time.

### Scheduling

[Full measurements](evidence/capacity-20.json) include the original unresolved case, commands, seeds and local timings. The first comparison exhausted its search budget on one impossible case. After equivalent states were reused, all 262,144 calibration decisions and 1,048,576 fresh validation decisions agreed with the independent minute enumerator. The latter included 347,466 feasible examples. The small finite comparison against Structures Pro at `f9c4c30` checked 121,321 assignments across 4,096 examples, including 2,276 with no placement. More complex inputs can still return unresolved. Across 512 local runs of a 48-step workflow with 144 phases, the median was 3.905 ms and p95 was 6.981 ms. These measurements exclude network time, model calls, external queues, retries and production load.

### Integration findings

- The active Fabric1 grader at `582b1d1` correctly withheld a grade when the product response lacked a named subject and a structured suite. The standalone HTTP response now follows the native product shape and also includes `suite_slug`. Commands, saved runs and signed records retain their original slug. An idempotent retry preserves the original suite identity after a new revision is published.
- Rechecked Fabric1 `5255cf9`, Pipes `e194e7b` and Symbolic `26cee9d` against Poggle `dc29da7` and Admetos `b043bd6`. The adapter test checked nine signed pass, hold and fail decisions plus three paired rehearsals. An aggregate improvement that lost a previous success failed. A corrected journal still held the producing application after a passing grade. No live workflow was activated.
- The product declarations cover 78 record kinds across ten products, with nine direct checks in eight of them, including the Fabric1 sweep. The local 32-record mixed run included 113 matches, nine differences, six unresolved fields and one credential exchange. A compact summary occupied 35 o200k_base tokens. No model ran. The path exercise made 460 reads on each of the API and direct MCP. Directory search averaged 35.1 response tokens on the API. The credentialed team path was exercised locally.

### Release verification

- Product Pro checked 73 components, 37 paths, 95 facts and 616 operation references. Owner design review remains open. Architecture Pro matched the 108 emitted modules and 353 dependencies without cycles or rule violations. The raw scanner still holds on TypeScript declaration and JSON inputs.
- All 270 compiled tests passed with local Neo4j. A separate clean clone at `e3f8ed6` passed 269 tests and skipped the optional database. All 17 private tests and the integrated Accounts, gateway, Events, reading, incident and receipt exercise passed locally. Chromium passed 36 application flows. The independent reader matched 235 source files and checked 895 entries and 4,339 links at each of four widths with zero network requests.
- On 28 December 2026 Cloudflare routed all traffic to `9c1a76fc-9c0c-4fe6-9e3e-f455c0fadf6e`. Private receiver `6ae4a0c5-8691-4767-ad10-40f12992e167` remained unchanged. Verified the 74-action map, 14 tool declarations, 22 skills, downloaded kit, HTML and JSON, denial without credentials and Admetos S256 login start. The 23:38 UTC Admetos aggregate showed two browser identity calls, two maintenance checks, six expected refusals and no errors.
- [Documentation #134](https://github.com/mosnin/zeroindex-theme/pull/134) published at `2a10e3d`. Both Poggle tests and the executable examples passed. All 147 checked public resources matched the reviewed build. The full checkout comparison also tracks unrelated Fabric1 and Scalar skill changes. A live customer login, installation, production grant and remote graph still require separately approved connections.

## 29 December 2026 · Revision 21 · Verify a runner

- The [implementation](https://github.com/mosnin/markdown/commit/c12618eece77956773533e49462df5bf579c83d7) and [private Admetos receiver](https://github.com/mosnin/Admetos/commit/2ee76b670c557f96984c02a3fabfd3d0720316a5) use the actual connection and Worker version. The [Admetos operator procedure](https://github.com/mosnin/pro/blob/fdc3a3ea7d5e920af90b1e498c756d3590ec6cd1/admetos/plugin/skills/project-work/SKILL.md) keeps credentials on the assigned host.
- A local test used two Admetos Accounts users and a Govern agent. The host verified the grant, signed source observation, admission schedule and result. A runner without planning permission had no launch stamp. The administrator started the checked workflow. The sponsor could not approve the submission. A second browser identity accepted it and the kit compared the signed archive to live work. Changed records, altered archives, a changed key, expiry, pauses and withdrawal were also checked. Signed JSON evidence passes through the existing gateway filters without changing their credential handling.
- All 275 compiled tests passed with local Neo4j. The clean checkout at `a53d51a` passed 274 and skipped the optional graph test. The private receiver passed 18 integration tests and four operator checks. A separate 236-second local trial included Accounts, MCP, approvals, Events, product contracts, model fixtures, incident transitions and delivered metrics. All 37 browser flows passed. The offline reader checked 912 records per width, four widths and 237 source files without network requests. Across 469 bounded reads on each interface, API used 34 requests and MCP used 37. A path search returned at most 40 response tokens under o200k_base.
- Product Pro checked 76 components, 38 paths, 100 findings and 623 operations. The owner design decision is open. Architecture Pro found no cycles or violations in 112 emitted modules and 369 dependencies. Its raw source review still reports two JSON imports and an unsupported declaration extension.
- The [deployment exercise](https://github.com/mosnin/Admetos/tree/2ee76b6/platform/apps/poggle-access/ops) compared 786,432 decisions over 131,072 combinations. No scenario could approve a workspace. A local SQLite trial on 150,000 historical records and 4,999 live grants preserved all nine query results before migration, after applying it twice and after gathering statistics. Median project lookup in this trial changed from 33.89 ms to 0.074 ms. The added indexes occupied 8,888,320 bytes. These timings are local and exclude provider and network cost.
- Applied the three additive grant indexes only to the Poggle control database. Cloudflare D1 selected project-expiry, history-cursor and organization-expiry indexes for six reviewed plans. The migration preserved the empty grant table. Public Worker `8686d562-985e-43af-ab9e-55a330e71707` and private Worker `4d97bd48-2dbf-4866-91bc-248b37c5b36e` received 100% traffic. The first request during propagation still saw the previous map. The complete rerun matched the version before and after the checks, 75 actions, 14 tools, 23 skills, 30 files, S256 redirect and protected endpoints. Admetos received the 00:11 UTC service identity window.
- At 00:12 UTC, 34 of 41 deployment checks were confirmed. Direct, fleet and hosted configuration passed. Team MCP required registration, the Accounts MCP resource, gateway identity and routing. Events required registration and a service identity. Operate additionally required its occurrence proof connection. These are short-lived deployment observations. The production organization, member sign-in, scopes, real runner, model authorization, external graph and work acceptance still require their own verification.
- [Documentation #138](https://github.com/mosnin/zeroindex-theme/pull/138) published at `4641dae`. The build included 61 Poggle guides and 41 help entries. All 150 checked live resources matched the release bytes. Documented examples ran against the compiled app and kit. The 40-test site suite passed with Glove `80fc375`. Its newer checkout `0bd0f06` introduced an unrelated skill link mismatch in the Glove test.

## 29 December 2026 · Revision 22 · Compare retained telemetry

- The [workspace release](https://github.com/mosnin/markdown/commit/138d51d5ae4484ed9fbdecafe77a7bc0be12317a) and [Admetos receiver](https://github.com/mosnin/Admetos/commit/149acaf978a914dcefd71de8fe7d07ce7d55a7ce) read the same closed range. Only an authenticated owner or administrator can request a signed comparison. Local checks reject changed periods, totals, signatures, release pins and keys. The offline verifier passes only when every observed minute agrees and at least one minute was observed.
- The local baseline and Systems Pro route protocol and challenge at `2a43ecd` covered 400 synthetic hours, 2,329,557 simulated calls, 21,818 observed windows and 32,400 overlapping comparisons. All 2,422 lost acknowledgements recovered across 1,876 restarts with no extra stored window. All 400 complete histories matched. Removing a retained window in each required review. The 13,536,000 minute classifications include repeated and silent minutes. They do not represent production volume.
- A synthetic day in local SQLite exercised 1,440 distinct windows representing 360 million calls in 25 categories per minute. The retained list used 109,488 bytes and the receiver issued 16 range queries, the same count as the chart. The integrated restore drill excluded a changed row from totals and stopped reporting agreement until the original was restored. Truncation, incomplete responses and unsafe numeric totals cannot return a signed match.
- Product Pro checked 79 components, 39 paths, 105 findings and 629 references. The owner design decision is open. Architecture Pro matched 114 emitted modules and 379 dependencies with no cycle or violation. The source scan still holds for two JSON imports and the declaration file. The offline reader checked 239 source files and 4,590 links per width across four widths without a network request. The path exercise completed 477 reads in 34 API requests and 37 direct MCP requests. The longest search reply was 40 o200k_base tokens.
- All 279 compiled tests passed with local Neo4j, all 21 receiver tests and four operator checks passed and all 37 Chromium journeys completed. A clean checkout at `9db6336` passed 278 and skipped optional Neo4j. The combined local run with real Accounts code, gateway, Govern and isolated product fixtures completed the reader, incident, receipt and product checks. No live customer identity or product data was used.
- Cloudflare routed all traffic to `53f592d3-45ee-4307-8174-028c370f888b` and private receiver `045998d7-0a7c-49f1-8fb8-9594c74f5dde`. Early checks rejected mixed deployment files. The subsequent production check matched the entire release, including 24 skills, the kit, map and Admetos authorization redirect. At 00:35 UTC the service partition contained the 00:34 identity window. Direct, fleet and hosted configuration passed. The same seven deployment prerequisites held team MCP, Events and Operate. Workspace acceptance remains separate.
- [Docs change 142](https://github.com/mosnin/zeroindex-theme/pull/142) published at `f17f2cf`. After combining with the Glove guide update, all 42 tests passed. The build included 62 Poggle guides and 42 help entries. All 153 production resources matched. Desktop, phone and script-free navigation passed, as did the executable examples and the signed comparison from the kit. [Project hosts](https://github.com/mosnin/pro/commit/7c3c6f8) use a separate verification step.

## 29 December 2026 · Revision 23 · Review reads before dispatch

- [Workspace and kit](https://github.com/mosnin/markdown/commit/a3349981cca031b4e57e8598a5d8aa0c8242554d) and [Admetos integration tests](https://github.com/mosnin/Admetos/commit/4f5e65869022177f9e551143b5b187cf2310f075). The narrow Scalar adapter incorporates [the original projection request](https://github.com/mosnin/markdown/pull/31). [Pinned sources and outcomes](evidence/source-review/trials.json) cover ten catalog products, 78 kinds and nine direct reads. The Scalar release branch at `3b574eb` supports the compact view. Main at `2e2b421` still requires an upgrade.
- Run `npm run sources -- 8192 /path/to/new-directory` in the platform package. The oracle evaluated every comparison separately. The kit shared pages only for the same direction and source. It made 537,698 synthetic page reads against 2,531,575 independent reads. The 1,440,832 decisions agreed, including 1,680 batches with interrupted pages. Summaries took up to 46 tokens with the optional o200k_base tokenizer. This is a request count comparison. It does not measure provider latency.
- Data Pro `0d52c3b` ran the generated campaign and reproduced the [hold](evidence/source-review/decision.json). Removing the whole interrupted cohort leaves too little information to decide. The observed cohort itself is synthetic. Do not use this exercise alone to predict a production saving.
- The compiled Admetos gateway with synthetic identities and data served eight rounds with four principals and 32 records per principal. Out of 4,096 checks, 3,486 matched, 318 differed and 292 stayed unknown. No requests hit a rate limit. At five principals and 64 records per principal for four rounds, 400 of 5,120 decisions stayed unknown because of rate limits. Read limits exclude discovery, project and protocol calls. Each team needs to count its other traffic as well.
- `npm run sources:scalar` ran the Scalar ORM against a private PostgreSQL socket with 48 companies and 1,332 synthetic contacts. The projection returned 4,912 bytes compared with 940,537 bytes from full company reads. Two fields per company took 48 record calls. The old shape stopped before a record request. All 19 upstream workbook database tests also passed. No deployed customer data or grant was used.
- All 291 compiled tests passed with local Neo4j. A clean checkout passed 290 with the optional database test skipped. All 21 private receiver tests, four operator tests, the combined local Accounts and gateway rehearsal and all 37 Chromium flows passed. Product Pro checked 82 components, 40 paths, 113 findings and 640 references. Design signoff remains open. Architecture Pro could not resolve JSON imports and the raw type extension. Its runtime review matched 116 emitted modules and 383 dependencies without a reported violation. The [offline map](evidence/source-review/map.json) and [API and MCP queries](evidence/source-review/queries.json) were exercised separately.
- Cloudflare served `a6ff8a23-2ed7-4869-9c39-479589b8fb74` at 100%. Release checks matched all 32 public kit resources, redirect to Admetos with PKCE and the protected endpoints. The Admetos identity window closed and arrived centrally. The first operator report confirmed 34 of 41 configuration checks. The Poggle product registration, shared gateway resource and route, gateway credentials and separate Events and Operate identities remain outstanding. No live workspace authorization is inferred.
- [Documentation](https://github.com/mosnin/zeroindex-theme/pull/146) published at `7315879` after the Fabric1 and Heat Ray guides. All 42 repository tests passed and all 156 public Poggle resources matched the local build.


## 29 December 2026 · Revision 24 · Plan a mixed fleet

Source [64af8ab](https://github.com/mosnin/markdown/tree/64af8ab568497969c8c92f0d4814b3afa9d67ee6/workers/platform) and [Admetos f77e505](https://github.com/mosnin/Admetos/blob/f77e5058cdcd4e8d95f6390d93a582110c2bdddf/platform/apps/poggle-access/test/worker.test.ts). All loads here use synthetic inputs on one development computer. These are correctness and local cost measurements. They do not establish hosted latency, infrastructure capacity, model accuracy or contractual availability.

- Run `npm run assignment -- 512 132071`. On the same 149,429 rows, the prior two searches differed from an independent priority scan in 105 of 512 batches. They selected 1,315 jobs. The revised search selected 1,642 with zero disagreements. It can move a proposed job to a different slot before the claim commits. No active lease is reassigned. Costs and resources are reserved according to the existing priority order. Maximizing throughput at the expense of priority is outside this policy.
- With 16,384 trials and the same seed the [expanded run](evidence/fleet-mix/assignments.json) checked 4,624,113 rows, 55,286 leases and 910 empty batches with no differing decisions. Every feasible occupied-slot mask is enumerated in the reference. This small-batch reference uses up to eight slots. The largest returned page was 128 rows and the maximum observed number of selector passes was seven. A page bound limits rows sent to the application. The number of SQLite rows examined can be higher.
- Run `PYTHONPATH=/path/to/structures-pro npm run coverage:replay` with [Structures Pro](https://github.com/mosnin/structures-pro/blob/f9c4c305f0c88eae3a4449331f23eb204b286c36/structures/topology.py). Every nonempty provider set on four slots was considered for one through four distinct skills. The 54,240 cases and 162,720 bounds agreed with independent checks, including one-slot loss and loss of a whole group of identical providers. Larger randomized cases and the 512-name boundary are in the unit suite. The first 16 slots are considered in isolation. One job per skill is assumed.
- [Index study](evidence/fleet-mix/index-cost.json) with `npm run assignment:bench -- 100000 11 both` and `skill` as the control. Four paired trials alternated execution order. In a deep queue with one allowed standard across sixteen specialist slots, the median of the per-process medians fell from 38.49 to 15.97 ms per complete claim and 21.16 to 0.25 ms in the selector. The 512-skill variant took 18.85 ms with both indexes. Other workloads vary. This is local SQLite time, excluding the network and policy gateway.
- `npm run assignment:storage -- 100000 6` rotated the baseline, skill index and both indexes. Each trial inserted 100,000 tasks and blocked a quarter of them. The two partial indexes used 13,570,048 extra bytes before blocking. Median insertion time rose from 2.27 to 3.64 seconds and the block update from 210 to 326 ms. Building both indexes over 75,000 remaining jobs took 164 ms at the median. Reopening took 1.62 ms. The one-index setup used 7,122,944 bytes. The release retains both to avoid scanning through other standards on each narrow claim. Measure write volume, migration time and workspace size before projecting hosted cost.
- The local delegated MCP exercise previewed two jobs, kept them queued, rejected a changed job limit and used both approved skill groups. The host verified two signatures. Both submissions remained in review. A revoked grant stopped the next preview. This used the distributed client, Accounts, the team gateway and both Workers. It did not install Poggle in a customer workspace.
- The [host runs](evidence/fleet-mix/hosts.json) used a local compiled Worker and packaged Node client. Each callback computed 24 signed ledger entries. The single-skill trial with 16 hosts checked 16,384 jobs at 222.32 per second. With `FLEET_SKILLS=16 npm run fleet -- 50000 32 32 350` the mixed trial assigned one of eight standards to each of 32 hosts and reached 1,024 jobs in flight. All 50,000 signatures were checked. 47,079 were accepted, 1,613 deliberate errors were blocked and 1,308 needed review. Four controls remained queued and every journal closed with zero pending operations. Across 13,391 requests, median local response time was 1.64 seconds and p95 was 3.01 seconds under this load. The run averaged 169.78 jobs per second. These measurements exclude initial setup and include synthetic 350 ms delays on every sixteenth callback. Up to 65 executor callbacks actually overlapped. No hosted inference was involved.

- All 305 compiled Worker tests passed with the local Neo4j project. A clean checkout passed 304 and skipped only the optional database test. All 21 private Worker tests, four operational checks and 37 Chromium journeys passed. The combined local Accounts, gateway, telemetry, incidents, reader, source and fleet rehearsal passed in 231 seconds.
- The [compact path benchmark](evidence/fleet-mix/queries.json) made 493 reads over each transport. Search took 35 response tokens at the median, the start took 67 and the full path took 236. The [offline reader](evidence/fleet-mix/map.json) checked 245 referenced files, four widths and both color schemes without any network requests. Architecture Pro's source pass still reports two unresolved JSON imports and a declaration extension. The separate emitted graph matched 118 runtime modules and 389 dependencies, with no cycle or policy violations.
- Cloudflare deployed `e71055b7-89d1-4ba0-b8df-8c89865080e4` to all traffic. The first archive check returned the prior revision during propagation. Rechecks verified all 33 public kit resources, the two product-map downloads, the Admetos PKCE redirect and authentication requirements. Central telemetry received the closed 01:37 UTC identity window. The 01:38 configuration report confirmed 34 of 41 checks. Team routing, Events and Operate still require operator work. This check assesses deployment configuration only.
- [Documentation change 148](https://github.com/mosnin/zeroindex-theme/pull/148) was deployed at `c5eab55`. The 677-page build passed, including 64 Poggle guides. All 42 repository tests passed and 159 live Poggle resources matched the release build.


## 29 December 2026 · Revision 25 · Platform service review

- [Poggle source](https://github.com/mosnin/markdown/commit/2d6152393db026443c3cc625e640c70d4b14fe33), [Admetos release](https://github.com/mosnin/Admetos/commit/f34d6a31959ad63d42a2ccc0bdcc54fbee6beccf), [isolated registration check](https://github.com/mosnin/Admetos/blob/1260838/platform/apps/accounts/scripts/verify-poggle.cjs) and [Pro guidance](https://github.com/mosnin/pro/commit/ea94df35a57e06a577c760867fb52fe26021fbc5).
- Built the live Accounts baseline from `ca084c0`. Its 6,451,224 bytes matched the deployed module. Staged the candidate with all 16 bindings inherited. Compared the runtime, fetch and scheduled handlers, both named handlers and every binding before switching traffic. The new live module matched the local candidate (SHA-256 `4d5653b09f3e89c6301dcfec2670cac83fcf9977868ccfc3a3148763ae0470c4`). The release made no database or credential change.
- A fresh asset build reproduced the shell guard matching 36px and 44px controls. Corrected the CSS dimension check and tested small indicators in both property orders. All 514 Accounts checks passed, including the independent Poggle fixture. Local D1 and the production-format module served 15 assets and exercised signup, account switching, access withdrawal and operator separation. Chromium reviewed the Poggle registration at 320, 390 and 1280 pixels. The first registration produced one client, the second confirmation was held, the next visit showed a match and no workspace was installed. All user and operator identities here were synthetic.
- With both local Worker bundles and `POGGLE_OPERATOR_E2E=1`, Accounts requested the actual manifest at review and again on confirmation. The fixture checked scoped grants, two skill groups, signed submissions, held decisions, a product comparison, evidence reading, metrics, incident recovery and revocation (225 seconds). All 309 Poggle Worker tests passed, including local Neo4j. A clean checkout passed 308 with only the optional database exercise skipped. All 21 private service, 5 deployment checks and 37 browser flows passed.
- [Deployment simulation](evidence/registration/conditions.json) checked 262,144 combinations and 1,572,864 decisions. The operator link carried only the public product name and verified declaration fingerprint. The release check used by the host reads at most 64 KiB. A changed expected pin held without a request. A mismatched body or header held without returning new authority.
- Architecture Pro found no violation or cycle in the compiled graph of 119 modules and 394 edges. The raw scan retains two JSON imports and a declaration extension it cannot resolve. The Product Pro owner decision remains open. [Path measurements](evidence/registration/queries.json) used 501 reads on each transport. Search returned a median of 35 tokens. The offline map resolved 251 source files at four widths without fetching data.
- Cloudflare moved the public Poggle Worker to `c0b1fcdd-93b8-48fc-8dbe-3308f8f81d35` and Accounts to `93a7888c-b3f2-4cb4-ac26-316fdaaf2064`. Two early asset checks saw a previous list or missing skill during propagation. Verification then passed before and after the Accounts rollout. The 34 public kit resources matched. The downloaded kit confirmed all 14 tools and one irreversible write. The public operator link returned to the intended form through Admetos sign-in. Admetos recorded the closed identity minute. The production review at 02:05 UTC confirmed 34 of 41 deployment requirements. Shared gateway registration and routing, the Poggle service client, Events credentials and Operate approval remain separate gates. No production user, grant or installation was assumed.
- [Documentation change 151](https://github.com/mosnin/zeroindex-theme/pull/151) shipped at `b516c4f`. The site built 685 pages. All 162 public Poggle resources matched. Checked the registration guide with and without JavaScript, including phone and desktop views. Both Poggle tests passed on the final branch. The complete 42-test docs suite passed at `58ea99a` plus the Poggle change with corresponding product snapshots. Later Glove documentation and Fabric1 product changes moved their two cross-repository checks out of sync. These did not change the Poggle guides.


## 29 December 2026 · Revision 26 · Verify each submission

- The compiled kit compared individual MCP requests, grouped API calls and the direct API with the signed observation attached. Every route produced 1,927 accepted results, 67 holds for incorrect outputs and 54 independent reviews in the [2,048-job run](evidence/submissions/r26repeat-joined2048r60.json). At 60 ms of simulated latency the respective request totals were [2,504](evidence/submissions/r26repeat-mcp2048r60.json), [561](evidence/submissions/r26repeat-api2048r60.json) and 304. The attached route used 5,276 bytes per job. It took longer at p95 than the separate API requests in this run. With 48,000 bytes of detail per result [separate reads](evidence/submissions/r26repeat-api256r60.json) used 101,558 bytes per job and [attached reads](evidence/submissions/r26repeat-joined256r60.json) used 53,433. Both completed about 91 jobs per second.
- The [50,000-job run](evidence/submissions/r26complete-joined50000r0.json) simulated 32 hosts, 16 skill groups per host, eight standards and 1.2 million ledger lines locally. Each job had a separate check and receipt. Of these, 47,079 passed, 1,613 deliberately incorrect submissions were blocked and 1,308 went to review. Four controls were counted separately. The peak was 1,000 jobs in flight and 65 concurrent callbacks. The local runner sustained 273.84 jobs per second at zero added network latency. This exercise measures runner coordination with synthetic work. A production capacity claim would require actual upstream and model load.
- All 320 public Worker tests passed with local Neo4j. A clean checkout passed 319 with only the optional live database check skipped. Both compiled Workers exercised the actual Accounts registration and delegated scopes, including signed reports, loss and recovery paths. All 21 private tests, five deployment checks and 37 browser flows passed. Architecture Pro found 120 modules and 397 edges without cycles or violations in the emitted graph. Two JSON imports and one declaration extension remain outside the raw source scanner. Product Pro reviewed 91 nodes, 43 paths, 138 facts, 664 references, 80 actions and 28 skills. Owner review remains open.
- [Directory measurements](evidence/submissions/queries.json) used 509 reads per transport with 39 tokens at p95 for search. The [offline reader](evidence/submissions/reader.json) checked 257 files, 1,016 records and 5,127 links at four widths.
- Cloudflare served `7b560600-e977-4545-af76-b97ca3cd1529` at full traffic. An early checksum list lagged the new release. After propagation all 35 resources matched, sign-in used S256 and Admetos recorded the identity interval. The review at 02:39 UTC confirmed 34 of 41 production checks. Shared MCP, the authorized Poggle installation, Events and Operate still require operator configuration.
- [Documentation change 155](https://github.com/mosnin/zeroindex-theme/pull/155) shipped at `7f04fba` with 689 pages. All 165 public Poggle resources matched, including 66 guides and 46 help entries. Checked the new guide on desktop and phone with and without scripting.



## 29 December 2026 · Revision 27 · Review deliverables together

- Reviewed [32 local deliverables](evidence/deliverables/r27review32.json) across 12 shared prerequisites per layer. A single selection reduced work from 800 records and 4,992 dependency visits to 56 records and 528 visits. The [Systems Pro replay](evidence/deliverables/r27review32-pro.json) held the combined request when it was short by one record, even though each separate review fit.
- With the compiled Worker and downloadable kit the [512-deliverable run](evidence/deliverables/r27final512.json) compared 25,088 records and 307,200 links with 560 records and 12,864 links. API calls fell from 2,048 to 26 and request plus response bytes from 66,422,272 to 2,311,669. Direct MCP including discovery fell from 2,051 calls to 29 and from 67,149,111 bytes to 2,323,176. The two transports verified the same 2,286,260-byte history. Elapsed times here were 30,231 vs 633 ms for API and 29,129 vs 735 ms for MCP. These are local trials. [Independent replay](evidence/deliverables/r27final512-pro.json) confirmed both the totals and budget hold.
- Passed 326 compiled Worker tests with local Neo4j, 325 clean with one optional graph check skipped, 21 private tests and five operations tests. The local Accounts and gateway run exercised the signed selection under delegated authority, missing independent evidence and revocation. Ran the browser suite plus a focused delivery pass across three widths, including changed inputs and handoff from a file.
- [Directory checks](evidence/deliverables/queries.json) used 517 reads per transport, with a 39-token p95 for search. The [offline reader](evidence/deliverables/reader.json) opened 266 files with 1,045 records and 5,353 links at four widths. Product Pro recorded 44 paths and left the owner decision open.
- Cloudflare served `870eeffa-2b65-4199-afdc-cb5424a2b297` at full traffic. Initial catalog and skill reads saw the prior release during rollout. Two later checks matched all 36 files, S256 login and unauthenticated refusals. Live review at 03:05 UTC confirmed 34 of 41 checks. Registration, installation and delegated live tests still depend on approvals.
- [Documentation change 156](https://github.com/mosnin/zeroindex-theme/pull/156) shipped at `f1512a2`. All 168 Poggle resources matched including 67 guides and 47 help entries. Read the new guide on a desktop and phone and with scripts disabled. The 43-test suite passed using the compatible Scalar revision `99a8a56`. The changing Scalar sales skill in `a4845a9` differed from that site's published copy.
