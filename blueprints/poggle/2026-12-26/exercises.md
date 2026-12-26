# Poggle verification record

26 December 2026 · Local release exercises

These runs used synthetic records, isolated identities and a controlled clock where noted. No customer workspace, model output, provider charge or production concurrency is represented. Times are single observations with local hardware and concurrent work. Use the programs to measure your own workload. A passing exercise describes its stated boundary only.

| Exercise | What was checked | Evidence |
| --- | --- | --- |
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

## Integration checks

- Project services at `1d752bf` passed 55 checks, including a real loopback Neo4j projection. A later revision can add cases. The graph test needs `NEO4J_TEST=1` and its own disposable database. It skips the integration when that flag is absent.
- The cross-repository exercise at Admetos `8974b8e` used local Accounts, Govern, the workspace MCP gateway, the private access Worker and the project Worker. It passed nine tests. It does not install a production app.
- The original Fabric1 client from Pipes `e194e7b` and Symbolic client `26cee9d` processed passing, held and failed outcomes. The integration program also checks a permission denial. Their releases, credentials and target systems remain independently managed.
- Desktop and phone checks use a real browser, local HTTPS, a WebSocket and the compiled application. Sign-in uses the test binding. The published public checks covered S256, a redirect to Admetos, required authentication, readiness, manifest, release checksums and the service telemetry acknowledgement.
- The native application was built and checked separately against local PostgreSQL. Its own operator, collaboration, embedding, file and transcription services need their own configuration. Preserve those sources when shipping the project workspace.
