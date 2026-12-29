# Poggle project platform

[Open the workspace](https://poggle.admetos.si/app) · [Operator guides](https://docs.admetos.si/poggle) · [Capability register](../../blueprints/poggle/ACTIVE.md) · [Kit](https://poggle.admetos.si/skills/poggle-kit.zip)

This package serves the project application, command API, direct MCP server and workspace engine. See [the root application](../../README.md) for the original note editor and [Personal Spaces](../spaces) for the private archive. Sign-in, project access and sharing private context are separate decisions.

## Product verification

`POST /api/v1/verify` uses the native product envelope. Compare `data.subject` with the requested URN and `data.suite.slug` with the submitted standard. The HTTP field `data.suite` is now the revision object with id, slug and name. Clients that previously read the HTTP slug string should read `data.suite_slug`. The `verify` command, MCP, run history and signed record keep the slug in `suite`. Match the approved version, suite digest, subject revision and output digest before acting. Older cached requests can replay the earlier shape. Never promote an unreadable grade.

For Fabric1 pair each journal by ID. Check `lost` even when the overall comparison improves. A positive grade does not override the producing product’s review, corrected journals or authority to activate a revision.

## Run from source

Use Node 24+ in this directory and the full repository checkout. The platform imports the product map, historical verification helpers, ZIP reader and skills from the repository.

~~~sh
npm ci
npm run check
npm run verify:release
~~~

`check` type-checks, generates the site, runs the tests and produces a Wrangler dry-run bundle. `verify:release` starts that bundle on loopback, compares every agent kit file and download to the generated archive, checks the catalog, readiness and tools, and verifies the sign-in boundary. No cloud credentials are needed for these checks. An unlicensed checkout omits the private media. Production builds require all approved assets.

| Check | Invocation and prerequisites |
| --- | --- |
| Compiled Worker | `EDGE_BUNDLE=dist/index.js npm test`. The loopback fixture isolates identities and data. Set the optional graph environment below to include the database test. |
| Frontend | `EDGE_BUNDLE=dist/index.js npm run test:ui` with the approved assets and Chromium. Set `CHROME_BIN` to an installed browser if needed. For a targeted run add `POGGLE_FLOW=gateway`. For dictation use `POGGLE_VOICE_FIXTURE` with a non-sensitive test WAV. |
| Product map | `EDGE_BUNDLE=dist/index.js node scripts/path-bench.mjs` compares the release API and MCP directory with the offline map, including partial reads and operation bindings. Add `gpt-tokenizer` to an external `NODE_PATH` to count returned JSON with o200k_base. `node scripts/reader-matrix.mjs --sources` needs Chromium and the full Git history. |
| Profile dispatch | After a release build, `FLEET_SKILLS=16 npm run fleet -- 1024 8 16 135` assigns eight reviewed standards across eight hosts with sixteen groups per host. Each job must reach a compatible grant and host. Four off-profile controls stay queued. Increase to `50000 32 32 350` for 1,024 configured slots. |
| Mixed skills | `npm run assignment -- 16384 132071` compares real SQLite claims with an independent priority scan over synthetic jobs. Run `npm run assignment:bench -- 100000 11 both` and repeat with `skill` for the single-index control. Use `npm run assignment:storage -- 100000 6` for the write and migration cost. |
| Skill coverage | With an approved Structures Pro checkout, set `PYTHONPATH` to its root and run `npm run coverage:replay`. This compares all 54,240 provider matrices with one to four skills and four slots. Ordinary tests use a standalone assignment oracle. |
| Fleet | `npm run fleet -- 512 4 8 210` for 512 jobs, four grants, eight slots per host and occasional 210 ms delays. Set `FLEET_MODE=waves` for grouped claims. Use `npm run fleet -- 4096 8 16 210` for the larger exercise. |
| Decisions | `INFORMATION_PRO=/path/to/information-pro npm run recovery` writes deterministic cases and verified reports under `generated/recovery`. It checks an explicit finite policy. It cannot approve an action. |
| Workflows and fixed processors | `EDGE_BUNDLE=dist/index.js npm run workflows` and `EDGE_BUNDLE=dist/index.js npm run processor-matrix`. See the [exercise record](../../blueprints/poggle/2026-12-26/exercises.md) for exact versions and limits. |
| Hosted reader | `npm run readers` drives 5,120 synthetic assignments through SQLite without calling a provider. `npm run reader:study -- --score test/fixtures/reading-validation.json --validation` scores recorded synthetic replies. Only the provider trials described below used a live model. |
| Product contracts | `npm run clients` uses `PRODUCT_SOURCES` containing approved Fabric1, Pipes and Symbolic checkouts and `ADMETOS_PLATFORM` pointing at the private platform tree. Install the Fabric1 lockfile dependencies with `npm ci --omit=dev --ignore-scripts` there first. The test exercises its actual paired comparisons and rollout holds. Check each emitted revision before relying on it. |
| Accounts service | Set `POGGLE_RUNTIME` to this directory's absolute path in the [Poggle access package](https://github.com/mosnin/Admetos/tree/codex/poggle-integrations/platform/apps/poggle-access). Run its tests with the dry-run bundle in place. Set `POGGLE_METRICS_E2E=1` for the aggregate delivery round trip. |

## Hosted evidence reader

**Admetos → Products → Poggle → Poggle health** shows workspace owners and admins the last 1, 6 or 24 hours. The private meter service checks current membership on both sides of the comparison and sends fixed totals only when the observed minutes agree. No task content, principals or per-receipt records go to Accounts. Switch the workspace here or choose **Open Monitoring** to keep the workspace and range in Poggle. No project grant or sign-in token belongs in a link. See the [workspace health guide](https://docs.admetos.si/poggle/workspace-health).

Use [receipt history](../../skills/poggle-collection/SKILL.md) to compare the last 60, 360 or 1,440 closed minutes. Workspace administrators can save a signed comparison from Monitoring. The standalone verifier requires an independent workspace key pin, period and optional Worker release. A missing observation is never proof of uptime. Run `npm run collection` for local histories with interrupted delivery, clock boundaries, retries, restarts and a missing retained receipt. The separate Admetos receiver tests use a real local SQLite store. See [receiver operations](https://github.com/mosnin/Admetos/tree/codex/poggle-integrations/platform/apps/poggle-access).

Use [the connection procedure](../../skills/poggle-connection/SKILL.md) for a release and grant check without taking work. An owner or admin initiates the check in Service access. The kit requires a configured actor and independent workspace key pin. The public Worker and workspace object require the Cloudflare RELEASE version metadata binding. Direct API and direct MCP evidence retain the compact form. A delegated gateway returns RFC 7515 flattened JSON documents with unencoded UTF-8 payloads for result, source, schedule and archive evidence. The current kit verifies both formats. The application never treats these documents as credentials.

Use the [private deployment check](https://github.com/mosnin/Admetos/tree/codex/poggle-integrations/platform/apps/poggle-access/ops) to compare the served build, Worker versions and routing, account bindings and a closed telemetry window. Keep the resulting report private. A configuration check cannot approve an installation, grant or workload.

Use [the reader procedure](../../skills/poggle-reader/SKILL.md) to verify a task. The workspace limit is zero by default. Activating a revision requires a human to approve sending specific note bodies and a fixed question to Workers AI. Select only shared material appropriate for that service. The deployed AI binding also serves embedding search and opt-in dictation. The reader requests no tools and sets `store:false`. Check the provider's data-processing terms for the workspace before enabling it.

The reader allows four in-flight calls, one automatic attempt per step and a maximum of 5,000 starts per UTC day. Other workspace, project, token and resource limits still apply. A separate person must judge the result. A missing answer, unsupported selection, unavailable provider, changed input or 25-second timeout cannot release a dependent task. Check the signed result and every quoted line again before acceptance.

Each attempt reserves 8,192 tokens and one cent. At the pinned GLM-4.7 Flash prices of $0.0605 per million input and $0.40 per million output tokens the host rounds a measured request up to a microdollar, then rounds the aggregate up to cents per project per UTC day. Unknown charges consume the full reservation, including after a restart. The usage ledger estimates spend. Reconcile the provider invoice separately. Update the versioned contract and reapprove before changing the model, its input instructions, parameters, limits or rates.

`scripts/reader-study.mjs --requests --validation` emits the 48 synthetic validation payloads. The recorded file keeps just elapsed time, finish status, reply IDs and token counts. Its test pins the payload digest and scores the selections offline. Across 16 questions in three arrangements, 44 of 48 matched the complete expected set. All 45 selected passages were verbatim. Three were irrelevant and three expected lines were missed. This small trial measures the specified cases only. Run the private access Worker test with `POGGLE_READER_E2E=1` and the compiled bundle to test the aggregate report, time window and exclusions with a local provider fixture.

## Find a work path

Open [Work paths](https://poggle.admetos.si/app/map/paths) or save the [offline reader](https://poggle.admetos.si/product-map/poggle.html) and [JSON inventory](https://poggle.admetos.si/product-map/blueprint.json). Use [poggle-map](../../skills/poggle-map/SKILL.md) to choose a role, check a prerequisite and resume a held step. Ask the project client for `paths` with one ID and `part` set to `start`, `decision` or `recovery`. Pass the returned revision to all follow-ups. Use `catalog` with one `operation` for minimum direct MCP requirements. Always check the live grant and applicable policy at the point of use.

For a release, reconcile [the Product Pro inputs](../../blueprints/poggle/ACTIVE.md) and the [path directory](scripts/path-directory.mjs). Refresh the compact index with `node scripts/blueprint.mjs --refresh` and run `node scripts/blueprint.mjs`. Run the release checks above. Build fails on stale review digests, unmatched paths, missing skills or an outdated compact index.

## Authoritative boundaries

| Area | Source | What to check |
| --- | --- | --- |
| Identity | [Routes](src/index.ts), [private access service](https://github.com/mosnin/Admetos/blob/codex/poggle-integrations/platform/apps/poggle-access/README.md) | Admetos browser session and active membership, or the exact project grant, sponsor, scopes and expiry. No direct account database binding on this Worker. |
| State | [Workspace](src/workspace.ts), [engine](src/engine.ts), [model](src/model.ts) | A transaction checks current authority and the operation key before committing data, receipt and event. Bind the existing namespace on redeploy. |
| Dispatch | [Planning](src/planning.ts), [claims and reports](src/work.ts), [controls](src/control.ts) | The first-batch preview is advisory. The actual claim checks project capacity, actor ceiling, resources, dependencies, attempts, skills and spend. A checkpoint is cumulative. |
| Verification | [Grading](src/verification.ts), [witness](src/witness.ts), [proofs](src/proof.ts), [client checks](shared/attest.ts) | Check the expected signing key independently. Bind the decision to the assignment, inputs, suite and output. Refresh current acceptance before relying on a prior result. Separate reproduction from human review. |
| Outside actions | [Approval](src/tool-calls.ts), [effects](src/effects.ts), [delivery](src/streams.ts) | Restrict adapters to approved destinations. Require the single-use decision, provider idempotency and readback. Reconcile ambiguity with the service that owns the effect. |
| Operations | [Telemetry](src/telemetry.ts), [monitor](ui/monitoring.tsx) | Check latency, failures, dropped observations, backlog, spend and receipt continuity. Central metrics carry bounded aggregates. Keep note text, identities, tokens, task bodies and artifacts out of monitoring labels. |

### Host contract

[Verify each submission](../../skills/poggle-submissions/SKILL.md) covers signed reports for an approved direct project API host. With `observe: "attached"`, a host sends up to 16 independently keyed final `work.step` commands to `POST /api/v1/reports` with all three scope headers. The service returns ordered write outcomes, post-commit observations and one public key result. It removes the artifact from each returned record. The kit restores the exact submitted value and checks the full signed record against the workspace pin and local expectations. Each retry observes the original run again. Keep the separate read default on MCP. Reconcile interrupted responses using the original journal. Changing delivery mode changes both the fleet fingerprint and journal scope.

For an isolated transport comparison after a release build, run `FLEET_SKILLS=16 FLEET_RTT=60 npm run fleet -- 2048 8 16 150`. Repeat with `FLEET_OBSERVE=attached` or `FLEET_ROUTE=mcp`. Set `FLEET_DETAIL_BYTES=48000` to include a synthetic attachment in each result. The script checks all decisions against known outcomes and counts client requests and bytes. Added latency is simulated. The test does not measure hosted throughput or inference cost.

Use a short-lived grant, its matching route, and a separately checked signing-key fingerprint. Read [the fleet skill](../../skills/poggle-fleet/SKILL.md). In Agent setup choose Fleet, pick a standard and download the profile. Use [mixed skills](../../skills/poggle-fleet-mix/SKILL.md) for specialist groups. Review the whole profile and transfer its fingerprint independently. On the host run `fleet-coverage --summary` offline and `check-fleet --summary` with the runner’s credentials. Both read the file from stdin. Bind it to a reviewed host implementation. The file carries no authority and no executable code.

~~~js
import { readFile } from 'node:fs/promises'
import { approvedFleetOptions, fromEnvironment, runFleet } from './poggle/scripts/poggle.mjs'
import { executor, journal, approvedDigest } from './trusted-host.mjs'

const client = fromEnvironment()
const profile = JSON.parse(await readFile('./approved-profile.json', 'utf8'))
const options = await approvedFleetOptions(client, profile, { profilePin: process.env.POGGLE_FLEET_PIN })
if (options.match.suites[0].digest !== approvedDigest) throw Error('Review the standard')
const status = await runFleet(client, { ...options, path: journal, perform: executor })
if (status.pending || status.unconfirmed) process.exitCode = 2
~~~

Provide `trusted-host.mjs` in the host. Validate the entire profile against local policy. Use one durable journal per host and configuration on a protected filesystem with working SQLite locks. Callbacks must respect abort signals. The host can stop accepting a late answer but cannot undo an external action. Use a separate sandbox and network policy for untrusted workloads. An uncertain execution must not be repeated as a fallback. The journal stores identifiers, hashes and status, including approval references. Protect it as operational data.

| State on restart | Recovery |
| --- | --- |
| Claim requested | Read the original receipt. If it is absent, hold. After investigation an operator can permanently close an unreceived key with a review digest. |
| Assigned | Recheck ownership, scope, current lease, inputs, controls and activity. Only an untouched lease can enter the ordinary executor. |
| Running | Require a safe checkpoint and a distinct handler for pure resumable work. A tool request or effect observation requires manual reconciliation. |
| Prepared | Look up the exact report. Check the current signature and expected claims. Never reconstruct missing artifact content or silently submit a substitute. |
| Completed | Count accepted, blocked, queued, superseded and review outcomes separately. The journal retains 512 recent terminal claim groups plus unresolved work. |

### Deployment and incident handling

1. Review the target account, current live version, namespace, bindings and routes. Keep `workers_dev` and preview URLs disabled. Use the existing `Workspace` class and migrations. Deploy the private access service and its database changes according to its own runbook before relying on new RPCs.
2. Provision `PROOF_WRAPPER` through the deployment secret store. Retain it on updates. Follow a reviewed key rotation plan with `PROOF_WRAPPER_PREVIOUS` and retain the old material until the key inventory has been checked. Never print, embed or commit either value.
3. Use `python3 scripts/import-assets.py REVIEW_HTML PRODUCT_PRO_CATALOG INTER_LICENSE` with the approved owner-provided sources. Verify the generated cue assignments. Run `npm run release` for the licensed build and dry run. Complete the compiled, browser, integration and release checks above.
4. Publish the reviewed bundle and matching assets together to `poggle-platform` from the verified account. Keep the service binding, named RPC entry point, Durable Object namespace, Workers AI binding, rate limits and secret bindings intact. Confirm domain routing for `poggle.admetos.si` and the exact direct MCP mount. Keep the team gateway under the Admetos operator.
5. Run `npm run verify:release -- --production` to compare the live deployment. A successful PKCE start proves only the redirect. Verify a complete login, workspace selection, installation, delegated grant, revocation and a current signed result in an approved organization. Check central ingestion after a minute closes. Record the Git commit, Worker version, checksums and any holds.
6. For an incident pause assignment, preserve evidence and revoke affected project grants. Reconcile pending actions and receipts before reopening. Roll back code and matching assets to the previous tested version while retaining state, identity and key bindings. Check forward compatibility before restoring write traffic.

**Retention and assurance.** The activity policy compacts selected operational events. It does not delete audit receipts, decisions or all underlying content. Transcript, dictation, graph, project and telemetry data have distinct storage boundaries. Configure access reviews, retention and erasure procedures with the data owners. Test recovery in an isolated environment. This engineering evidence does not constitute a SOC 2 report.

### Optional work graph

Keep the workspace ledger authoritative. The [graph client](scripts/graph.mjs) projects task IDs, status and dependency structure into a separately authorized graph. Provide `NEO4J_URI`, `NEO4J_USERNAME`, `NEO4J_PASSWORD` and the intended `NEO4J_DATABASE` through protected configuration. Use encrypted transport for hosted deployments. Only the disposable loopback test uses `NEO4J_TEST=1` and an unencrypted localhost URI. Keep private notes and model outputs out of the projection.

### Trace a decision across the project

The [graph skill](../../skills/poggle-graph/SKILL.md) covers the project connection and response limits. Use `graph.trace` for one bounded answer and `client.walk` to continue on the host. A trace produces a shortest-path tree. Several consumers can use the same signed run. Use `client.checkChain(task,{run})` to verify every accepted result, including required links which do not appear in that tree. For a matched lease check its pinned inputs with `client.checkChain(task,{inputDigest})` before starting work. Keep `POGGLE_KEY_PIN` in approved configuration.

| Read | Returns |
| --- | --- |
| `graph.trace` | One task per ID, with hop count, zero-based parent index, current state and selected run. Request titles explicitly. A note or standard traces current consumers. A historical result traces its task today. |
| `graph.links` | An ordered page of adjacency pairs at one snapshot. Use `next` as `after` and retain the same direction, origin IDs and `at` cursor. Pass up to 512 task IDs, one shared note or one suite. |
| `graph` | Existing project or impact pages. The optional `projection:true` mode reads metadata only. It uses the last task ID as `after` with `at` and excludes titles, people, output and source bytes. |

For packed adjacency reads send `packed:true`. Each link is a pair of zero-based indexes into the submitted parent list and returned items. A note or suite uses parent index zero. Items are `[id,state,version,unmet,optionalDetails?]`. Up to 1,024 edges fit per packed request without titles. Other pages are limited to 256. A changed cursor invalidates the combined read. A partial path set cannot establish that all prerequisites are present.

The optional projection runs on an operator host. Set `POGGLE_PROJECT` and a short-lived read-only `POGGLE_TOKEN`. Set `POGGLE_ORG` to pin the intended workspace. Preview counts with `npm run graph`. Initialize once with an approved database owner and then use a restricted role for writes. Use a read-only graph role for verification or analysis.

```sh
npm run graph -- --init --apply
npm run graph -- --apply
npm run graph -- --verify
npm run graph -- --analyze "$TASK_ID"
```

Publication checks all returned facts inside the transaction, including a same-cursor retry. Verification deserializes only scoped metadata, compares the canonical snapshot with Poggle and rechecks the cursor. A source change can land after publication. Refresh it before using the projection. Historical relationships stay stored and are filtered by the project head. The operator controls database retention. Analysis reports a longest chain of unfinished upstream work and a bounded list of tasks with no unfinished prerequisites. It makes no timing, staffing or scheduling guarantee.

### Recheck evidence against an approved standard

An `agent_core` case uses one output and a required comparison. The project service reads the note revisions and approved prerequisite outputs pinned by the task. It compiles `matches_input` to an ordinary Agent Core `json_equals` check. Publication validates the rule shape. The [server](src/rubric.ts) and [verification host](shared/rubric-replay.ts) load the evidence independently. Names, source excerpts and quoted values stay out of the default runner summary.

Use [poggle-evidence](../../skills/poggle-evidence/SKILL.md) with a workspace verification pin and a digest of the entire standard supplied independently of the submission. A score can clear its threshold while missing a required check. A passing case can coexist with a failing standard or a pending review. Subjective criteria remain unresolved. Never infer current acceptance from a downloaded file.

```sh
node poggle.mjs check-rubric RUN_ID < expectation.json
node poggle.mjs check-rubrics < batch.json
node poggle.mjs export-rubric RUN_ID NEW_PRIVATE_PATH < expectation.json
python3 /approved/agent-core-pro/agent_core.py grade NEW_PRIVATE_PATH --sha256 PACKET_DIGEST --judge deterministic --ci
```

An expectation contains `task`, `suiteDigest` and optionally `outputDigest`. Acceptance is required unless `requireAccepted:false` is explicitly requested. A batch has `checks` with 1 to 64 distinct entries containing an expectation and `run`. Within groups of 16 the kit shares reads of identical sources, verifies every signed record, then checks the closing decision individually. `client.checkRubrics` returns an ordered settled array. The CLI lists four exceptions by zero-based position. Require exit 0, a live receipt, authorized release and any necessary independent decision. Exit 1 indicates a command error. Exit 2 includes unavailable batch entries, failed grades, unresolved checks and pending decisions. There is no atomic snapshot across the group.

Keep packet exports on an approved host. A private file contains the full output, task instructions, applied checks and every referenced input in full. The browser and CLI write canonical UTF-8 matching `packetDigest`. Agent Core `--ci` reports 0 for a deterministic pass, 1 for a fail and 3 for review. This offline comparison has no access to Poggle's current authorization or signing keys.

Requests and local expectation files require unique JSON keys, valid Unicode and decimal literals whose value survives a JSON number round trip. Rubric comparisons use safe whole numbers. Store exact decimals or long identifiers as strings.

To reproduce both experiments with synthetic data, use the approved Agent Core Pro checkout and Python 3.12. Run the second command after the Worker build. The optional delay applies to the matched 64-result comparison only.

```sh
export AGENT_CORE_PRO=/approved/agent-core-pro
node --import tsx scripts/rubric-matrix.mjs 10000
EDGE_BUNDLE=dist/index.js node scripts/rubric-bench.mjs 128 65
```

### Check release module boundaries

Run `node scripts/architecture.mjs NEW_SOURCE_DIRECTORY` for the source inventory and `node scripts/architecture.mjs NEW_MODULE_DIRECTORY --runtime` for the complementary module graph. Run Architecture Pro's `framework.py` on each directory. The source scanner cannot resolve the two JSON maps and a declaration extension. The second check emits ESM from the Worker and kit entry points, retains the source inputs separately, and fails if esbuild reports any changed module, dependency, external package or import kind. `modules.json` records the compared paths and digests. This check covers the first-party service and kit. Browser behavior and third-party packages require their own checks.

### Review a set of deliverables

From **Verifications** or **Work → Accepted**, choose **Review deliverables**. Search within one project and review the exact accepted task versions. The browser and the [agent host](../../skills/poggle-deliveries/SKILL.md) check the same signed facts. Every result needs a passing standard. Extra independent reviews and blind reproduction can be required on selected results or the entire prerequisite graph. A missing decision holds the selection.

A `poggle.delivery-plan/1` file pins the organization, project, ordered task, version and run triples, the read limit and both rules. A host can add expected digests for `output`, `inputs`, `requirement` and `standard` to any selected target. The output digest covers the full artifact. Review the file before setting `POGGLE_DELIVERY_PIN` independently of `POGGLE_KEY_PIN`. Use the [documented CLI and host calls](https://docs.admetos.si/poggle/delivery-review) with an approved read grant.

The host authenticates the first result before following signed links. It checks shared prerequisites once, confirms the first decision again at the same project revision and retains no output. The limit covers logical result page requests, including a failed attempt. MCP discovery and authorization are separate. At most 512 selected tasks, 8,192 distinct results, 8,193 reads, 480,000 selection bytes and 16 MiB of evidence are supported. A live decision expires within five minutes or on a change. **Open files** accepts the approved fingerprint and selection with optional signed evidence. It checks files on the device. **Compare live** requires fresh authorization and matching evidence. These checks confer no release or external authority.

After building the release, compare the signed selection with individual archives using synthetic local arithmetic and independently count the work with Systems Pro. Arguments specify deliverables, prerequisite width and how many individual exports to time. Set the last argument to zero to skip the individual timings.

~~~sh
npm run --silent deliveries -- 32 12 32 > /tmp/poggle-deliveries.json
python3 scripts/delivery-replay.py /path/to/systems-pro /tmp/poggle-deliveries.json
~~~

### Review a portable decision history

Open **Verifications → Result archive** or use the [result skill](../../skills/poggle-results/SKILL.md). Use Node 24+ in the downloaded kit's `poggle/scripts` directory. Set `POGGLE_ORG`, `POGGLE_PROJECT` and `POGGLE_KEY_PIN` from a separate trusted source. Supply a reviewed `expect.json` with the intended `{"task":"TASK_ID","run":"RUN_ID","summary":true}`. Put `outputDigest` in the expectation when known. Use a read-only connection for the two online calls.

~~~sh
node poggle.mjs export-results history.json < expect.json
node poggle.mjs verify-results history.json < expect.json
node poggle.mjs recheck-results history.json < expect.json
~~~

`verify-results` runs offline and returns `historical` for a complete, independently pinned file. `recheck-results` authenticates the archive again and requires the current accepted decision chain. Check `confirmed`, receipt expiry, authority and external effects before relying on it. Count manual-only work separately. It requires explicit `requireChecks:false` and independent review. A summary cannot be used as proof.

The `poggle.results/1` format includes a public key, signed pages of identifiers, digests and task dependencies and, only on an explicit `includeOutput:true` export, the final artifact. An authorized recipient can require it using `requireOutput:true` and verify and extract it offline with `node poggle.mjs extract-results history.json output.json < expect.json`. Store all copies privately. Output is untrusted. The CLI publishes complete JSON with exclusive creation and mode 0600 on a filesystem supporting hard links. Use new paths.

The host collects standalone `result.page` reads at one project cursor. It verifies the root page before following any signed reference, merges up to four reads in order, checks every edge and rejects partial or extra results. Team connections remain sequential. Pages hold up to 24 results. Set `parallel` and `pageSize` lower for stricter transport budgets. The final cursor check prevents combining snapshots. Start over on `snapshot_changed`. The file limit is 16 MiB. The CLI defaults to 1,024 tasks and 1,024 pages, both configurable to 8,192. The browser checks up to 1,024 tasks and 256 pages. To compare page settings with a synthetic 65 ms delay per archive read, run `EDGE_BUNDLE=dist/index.js node scripts/chain-bench.mjs 16 65` after a release build.

### Reproduce the graph checks

Use synthetic local data only. The first command exercises the bundled SDK and Worker after `npm run release`. The second materializes actual plans in the local SQL engine and saves numeric observations in the ignored `generated/traces` directory. Python 3.12 with NetworkX 3.7 checks every distance and predecessor independently. Supply Structures Pro on `PYTHONPATH` for the finite decision study.

```sh
EDGE_BUNDLE=dist/index.js node scripts/chain-bench.mjs 8
node --import tsx scripts/trace-matrix.mjs 10000
python3 scripts/trace-oracle.py
PYTHONPATH=/path/to/structures-pro python3 scripts/trace-decision.py
```

### Compare a projected record with the owning product

Use the [product comparison skill](../../skills/poggle-products/SKILL.md) with an operator-reviewed plan from **Settings → Connections**. The [directory](shared/products.ts) names declared kinds. The [profile list](shared/product-reads.ts) defines a small set of read-only adapters. Neither grants access.

The [host](sdk/products.mjs) compares one exact field set at a time. It verifies workspace metadata, the target URN or record ID, scalar types, a bounded graph age and the approved direction of a linked relationship. For a direct read, [transport discovery](sdk/mcp.mjs) requires the [Admetos conditional read extension](https://github.com/mosnin/Admetos/blob/3925242/platform/apps/mcp/src/gateway.ts). The gateway revalidates the principal and effective declaration when it dispatches. Old gateways cannot run that read. A mismatch or absent record never authorizes a new action.

For `scalar.company`, the approved profile supplies `summary: true` on every exact `get_entity` read. The [Scalar change](https://github.com/mosnin/Sicarii/pull/121) returns only the company ID, status and update time in that mode. The host must see this field in the installed schema before requesting a record. Update Scalar and its installation first. On an old installation the check stays unavailable. It never falls back to a company payload containing related people.

For a batch, use [source review](../../skills/poggle-source-review/SKILL.md). Have a supervisor verify the team, records and expectations and send the plan fingerprint separately from the file. The digest includes each selected adapter and its fixed inputs. The plan contains identifiers and expected values. Keep it local. Never set `POGGLE_SOURCE_PIN` automatically from the input.

~~~sh
# Supply POGGLE_ORG, POGGLE_PROJECT, POGGLE_TEAM and the approved POGGLE_SOURCE_PIN.
# This example allows twelve reads. The first command works offline.
export POGGLE_SOURCE_MAX_READS=12
node poggle/scripts/poggle.mjs inspect-sources --local < poggle-sources.json
# On the host only, set POGGLE_TRANSPORT=admetos, ADMETOS_MCP_TOKEN and POGGLE_KEY_PIN.
node poggle/scripts/poggle.mjs compare-sources --checked < poggle-sources.json
~~~

`quoteSources(scope, plan, {sourcePin, maxReads})` estimates business reads and the two definition calls per distinct direct tool on a cold connection. The optional ceiling limits business reads only. `inspectSources` checks installed metadata without opening Poggle or a business record. `checkedSources` needs the plan pin and validated workspace key, repeats discovery and compares only when every required definition fits. Stop for any nonzero exit. Use the single-approval path when policy requires it.

For links with the same source and direction, a group reserves the greatest permitted page count. Each check still ends at its own limit. An incomplete page or interrupted walk never proves absence. A changed gateway token stops subsequent pages. Independent visits may see records at different times.

The batch budget counts distinct reads in a batch and all permitted relationship pages. Discovery, signing and protocol calls add to the gateway quota. For approval policies use `request` then `dispatch`, which pins intent before spending a single-use approval and records `no_effect` for the read. `confirm` is for a separate approved condition. Only the Poggle observation has a workspace signature. A comparison digest is local evidence of a host decision.

To reproduce the contract review, use trusted local product checkouts. The script imports engineering modules and runs their projections. It never requests a real product record.

~~~sh
export ADMETOS_PLATFORM=/path/to/Admetos/platform
export PRODUCT_SOURCES=/path/to/approved/checkouts
node scripts/product-contracts.mjs
node --import tsx --test test/products.test.mjs test/source-review.test.mjs
npm run build
node scripts/product-matrix.mjs 128 59 5
node scripts/product-matrix.mjs 3 64 5
# Optional local simulations. The Scalar fixture needs PostgreSQL, pgvector and generated Prisma.
npm run sources -- 32
npm run sources:scalar
~~~

The source directory needs `operate`, `fabric1`, `glove`, `orbit`, `stored`, `scalar`, `symbolic`, `cadre` and `heatray`. Build the Admetos contracts first. The script checks record declarations, product tool names, effects and argument schemas. Inspect `generated/contracts/product-audit.json`. Use `--write` only to regenerate the reviewed directory. For the two-Worker Accounts exercise, set `POGGLE_PRODUCT_CONTRACTS=1` alongside `POGGLE_RUNTIME` to use the collected tool schemas. Business records and installations in that exercise are synthetic. The matrix uses the actual local gateway and virtual time, with no live quotas, credentials or model calls.

### Monitor work while the workspace is closed

Open **Monitoring → Alert rules** as an Admetos workspace owner or administrator. [Incident handling](https://docs.admetos.si/poggle/incidents) covers the editor, acknowledgement and closure. The [detector](shared/objectives.ts) interprets 17 conditions. Only administrators in an authenticated browser can read the incident ledger, use `objective.save` or send `incident.answer`. Incident status has no authority over the project decision or spending policy.

- Service rates use complete UTC minutes and exclude monitoring calls. Errors exclude denials and conflicts from the denominator. Choose a channel, sample floor and consecutive measured minutes for opening and recovery. The one-hour preview shows which periods can sustain a decision. Missing and inadequate samples break both streaks.
- Quality and delivery counts require an explicit human resolution. Repeated breaches update one live incident. Acknowledging an older revision, disabling a rule against a changed incident or reusing a request key with different input fails.
- Review age, uncertain tool outcomes, unconfirmed telemetry and daily limits use current workspace state. A Worker alarm covers idle deadlines and UTC rollover. Daily limits include active reservations. No allowance means no verdict.
- The receiver at `platform/apps/poggle-access` must accept the five new transition counters before the sender deploys. A blocked receipt cannot duplicate or erase the local decision. Admetos receives bounded numeric aggregates. The rule, incident timeline, operator identity and resolution stay in the workspace. The activity policy controls closed incident retention.

Rehearse with no model calls or live data. The two optional arguments below select the verified calendars from Systems Pro revision `2a43ecd`. Each synthetic hour compares the browser preview and the SQL ledger against a rolling history computed separately. The evidence describes the simulated workload, with no production availability claim.

```sh
npm run incidents
npm run incidents -- "$SYSTEMS_PRO/research/route-protocol.json"
npm run incidents -- "$SYSTEMS_PRO/research/route-challenge.json"
node --import tsx --test test/incidents.test.ts
POGGLE_FLOW=incidents EDGE_BUNDLE=dist/index.js npm run test:ui
```


### Service access

For a service registration, follow [the release review](../../skills/poggle-registration/SKILL.md). With an independently reviewed `POGGLE_MANIFEST_PIN`, run `node poggle/scripts/poggle.mjs check-manifest --summary` from the extracted kit. This performs one public read with a ten-second timeout and a 64 KiB limit. It never signs in. The operator link in the full result carries only the product and the public fingerprint. The signing key fingerprint and Worker version are separate values.

The Worker computes the manifest SHA-256 over the canonical JSON received on the wire, including omitted optional fields only when present. Review `src/mcp.ts`, object declarations, scopes and the changed manifest before changing `reviewedManifest` in `sdk/registration.mjs`. Release verification requires the pinned value, served header, computed body and compiled source to agree. Reject a hold, including a previous release still serving from the edge. Rerun the check after propagation.

Workspace owners and administrators can open **Settings → Service access** to check the requirements for a project token, a personal delegation, a Govern agent or the two Events scopes. The [setup guide](https://docs.admetos.si/poggle/activation) separates the platform operator, workspace administrator and runner host steps. An existing browser sign-in cannot establish a service registration.

- A passive snapshot never requests service credentials. Select a scope to ask Admetos Accounts for fresh authorization, or check public gateway metadata for the signed-in team. These checks do not send work, fetch a business record or grant permissions.
- The service uses the deployed Poggle manifest, the existing workspace fence, the current Accounts directory and the private receiver. It rejects project bearers and arbitrary targets. Explicit checks have a workspace rate limit. The report expires in the UI after five minutes.
- A work grant count is a candidate count. Run `node --env-file=runner.env poggle/scripts/poggle.mjs doctor` from the extracted kit with the assigned credential and trusted key pin before starting a runner. Check delivery separately.
- Release the updated private service first. Verify with `node --import tsx --test test/activation-edge.test.mjs` and `POGGLE_FLOW=activation npm run test:ui` after a build. The private integration suite also checks for stale approvals and verifies that no event is sent.

## Check a workflow deadline

[Workflow capacity](https://docs.admetos.si/poggle/workflow-capacity) is available for a saved revision. Call `workflow.capacity` alone with `id`, `revision` and a scenario. Keep the digest and staffing assumptions in a trusted plan. A checked launch is optional for manual workflows and preserves the existing authorization, approval and idempotency conditions. Automated triggers continue to use their approved configuration.

The scheduler models one successful attempt, separate witness leases and human review time. It shares the live headroom calculation with assignments. A positive forecast does not reserve staff or budget. A host should also check actual assignments, queued work, stops, retry costs and deadlines. No workflow text is required for a forecast. A checked start stores its scenario in the same workspace as the run. Export only to a location approved for its definition.

Run `npm run capacity` for deterministic comparisons with independent minute assignment. Add `-- --validation` for the larger separate sample. To replay with a local Structures Pro checkout at `f9c4c30` use the following command.

~~~sh
node --import tsx scripts/capacity-matrix.ts --structures | python3 scripts/check-capacity.py /path/to/structures-pro
~~~

Set the workspace key pin independently and use `check-capacity` from [the kit](sdk/KIT.md) to verify the signed historical schedule. Use `workflow` to verify the actual resulting work.
