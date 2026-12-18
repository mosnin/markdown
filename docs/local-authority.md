# Local evaluation authority pilot

The pilot exercises a trusted PostgreSQL identity source with synthetic records.
Public review stays disabled. Neither a client assertion nor a signed historical
receipt authorizes a protected action. No Admetos account or external call is
needed. The directory source and authentication of a human reviewer remain
separate trust boundaries. Do not enable this with customer data.

## Data and roles

Follow the [evaluation writer procedure](prisma-postgres.md#evaluation-writer) before accepting submissions. Review access alone cannot publish suites or submit decisions.

Migrations through 0016 are required before this runtime or dispatcher starts. Leave
the reader grant off by default. For a disposable test, create a separate
NOLOGIN group named poggle_authority_reader and apply prisma/grant_authority.sql
as the migration owner. Only the isolated service login may inherit this
group alongside poggle_runtime. The internal review test also grants
poggle_review_writer to that login. Never grant either group to the shared
runtime or dispatcher. Do not expose raw SQL or the workspace setting to
clients. A trusted login with the reader grant can see a whole workspace
snapshot including token digests. Treat these as sensitive.

Use one installation per workspace. Bootstrap once as the migration owner.
Set poggle.workspace_id transactionally, insert a stopped authority_stops
row, a matching authority_versions document with its positive source revision,
and the corresponding authority_heads row. Commit together. A synthetic
directory can start with empty principals, grants and operations. Bind the
correct workspace UUID, organization and installation before any sync.
Never reuse canonical identifiers. The separate
authority_stops row defaults to stopped. Every update increments its
generation and records it in authority_stop_history. Acquire the head before
the stop if both are needed. A stop operator needs only access to the stop
row with the same workspace setting. Never couple a stop to a directory sync.

See the strict schema in src/server/prisma-postgres/local-authority.ts and
the synthetic document in prisma_contention.test.ts. Each operation must
be registered before submission, bound to its exact subject, revision, suite,
verification credential digest, grant and complete canonical contributors.
Deadlines are integer Unix seconds. The document is limited to 1 MiB of
PostgreSQL JSON text, 2048 principals, 4096 grants and 1024 operations.
This bounded pilot assumes a trusted current local publisher. Delayed upstream
revocation is undetectable before the snapshot expires. Measure propagation,
approve retention and erasure policy for immutable identifiers, and qualify
the managed roles before considering broader use.

## Controlled directory updates

For isolated tests only. Create a dedicated poggle_authority_publisher
NOLOGIN group and apply prisma/grant_publisher.sql as migration owner.
Use a separate login with only this membership. Never use the migrator,
runtime, reviewer or queue login. The command checks both the session and
effective role for broad privileges. This is a trusted service credential.
It can select the workspace setting and publish for any provisioned tenant.
Keep it in a trusted process. The function enforces binding, ordering and
freshness. The TypeScript boundary validates graph structure. Neither proves
the upstream directory truthful. Never expose SQL or the command to clients.

Configure POGGLE_AUTHORITY_DIRECT_URL with the dedicated direct Prisma
connection. Pin POGGLE_AUTHORITY_WORKSPACE, POGGLE_AUTHORITY_ORGANIZATION
and POGGLE_AUTHORITY_INSTALLATION independently of the input.
Pipe one complete UTF8 JSON object to
`node --import tsx scripts/prisma-authority.ts --publish`. Do not log stdin.
Provide expected (the prior head) and revision (the new upstream sequence)
as positive decimal strings within signed bigint range. Supply document as
the complete version 1 snapshot with observedAt and validUntil in whole
Unix seconds. Example input for removing all access, using synthetic values
that must be replaced by a fresh, authorized source observation:

```json
{"expected":"7","revision":"8","document":{"version":1,"workspace":"67765155-54aa-45c2-9086-449bce850934","organization":"test","installation":"fixture","observedAt":1800000000,"validUntil":1800000120,"principals":[],"grants":[],"operations":[]}}
```

The pilot rejects future observations, observations older than 60 seconds,
time regression, expired snapshots and lifetimes above 300 seconds. These
are provisional limits, not a measured upstream guarantee. Order comes
from the source revision even for observations in the same second. Sample
the database clock after locking and again after writing. Never refresh an
old observation by changing its timestamp or assigning a new sequence.
Publish a complete coherent graph, including tombstones where retained
references require them. Missing operations cannot authorize new work.
A fully empty directory explicitly withdraws all access through this source.
This does not revoke the underlying API tokens used for historical reads.

| Outcome | Operator action |
| --- | --- |
| published, exit 0 | Record the source sequence. This confirms a write only. |
| replayed, exit 2 | Exact historical snapshot found. Check current authority independently. |
| conflict | Reconcile the winning head with the source. Never blindly renumber a retry. |
| stale | Obtain a fresh source snapshot and check clock skew. |
| invalid or unbound | Repair the graph, configuration or provisioning. |
| unconfirmed or command failure | Verify role grants and connectivity. Retry the identical envelope after an uncertain commit. |

All other outcomes exit 1. If a revocation cannot be confirmed, engage the
independent stop immediately. A failed update leaves the prior head in place.
Never clear the stop as part of sync. Qualify propagation latency and failure
alerts before enabling a real upstream source.

## Reviewer sessions

Migration 0016 precedes publisher, dispatcher, runtime and issuer startup.
Stop older writers first. Refresh prisma/grant_review.sql for the isolated
review server. Existing audit rows keep their original session references,
including null for historical rows. Existing 0008 and 0009 sessions have
no observation history and cannot authorize a review after upgrade. Close
old logins and authenticate again. Never backfill observations.

In the disposable pilot create a dedicated NOLOGIN poggle_session_issuer
group and a direct database login for each installation with only that
membership. Apply prisma/grant_session_issuer.sql as migration owner.
With the workspace setting pinned, insert the login OID from pg_roles,
exact login name, workspace UUID, organization and installation into
poggle.session_issuers. Bind a new login during rotation, drain the old
connection pool and remove its membership and mapping. Never transfer an
existing login to another tenant. No service login gets table access to
the mappings, login history or session secrets.

Call syncReviewLogin only from a trusted authentication service using a
dedicated direct PgDatabase connection. Pin workspace, organization and
installation from service configuration. After authenticating an active
human, supply action "issue", a stable upstream loginId UUID unique per
installation, reviewerId, clientId, grantId, observedAt and expiresAt.
Use Unix seconds. Only direct review grants qualify in this pilot. The
database accepts observations strictly younger than 15 seconds and caps lifetime at
120 seconds from observation, the upstream deadline, grant expiry or
directory expiry, whichever comes first. These bounds require measurement.

An issued reply contains a one time secret. Deliver it privately to the
review server and use it with the expected identity for inspectReview and
recordReview. Never put it in a command, receipt, reason, trace or queue.
Only the domain separated digest is stored. The session UUID links the
audit row. A session alone cannot authorize review. The service and database both check independence.

### Restricted writer upgrade

Hold reviews, drain old transactions and migrate through 0016 with the migration
owner. Migration 0011 removes the old table insert grant. Apply prisma/grant_review.sql
before starting the new writer. Check effective rights on the login, including
column privileges and inherited roles. The login must have no INSERT on
eval_reviews. Only the dedicated writer group gets stage_review execution.
A direct SQL insert must fail with permission denied. Run the independence
fixture before releasing the hold. Keep SQL bind values out of telemetry.
The session digest is sensitive proof even though the session ID is public
within the audit.

The function locks the current local authority and checks the session,
original token, suite, operation, submission history and both grant paths.
The pilot caps each path at 65 identities. Other providers must populate
compatible local authority before writing. The function expects a trusted
publisher, immutable decisions and a trusted service to verify signatures,
expiry and audit hashes. It cannot independently validate the JWT or prove
human intent. The service still checks eligibility again before commit.
Migration 0013 requires a matching review proof from a separate verifier.
The evaluator retains responsibility for accurate grading. Keep public access off.

### Isolated review proof

Use the setup and recovery procedure under Transactional review history in
[Prisma Postgres](prisma-postgres.md). Enroll the exact signing key and context under migration 0014 first.
Migration 0015 also requires a separate operator key. The attester prepares
the exact command via prepareReviewIntent. An independently controlled
signer must display and sign those exact bytes after human confirmation.
The attester checks the signature and enrollment. Neither a session nor
a receipt signature alone establishes operator intent. Both services must agree on the exact
session, source revision, facts, pins and signed decision. Never expose
attestReview as a generic signing service. Only recordReview may finalize.
If the proof is missing, stale or mismatched, keep the operation held.
Retrieve the existing audit first. A proof by itself is never a review.

On unconfirmed, hold the action and inspect the session, stop generation,
authority revision and existing audit record. Recover with fresh proof and
the original request only after reconciliation. For rollback hold the writer,
remove both memberships and retain migrations through 0016. Do not restore direct inserts.
Use a forward repair before resuming reviews.

### Keeping a reviewer current

The pilot uses two exclusive deadlines. An issued reply contains expiresAt
for the original hard limit and freshUntil for the current permission to
present that session. The latter is the earlier of expiresAt and observedAt
plus 15 seconds. All times are whole Unix seconds. The database clock is
authoritative. Neither response is a review decision.

While a reviewer is active, obtain a new affirmative observation of that
specific upstream login every five seconds in the synthetic pilot. Send
action "confirm" with the same scope, loginId, reviewerId, clientId and
grantId, the source observation time and upstream expiry. A confirmed reply
returns freshUntil only alongside its status. Duplicate observations cannot
extend the window. A later upstream deadline cannot extend the original
hard limit. If the provider shortens the deadline below that limit, closes
the session or cannot prove the binding, stop confirmations and log out.
Never use a service heartbeat, cached assertion with a new timestamp or
browser activity as an observation. No network calls inside transactions.

If confirmation stops, inspection and final review refuse that session at
freshUntil, even if logout was lost. A late confirmation cannot reopen it.
The database checks after lock waits and again at deferred constraint time.
A concurrent change in the effective deadline can return unconfirmed.
Reconcile the original request before retrying. Preserve the observation
history by session UUID for audit. Only the migration owner may inspect it
using the workspace setting. Compare observed_at with recorded_at for
delivery lag. Neither value proves the upstream service was truthful.

### Closing and recovering

Send action "logout" with the same loginId, including after a lost issue
reply. A closed reply confirms a durable logout even if it arrived first.
Keep closed IDs to prevent delayed issuance. A consumed reply cannot
recover a secret. Confirm logout and authenticate afresh with a new ID.
On invalid or denied input check the upstream event and service binding.
On unconfirmed issue or confirmation, hold and reconcile through logout.
Any logout result other than closed requires the independent emergency
stop immediately. Retry the same logout, confirm closure and reconcile
affected decisions before separately clearing the stop. A confirmation
never clears the operator stop. Preserve prior decisions and signed receipts.

The 15 second limit is measured from the last trusted observation. A lost
logout can leave a window of exposure until that cutoff. A source that
continues to report a closed login as active defeats this safeguard until
hard expiry. Clock skew, source lag and transaction commit latency require
measurement. This pilot has no live provider, automatic polling service,
public login or public review. Qualify retention,
erasure, role separation and restore before connecting a real provider.

If review is unconfirmed, hold the action. Check the audit record under the
original request UUID. If absent, authenticate again and inspect current
evidence before retry. A different session cannot replay an existing review.
An earlier signed decision can still be recovered through HTTP and MCP
under its own credentials. That recovery conveys no review authority.

## Authenticated reviewer source pilot

In a trusted service, use checkReviewLogin in review-source.ts for one
issuance or confirmation. The synthetic provider is in the signed source
cases in prisma_contention.test.ts. No network transport is installed.
The identity service must already have authenticated the human. Supply a
dedicated issuer database, a trusted target, an independently pinned Ed25519
public KeyObject per installation and an asynchronous probe. Pin the key at
configuration time. Never choose it from the reply or accept a browser
supplied probe or logout target. Keep the raw syncReviewLogin interface
internal. A holder of the database credential can bypass this adapter.

The target contains scope (workspace, organization, installation), login
(loginId, reviewerId, clientId, grantId) and action (issue or confirm).
Each call sends these flat fields plus a random 32 byte nonce encoded
as unpadded base64url. The provider must check the exact current binding
after receiving the challenge. Sign the UTF8 bytes of the following
compact JSON array using Ed25519 and JavaScript JSON.stringify semantics.

```text
["poggle.review.source.v1",nonce,action,workspace,organization,installation,loginId,reviewerId,clientId,grantId,state,observedAt,expiresAt]
```

Reply with only state, observedAt, expiresAt and signature. Use canonical
unpadded base64url for the signature. An active observation uses state
"active" and a future expiry. A definitive logout uses "closed" and null
expiry. Times are integer Unix seconds. Observe between request and response
inclusive at second precision. The service refuses either direction of
skew outside this interval. The database independently enforces its clock
and the original deadlines. No signing key or login secret goes to the
other party. Never log these messages.

Serialize checks per login. The pilot allows two seconds per provider call
within a five second polling interval. This excludes database work. The
probe must yield, respect AbortSignal and bound its input before decoding.
No connection is reserved during a probe. The service ignores a late
reply. Continuous outage can force repeated authentication. Do not retry
a failed issue under the same login or overlap probes to increase throughput.

| Result | Required action |
| --- | --- |
| issued or confirmed | Apply the session rules above. Check independent review eligibility at use. |
| closed | Discard the credential. Reauthenticate with a new login ID after reconciliation. |
| stop_required | Closure is uncertain. Engage the independent stop immediately, verify the trusted target, retry logout on that ID and reconcile before resuming. |

Reasons identify what triggered the hold. For proof or configuration,
check the pinned key, signed tuple and service binding. For unavailable
or clock, inspect source availability and clock offsets. For issuer,
check database grants, deadlines and any prior use of the ID. For revoked
or expired, confirm upstream state. A failed proof can close only the
target chosen by the service. This deliberate availability cost prevents
silent continuation on uncertain identity. A stop_required reply does
not itself set a stop. If the process dies before logout, the prior
observation can still be usable until its original freshness cutoff.

For qualification run the signed source cases plus the finalization
freshness case against disposable PostgreSQL. Any accepted replay, review
after closure or change to a historical receipt blocks rollout. To withdraw
this pilot stop checks, hold reviews, close outstanding login IDs and
reconcile before reverting. Do not fall back to unsigned provider input.
Keep public review disabled pending an audited service integration,
independent stop handling, managed role checks and measured clock behavior.

## Recovery

Inject localSubmission into the isolated verification server. A missing or
invalid source record holds a new submission with HTTP 503 or MCP error
`-32603`. Fix the trusted source and retry the same operation and input.
An existing decision can still be recovered as history with valid token
access. It never becomes current authority by being retrieved.

Only a trusted server may call recordReview with localReview and a verified
reviewer session. It reads the head again under lock, then the independent
stop, reviewer session, original token and database clock. A changed revision or generation
rolls back the tentative review, including a stop that was set and cleared.
After an uncertain result, inspect the existing audit row before resubmitting.
A new revision changes the audit digest. A previously recorded request may
return conflict after an unrelated workspace change. Never mint another
request ID to bypass a conflict. Resolve the stored authority_revision as
the version number and stop generation separated by a slash in the same
workspace. No review changes a signed verdict or triggers execution.

Run the prisma_contention suite with POGGLE_PG_BIN pointing to disposable
PostgreSQL binaries. Also run prisma_verification with POGGLE_PGLITE_MODULE.
The race test requires a blocked final lock within 2.5 seconds and completes
each lock scenario within 15 seconds. Allow 25 seconds for the full
observation window test. Any review after a winning revocation,
missing audit link, or authority data exposed to a queue blocks rollout.
For rollback stop writers, remove issuer, publisher, reader and writer memberships
and restore the compatible application. Older readers can reject observedAt.
Reconcile before resuming writes. Never drop the ledger to force a downgrade. Keep the migration ledger, versions, stops, login history, observations, issuer bindings, sessions, reviews,
submission origins and queues intact. Use a forward migration for repair.

## Does a recorded approval still apply?

The run page, HTTP replay and MCP replay show the original evaluation.
A passing test can outlive its reviewer’s authority. Keep the original
receipt and review together, even when the approval needs another look.

After migration 0016 refresh prisma/grant_review.sql only for the isolated
review service. With server pinned receipt expectations and the original
reviewer session, call inspectApprovalImpact(db, session, localReview).
Use the same restricted connection as recordReview. This diagnostic takes
transaction locks but writes no records. Keep it internal. Never route client
supplied pins, grants, source callbacks or reviewer assertions into the check.

| Result | Operator and agent response |
| --- | --- |
| current | The recorded approval still matches the observed dependencies. Recheck at the protected boundary. This result grants no permission and must never be cached as a capability. |
| reopen | Preserve the old run. Inspect the changed artifact, suite, delegation or stop history. Submit a new operation and obtain independent review before relying on corrected evidence. |
| hold | Stop. Confirm the original session, enrollments, credential, proof and authority history. Retry after a transient outage. If coverage cannot be recovered, start a fresh review on a new run. Never replay a protected effect to diagnose a missing reply. |

The local check compares the operation, both grant paths, holders and
contributors across at most 32 consecutive authority snapshots including
the original. A gap, missing observation, backwards clock, unresolved
identity or larger range prevents a current result. The bound limits work
under the head lock. Adding an unrelated operation or changing directory
order preserves the approval. A relevant change followed by restoration
still requires review. Even a cleared stop changes its generation.

This covers recorded snapshots only. The trusted publisher must supply
complete observations and canonical holder IDs. Changes between observations
remain unknown. Array edits inside a linked record can conservatively reopen
it. The diagnostic does not traverse external artifacts or update consumers.
SQL continuity alone omits live eligibility checks. Only the server combines
both checks. For rollback disable this diagnostic, drain its transactions,
revoke execution of poggle.approval_continuity from poggle_review_writer
and keep migration 0016 and the audit history intact.
