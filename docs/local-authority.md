# Local evaluation authority pilot

The pilot exercises a trusted PostgreSQL identity source with synthetic records.
Public review stays disabled. Neither a client assertion nor a signed historical
receipt authorizes a protected action. No Admetos account or external call is
needed. The authority publisher and authentication of a human reviewer remain
separate trust boundaries. Do not enable this with customer data.

## Data and roles

Migration 0006 is required before this runtime or dispatcher starts. Leave
the reader grant off by default. For a disposable test, create a separate
NOLOGIN group named poggle_authority_reader and apply prisma/grant_authority.sql
as the migration owner. Only the isolated service login may inherit this
group alongside poggle_runtime. The internal review test also grants
poggle_review_writer to that login. Never grant either group to the shared
runtime or dispatcher. Do not expose raw SQL or the workspace setting to
clients. A trusted login with the reader grant can see a whole workspace
snapshot including token digests. Treat these as sensitive.

Use one installation per workspace. A trusted publisher must set
poggle.workspace_id transactionally and insert a complete authority_versions
document followed by an authority_heads advance in the same transaction.
Use a strictly increasing revision, serialize publishers and reject stale
input at the publisher. Never reuse canonical identifiers. The separate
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

## Recovery

Inject localSubmission into the isolated verification server. A missing or
invalid source record holds a new submission with HTTP 503 or MCP error
`-32603`. Fix the trusted source and retry the same operation and input.
An existing decision can still be recovered as history with valid token
access. It never becomes current authority by being retrieved.

Only a trusted server may call recordReview with localReview and a verified
reviewer session. It reads the head again under lock, then the independent
stop, original token and database clock. A changed revision or generation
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
For rollback stop writers, remove reader and writer memberships and restore
the prior application. Keep the migration ledger, versions, stops, reviews,
submission origins and queues intact. Use a forward migration for repair.
