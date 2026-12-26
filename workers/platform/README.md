# Poggle project platform

[Open the workspace](https://poggle.admetos.si/app) · [Operator guides](https://docs.admetos.si/poggle) · [Capability register](../../blueprints/poggle/ACTIVE.md) · [Kit](https://poggle.admetos.si/skills/poggle-kit.zip)

This package serves the project application, command API, direct MCP server and workspace engine. See [the root application](../../README.md) for the original note editor and [Personal Spaces](../spaces) for the private archive. Sign-in, project access and sharing private context are separate decisions.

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
| Fleet | `npm run fleet -- 512 4 8 210` for 512 jobs, four grants, eight slots per host and occasional 210 ms delays. Set `FLEET_MODE=waves` for grouped claims. Use `npm run fleet -- 4096 8 16 210` for the larger exercise. |
| Decisions | `INFORMATION_PRO=/path/to/information-pro npm run recovery` writes deterministic cases and verified reports under `generated/recovery`. It checks an explicit finite policy. It cannot approve an action. |
| Workflows and fixed processors | `EDGE_BUNDLE=dist/index.js npm run workflows` and `EDGE_BUNDLE=dist/index.js npm run processor-matrix`. See the [exercise record](../../blueprints/poggle/2026-12-26/exercises.md) for exact versions and limits. |
| Product contracts | `npm run clients` uses `PRODUCT_SOURCES` containing approved Fabric1, Pipes and Symbolic checkouts and `ADMETOS_PLATFORM` pointing at the private platform tree. Check each emitted revision before relying on it. |
| Accounts service | Set `POGGLE_RUNTIME` to this directory's absolute path in the [Poggle access package](https://github.com/mosnin/Admetos/tree/codex/poggle-integrations/platform/apps/poggle-access). Run its tests with the dry-run bundle in place. Set `POGGLE_METRICS_E2E=1` for the aggregate delivery round trip. |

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

Use a short-lived grant, its matching route, and a separately checked signing-key fingerprint. Read [the fleet skill](../../skills/poggle-fleet/SKILL.md). In Agent setup choose Fleet, pick a standard and download the profile. Bind it to a reviewed host implementation. The file carries no authority and no executable code.

~~~js
import { readFile } from 'node:fs/promises'
import { fleetOptions, fromEnvironment, runFleet } from './poggle/scripts/poggle.mjs'
import { executor, journal, approvedDigest } from './trusted-host.mjs'

const client = fromEnvironment()
const profile = JSON.parse(await readFile('./approved-profile.json', 'utf8'))
const options = fleetOptions(client, profile)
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
