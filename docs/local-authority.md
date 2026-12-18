# Local evaluation authority pilot

The pilot exercises a trusted PostgreSQL identity source with synthetic records.
Public review stays disabled. Neither a client assertion nor a signed historical
receipt authorizes a protected action. No Admetos account or external call is
needed. The directory source and authentication of a human reviewer remain
separate trust boundaries. Do not enable this with customer data.

## Data and roles

Migrations through 0008 are required before this runtime or dispatcher starts. Leave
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

Migration 0008 also precedes publisher startup. Refresh prisma/grant_review.sql
for the isolated review server. Stop older writers first. Existing audit rows
keep a null session reference. They cannot establish current authority.
Only new reviews with a matching session can commit.

In a disposable environment the fixture acts as the trusted identity service.
After independent authentication, generate 32 random bytes as unpadded
base64url. Store only reviewSessionDigest(secret) in review_sessions along
with the server selected workspace, organization, installation, canonical
human principal, client, grant and a short expiry. The session UUID is an
audit reference. Never send the secret in a command body, receipt, reason,
trace or queue message. Supply it privately alongside the expected identity
to inspectReview and recordReview. Both fail closed on a missing lookup
grant. Keep the review login trusted. It can insert rows directly and the
database consistency check alone cannot prove reviewer independence.

For logout, set revoked_at to database time on the scoped session row and
confirm the transaction. Rotation always creates a new session. Changes to
an issued binding, reactivation and deletion are refused. Provider logout
only takes effect here when the local revocation commits. No browser login,
session issuer or upstream logout bridge is enabled by this pilot. Qualify
those boundaries, bounded lifetime, privacy and erasure before real use.

If review is unconfirmed, hold the action. Check the audit record under the
original request UUID. If absent, authenticate again and inspect current
evidence before retry. A different session cannot replay an existing review.
An earlier signed decision can still be recovered through HTTP and MCP
under its own credentials. That recovery conveys no review authority.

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
each scenario within 15 seconds. Any review after a winning revocation,
missing audit link, or authority data exposed to a queue blocks rollout.
For rollback stop writers, remove publisher, reader and writer memberships
and restore the compatible application. Older readers can reject observedAt.
Reconcile before resuming writes. Never drop the ledger to force a downgrade. Keep the migration ledger, versions, stops, sessions, reviews,
submission origins and queues intact. Use a forward migration for repair.
