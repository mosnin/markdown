# Prisma Postgres verification datastore

See the [Cloudflare pilot](cloudflare-prisma.md) for the optional queue publisher, restricted dispatcher grants, delivery semantics and staged performance tests.

Poggle's verification kernel has a native PostgreSQL implementation for Prisma Postgres. It uses node-postgres, parameterized SQL, explicit transactions, and provider-neutral SQL migrations rather than mapping the old hosted API onto a different database. Prisma Postgres supports ordinary PostgreSQL clients; Prisma ORM is not required. The database provider is Prisma Postgres, not Supabase.

## What is migrated

Immutable evaluation suites, decisions and operation recovery, records and immutable revisions; assurance checkpoints and review transitions; context records and beliefs; state checks; context drift; tenant-bound API credentials; and a transactional revision/check/drift outbox. The existing Records, Assurance, context ledger and state verifier repositories route to the native store by default (or explicitly with `POGGLE_VERIFICATION_STORE=prisma`). That mode refuses absent/malformed Prisma configuration; it never falls back to the legacy store. The independent verification HTTP server exposes the existing Records, Assurance, eval_suites and verify agent API paths without Supabase auth or data services. Its keys cannot execute human-only assurance transitions.

An explicit legacy selection remains solely for old-schema compatibility and migration-source regression tests. The old application remains retained as a migration source and transitional UI, authentication, file storage, realtime, existing relay, other MCP tools, notes, and other product services have not yet been migrated. The native outbox supports bounded leasing and lease-bound acknowledgement, not a deployed delivery worker. Do not enable the switch for a live application before data export/import, access binding, and those integration gates are complete. No automatic dual writes, legacy fallback in Prisma mode, or silent switching of existing data are implemented. The isolated service needs only native database access; the existing UI still uses its legacy sign-in and workspace resolution.

## Native verification API

Apply all numbered migrations through 0016 in order with the migration runner. The runner verifies all previously recorded hashes. Refresh the grants below before starting the service.

### Evaluation writer

1. Hold submissions, publication, reviews and delivery. Drain outstanding transactions. Preserve the migration ledger and reconcile pending operations. Keep the existing migration owner. Migration 0012 revokes the old runtime table grants for decision and revision inserts.
2. As migration owner refresh `prisma/grant_runtime.sql`. Create a separate NOLOGIN group named `poggle_evaluation_writer` and apply `prisma/grant_evaluation.sql`. Only the trusted evaluation service login inherits both this group and `poggle_runtime`. Keep the writer group away from shared runtime, dispatch, session issuance and directory publication. Use separate review credentials outside synthetic tests.
3. Confirm neither runtime nor evaluator has INSERT on either table, including through individual columns and inherited roles. Only the evaluator among application logins should execute stage_revision and stage_decision. Use a disposable workspace to publish, submit via MCP and recover by operation over HTTP. Confirm one immutable decision and one notice for a pass with publication enabled. A hold produces no notice.
4. On HTTP 503 or MCP error −32603 keep the action blocked. Check the migration ledger, group membership, function grants and pooled connection permissions. Repair, then look up the original operation before retrying with identical inputs. On 401 reauthenticate and verify the current workspace and scope. On 409 reconcile the original fingerprint and suite revision. Never infer success from a queue notice.
5. For rollback stop writes, drain sessions, remove evaluator membership and keep migration 0012 and all history intact. Earlier binaries need direct inserts and must remain offline. Resume only with a compatible writer after repeating the checks.

The database validates the current token, suite pin, origin binding, ordered evidence, counts and verdict. The service rechecks authorization after staging the outbox notice. The evaluator remains trusted for grader execution, contributor facts, input fingerprints, canonical hashes and signatures. Token digests are sensitive and available to the trusted service. The database does not independently verify the receipt or prove that supplied evidence is true. Keep public review disabled.

Both the independent server and Next routes require a native bearer key and matching X-Poggle-Workspace header. Use separate principals for publication and evaluation. Old OAuth clients need migration. Legacy evaluation writes and verification refuse native mode. The evaluation pages now read native revisions in Prisma mode. Workspace membership still depends on the existing web session.

1. With evals:publish, POST /api/v1/eval_suites. Include the entire suite and expected_revision (zero for creation). Each accepted publication returns a fresh revision and suite_digest. An earlier digest cannot silently select a later definition.
2. With evals:verify, GET /api/v1/eval_suites for the latest metadata of up to 500 suites. Pin the intended digest before starting work.
3. With evals:verify, POST /api/v1/verify. Generate and retain one operation UUID before sending. A subject revision is a 64 character lowercase hexadecimal digest. Use the exact suite digest returned by publication.
4. If the response is lost, GET /api/v1/verify?operation=UUID with the original actor and client. An identical POST returns the same historical decision. Changed inputs under the same UUID return 409. A stale digest on a new operation also returns 409. A historical result does not confer current permission.

Example publication

    {"slug":"release","name":"Release","expected_revision":0,"cases":[{"key":"build","must":true,"expected":"OK"}]}

Example submission with placeholders

    {"operation":"<uuid>","suite":"release","suite_digest":"<suite digest>","subject_revision":"<artifact digest>","urn":"urn:admetos:symbolic:build:demo","outputs":{"build":"OK"}}

The endpoint accepts up to 512000 bytes. Local grading can repeat during a race. The decision and optional workspace outbox entry commit once per operation. Holds are stored without publishing a pass or fail. Model checks without a configured grader remain unevaluated. No external side effects are performed by this evaluator. Live revocation across providers, signed portable receipts, automatic notification delivery, and the protected consumer workflow remain pending.

## Native MCP and review history

POST JSON RPC to /api/mcp using the same native bearer token and X-Poggle-Workspace as HTTP. The standalone server and the Next route share the dispatcher. The native endpoint handles initialize, ping, notifications, tools/list and tools/call. Discovery reflects current grants and each call checks expiry, workspace, revocation and scope again.

* evals:publish enables create_eval_suite with the full HTTP publication body. Replace a suite or change its baseline through a complete new revision.
* evals:verify enables list_eval_suites, verify with the HTTP submission body, and get_verification with exactly one operation or run_id. HTTP GET /api/v1/verifications/{run_id} has the same actor and client restriction. A recovered decision is historical evidence.
* Legacy OAuth MCP clients cannot use the old evaluation tools in native mode. Use the native key flow for this pilot. Other OAuth tools retain their existing authorization. No conversion from a broad OAuth grant to an evaluation grant is implied.

The signed in workspace review pages show current suites, the latest verdict per current revision, the last 25 runs for a selected revision, and evidence for an individual run. Links pin the exact suite revision. The workspace ID comes from the existing authenticated user context. Provision only matching workspace IDs. A historical pass on an older suite is never the status of a fresh revision. No native signing key or API credential is passed to the browser.

## Configure an isolated Prisma Postgres instance

1. In Prisma Console, create or select an authorized isolated database and retrieve its direct TCP and pooled TCP connections. Reference: https://www.prisma.io/docs/postgres/database/connecting-to-your-database. Store them in the operator's and runtime secret managers respectively; never commit a connection URI. The code accepts the exact Prisma hosts and full certificate validation. An Accelerate URL is not a TCP connection.
2. With a migration owner direct URL in `POGGLE_PRISMA_DIRECT_URL`, run `pnpm prisma:migrate --apply`. The migration creates a new poggle schema and records the migration digest. Existing unrecognized schema is refused. The runner does not read or mutate the old database.
3. Create a NOLOGIN group named `poggle_runtime`, then apply `prisma/grant_runtime.sql` as the migration owner. Create or select a separate restricted login and grant it membership in that group. It must not own the native tables or inherit owner privileges, be a superuser, or bypass RLS. The runtime checks those conditions and the immutable relations' modification grants. Do not give the runtime migration credentials. The migration owner provisions workspace IDs and organization bindings with an explicit tenant scope where required, and creates only scoped token hashes.
4. For evaluation writes complete the [evaluation writer procedure](#evaluation-writer). Supply the restricted runtime connection in `POGGLE_PRISMA_DATABASE_URL`. In the existing UI, the native provider also requires an explicit comma-separated `POGGLE_PRISMA_WATCH_WORKSPACES` inventory for the assurance watcher.
5. Start the independent service with `pnpm prisma:verification`. It binds to loopback unless a bind host is explicitly configured. Place it behind TLS ingress; enforce rate limits there. Use `Bearer pgl_<workspace UUID>.<32 random bytes in canonical base64url>` and the exact `X-Poggle-Workspace` header. Store only the SHA-256 of the literal domain separator `poggle.prisma.token.v1\0` (the final byte is NUL) followed by the base64url secret portion. Set a finite expiry and minimal scopes in poggle.api_tokens. Never pass tokens in command arguments or logs. Revoking the token prevents subsequent authenticated requests. Token provisioning is operator-only; no application grant allows issuance.
6. Verify Records, assurance opening, expired/revoked keys, cross-tenant denials, immutable retry, the actual Graph verifier, watcher, outbox leasing, backup restore, and the exact production migration/cutover plan. Use the original workspace IDs and verify organization mapping before transferring data. A single independent transaction serializes competing verification writers per workspace. This is deliberately conservative, not a claim of measured production throughput.

## Test and release status

The SQL integration test takes `POGGLE_PGLITE_MODULE` pointing to a locally installed @electric-sql/pglite package (0.6.1 used in verification). Run `pnpm exec vitest run src/tests/integration/prisma_verification.test.ts` with that variable set. The SQL tests exercise the actual migration and restricted role in a disposable PostgreSQL engine, not Prisma's hosted service, independently of the legacy provider. Run a real Prisma Postgres integration and concurrent TCP client test before promotion. Tests without the module exercise only the connection validator; the engine-backed tests are explicitly skipped, never counted as passed.

No actual managed database is provisioned by this commit. Production is not promoted. Keep the legacy database read-only as the authoritative migration source until imported counts and hashes, foreign keys, access boundaries, and rollback are independently verified. No user data is deleted by this work.

## Evaluation authority and receipts

Apply migrations through `0016_review_impact` with the existing migration runner and apply `prisma/grant_runtime.sql` again before updating the server. Retain the previous migrations unchanged. The runtime needs EXECUTE on the new check. Only the migration owner should control its definition. Keep token and workspace UPDATE privileges away from the runtime.

On publication, verification, replay and lookup, the last database statement checks the credential digest, actor, client, workspace, organization, scope, revocation and expiry. It takes a shared row lock on the matching token and workspace until commit. A change committed before this check can cancel the transaction, including its outbox entry. A later revocation leaves the committed history intact. Browser reviews independently recheck workspace membership through the existing identity service after reading the data. The browser check is separate from the database transaction.

### Signed decisions

Set all five server variables together in a secret manager. Use a dedicated Ed25519 key per environment. Keep the private key out of source control and consumer processes.

* `POGGLE_RECEIPT_PRIVATE_KEY` holds the PKCS8 private PEM with actual newlines.
* `POGGLE_RECEIPT_KID` identifies the key.
* `POGGLE_RECEIPT_ISSUER` identifies this issuer.
* `POGGLE_RECEIPT_AUDIENCE` names the intended consumer.
* `POGGLE_RECEIPT_ENVIRONMENT` identifies the environment.

Use `require_receipt: true` on the initial HTTP or MCP verification submission and every retry for protected consumers. With all variables absent, only requests that omit this flag can create unsigned decisions. Partial configuration or a bad key prevents new decisions. An identical retry returns the stored result even after key rotation or expiry. A different flag on an existing operation conflicts. Never upgrade a historical unsigned decision by signing it on retrieval.

Pass the complete decision including its receipt to `verifyReceipt` in `src/lib/evals/receipt.ts`. Supply trusted pins from configuration and the original request. Never derive trust from the response.

```ts
const verified = await verifyReceipt(response.data, {
  publicKey, kid, iss, aud, environment, organization, actor, client_id, workspace,
  operation: request.operation, subject: request.urn,
  subject_revision: request.subject_revision, suite_digest: request.suite_digest,
});
```

The public key is an Ed25519 SPKI PEM. Version 1 uses an EdDSA compact JWT with type `poggle.verification.v1+jwt` and a five minute lifetime. Its SHA256 digest covers the complete decision without the receipt field, including the run, evidence, revision, threshold and verdict. The reference encoder uses JavaScript JSON serialization with recursively sorted object keys and unchanged array order. The verifier also recomputes the verdict from evidence. Reject a missing or invalid receipt, including expiry. Preserve the original record for audit.

A verified pass authenticates a historical result. Before acting, separately confirm current authority, suite and subject freshness, corrections, approvals, emergency stop state and operation uniqueness. Keep the protected action on hold when live checks are unavailable. A fail blocks the action.

### Runtime permission checks and recovery

Before serving traffic, apply migrations 0001 through 0016 and the current runtime grants. The restricted connection checks its effective permissions at the start of each transaction. Protected tables include workspaces, api_tokens, record_entries, assurance_events, eval_revisions, eval_decisions, eval_reviews, review_proofs and review_keys. All must have forced row security. The runtime must have no UPDATE (including individual columns), DELETE, TRUNCATE or TRIGGER on those tables, no INSERT on tokens, workspaces, revisions, decisions or reviews, no CREATE on the schema and no CREATEROLE. Use a dedicated login. The check does not audit policy contents, function bodies or every possible role escalation path.

If verification is unconfirmed (HTTP 503 or MCP error code -32603), hold the protected operation. Inspect service logs for the unsafe privileges error. Check the runtime login and inherited memberships against prisma/grant_runtime.sql as the operator. Reapplying GRANT does not remove excess permissions. Restore the restricted role and forced policies before retrying. Use Retry view to read the existing decision. For an uncertain submission, look up its operation UUID first and reuse that UUID and identical inputs for a retry. A historical receipt cannot establish current release eligibility.

For the local contention test, point POGGLE_PG_BIN to an absolute directory containing PostgreSQL 16 initdb, postgres and pg_ctl. Run as an unprivileged user with pnpm exec vitest run src/tests/integration/prisma_contention.test.ts. The suite initializes disposable storage with SCRAM authentication, connects on loopback only, uses separate migration and runtime roles, and observes actual lock waits before allowing the competing transaction to commit or roll back. Without that variable the suite is skipped. It does not exercise managed pooling, TLS or provider permissions. No existing database URL is needed.

### Independent review preflight

`reviewEligibility` in `src/lib/evals/review-eligibility.ts` checks whether a named human can approve or reject a specific signed decision. It has no storage or release authority. No route accepts review writes yet. Keep the action held until the identity adapter and transactional review writer are qualified.

The caller supplies receipt pins and installation from the saved submission, plus the authenticated human's canonical principal ID. After signature verification the loader must read fresh authority and run state for those bindings. Never hydrate this state from a request body or a cached browser role. Map aliases to canonical principal IDs before comparing chains. Require trusted provenance for each delegation edge. Direct principals have an explicitly empty ancestor list. Missing lineage, unverifiable identity mappings and incomplete contributor history must fail closed.

The submitter needs current `evals:verify` permission. The human needs an effective `evals:review` grant from the identity service. This is a review policy input, not a new native bearer token scope. Read the original submitter lineage, current submitter grant and every contributor lineage. Overlap at any principal or ancestor blocks both approval and rejection. Use integer Unix seconds from the authoritative store and bound validity by the earliest applicable expiry. Revocation, deactivation or erasure anywhere in a chain invalidates its grant.

Only `eligible` permits consideration of that review action. A hold or failure cannot be approved. The emergency stop operates independently and requires no review permission. At finalization, serialize changes to grants, delegation, evidence and the run, repeat the checks, and save the review and audit event together. Treat a stale or unavailable read as a hold. A successful review alone cannot release an effect.

#### Resolving reviewer authority

`inspectReview` in `src/server/prisma-postgres/review-authority.ts` is a server side, read only adapter. It loads the stored signed decision for the pinned workspace, operation, actor and client. Its trusted provider must supply the original run binding, canonical submission and contributor history, current artifact and stop state, plus a complete directory of the relevant principals and grants. Only the server may select the reviewer's session, grant and client. Do not expose the provider, pins or session as request parameters.

The provider must source the submitter grant ID and token digest from immutable submission records. Existing evaluation rows alone lack that history. Treat missing bindings as unconfirmed. Never infer them from a currently available token or allow an agent to supply them. Keep digests and identifiers inside the trust boundary. Use the scoped SQL session provided to the loader for local reads.

Each delegation names one holder and one parent grant. Only an explicit null parent terminates a chain. Aliases resolve inside the same organization, workspace and installation. Conflicting aliases, missing grants or repeated canonical principals block review. Every ancestor must be active and authorize the requested action. The effective window is the intersection of all grant windows. The final query checks the original token, current organization, latest suite and database time after the provider read.

The adapter does not lock authority through a write. Keep writes disabled until the trusted identity provider and immutable submission history are installed and the final transaction can repeat checks under lock. Test concurrent revocation and emergency stop before opening any review endpoint.

#### Submission identity

Migration `0005_submission_origin` adds a nullable private column to the existing immutable decision row. The original token digest, organization, actor, client, operation, run, subject and revision pins are captured in the same insert. A replay returns the original decision without replacing its origin. Protect access to the runtime role and database backups. Only the public result travels in the receipt, HTTP, MCP and operator projections.

A server can pass a trusted `SubmissionSource` to `verificationServer` for both transports. It must bind the authenticated token to the installation and grant, verify the subject and its complete ordered contributors and resolve canonical delegation chains under local transaction locks. A provider failure aborts the write. The capture limits are 256 contributors and 64 ancestors per participant. No live source is installed by default.

Without that source a verification still records its native token binding. Review stays unconfirmed for token only rows and all earlier decisions. Never reconstruct missing lineage from current grants. For a new review, verify again with a new operation under an authorized source. Keep the original evidence. A replacement credential may retrieve the same actor and client result but cannot replace the original review authority. Stop review writers before rollback, retain the column and keep older writers out of the review path.

#### Transactional review history

Migration `0004_evaluation_reviews` adds one terminal review per workspace and run. Apply all migrations and refresh `prisma/grant_runtime.sql` before starting the new runtime. The shared role can check for a review using workspace and run identifiers. It cannot read reasons or insert reviews.

The optional writer requires a separate NOLOGIN group named `poggle_review_writer`. Apply `prisma/grant_review.sql` as migration owner. Only the dedicated review server login should inherit both the runtime and writer groups. Keep this access disabled during qualification. No HTTP or MCP review endpoint is enabled.

Apply migrations 0014 through 0016 with both review services stopped. Refresh the optional writer and attester grants. Enrollment starts empty. The runtime, writer and attester must have no direct access to review_keys or review_operators. Keep the enrollment authority separate from all three. Follow the key procedure below before starting review services.

Migration 0013 adds a separate proof for every new review. Preserve the old review rows without backfilling proofs. A previous audit digest cannot replay under version 5. Reconcile historical requests by their existing review rows.

1. With reviews held, create a separate NOLOGIN group named `poggle_review_attester`. Apply `prisma/grant_attester.sql` as migration owner. Use a dedicated direct login with only this membership in an isolated service. Keep its credentials and trusted receipt pins separate from the writer and evaluator. It can read sensitive token digests and authority facts. Never log SQL parameters, secrets or session proofs.
2. The attester must receive the authenticated operator command independently. Resolve trusted pins and the session on the server. Prepare and sign the intent as described below. Call `attestReview` with that direct database, session, command, `localReview` and the signed response. It verifies Ed25519, current eligibility and origin against stored records. It derives a version 5 digest over the binding, session ID, revision, facts, normalized command and proof. The proof binds the key fingerprint, exact context, signed lifetime and SHA256 of the UTF8 PostgreSQL JSONB text of the entire stored result. This internal hash is separate from portable receipt verification.
3. Only after `attested`, send the identical command to the writer with the same session and pins. The writer repeats verification. A deferred trigger checks the exact request, reason hash, action, reviewer, authority, session and result against the proof using database time. Keep constraints deferred. Proofs may outlive failed attempts. They grant no release authority. A new valid signature on the same body requires new evidence of review.
4. If verification is unavailable, maintain the hold. Check current authentication, the migration ledger, group separation, trusted keys and the audit row. After transient failure retry the identical command with its original request ID only while it remains valid. If the receipt expired, preserve it and submit a fresh operation for new evidence and human review. If it changed unexpectedly, stop writes and investigate before retrying. Never edit a stored decision to recover.
5. In isolation confirm a missing proof and a changed reason both yield zero reviews. Confirm an unchanged authorized retry yields one row. Check independent review of the code and role configuration before enabling any external caller.

`recordReview` accepts a server selected session and a command with a request UUID, an action of `approve` or `reject` and a reason. Retain the same request UUID for an identical retry. The review row is the audit event. It stores the reviewer, client, grant, installation, reason, authority revision and digest alongside the run reference and request. Preserve the immutable authority inputs separately so the revision can be audited. Never place token secrets in the reason.

The server supplies a trusted `ReviewSource`. Both reads must use stable ordering and return the same revision and facts for unchanged authority. The final read must lock the source of membership, delegation, artifact version, supersession and emergency stop state in the supplied transaction until commit. Avoid network calls and cached session claims. The source stage describes the upstream workflow, independent of the tentative local review. An identity provider that cannot provide these guarantees cannot be used to enable writes.

A workspace advisory lock serializes Poggle writers. The server checks eligibility, stages the review, reads authority again, locks the original native credential and workspace, and checks the signed decision and current suite against database time. A changed snapshot or final denial rolls back the transaction. A confirmed new row returns `recorded`. A matching retry with current eligibility returns `replayed`. A conflicting request or decision returns `conflict`. On `unconfirmed`, keep the operation held and reconcile using the original request. An ambiguous commit may already have succeeded. Review history is independent of release and never executes an effect.

For rollback stop attesters and review writers, drain transactions, remove both dedicated memberships, retain migrations through 0016, preserve all proof and audit rows and reconcile in flight requests before restoring a compatible service. Do not drop review history.

### Review signing key enrollment and withdrawal

This procedure governs human review only. It does not invalidate a historical signature, withdraw an already committed review, disable signing or stop downstream consumption. For a suspected compromise, stop affected workflows first, disable signing, reconcile affected operations and separately invalidate downstream decisions. Keep review endpoints closed until independent operator intent and managed permissions are qualified.

Use an isolated authorized administrator with the workspace setting scoped to a single transaction. Verify the public key from an independent source. Compute lowercase SHA256 over the Ed25519 public key in DER SubjectPublicKeyInfo format, for example with `openssl pkey -pubin -in public.pem -outform DER | openssl dgst -sha256` with pipefail enabled. Check both commands succeeded and verify the fingerprint separately. Never derive enrollment from an incoming token or request.

Bind parameters through the administrator's SQL client. Within a transaction set the workspace with `SELECT set_config('poggle.workspace_id',$1,true)`. For enrollment use the following separate statement with workspace, fingerprint, installation, organization, issuer, audience, environment and key ID in that order.

```sql
INSERT INTO poggle.review_keys(workspace_id,fingerprint,installation,context)
VALUES ($1,$2,$3,jsonb_build_object('organization',$4::text,'iss',$5::text,
  'aud',$6::text,'environment',$7::text,'kid',$8::text))
RETURNING workspace_id,fingerprint,installation,context;
```

Verify exactly one returned row against the trusted configuration before commit. One physical key has one installation and context per workspace for its entire lifetime. Use distinct key pairs across contexts. Rehearse a valid review and an incorrect context on disposable data.

For withdrawal, use a new transaction with the same workspace setting. Bind workspace and fingerprint separately for this statement.

```sql
UPDATE poggle.review_keys SET withdrawn_at=clock_timestamp()
WHERE workspace_id=$1 AND fingerprint=$2 AND withdrawn_at IS NULL
RETURNING workspace_id,fingerprint,withdrawn_at;
```

Confirm one matching row, commit and check the durable state from a fresh transaction. Zero rows or a lost response requires reconciliation. A review that acquired the shared row lock first may finish before withdrawal. A pending withdrawal blocks the final lock until commit or rollback. After that wait PostgreSQL checks receipt time, login freshness, session and token expiry, the authority deadline and both delegation chains again. Inspect the original request before retrying. After withdrawal expect `unconfirmed` even for an exact retry. Never restore or relabel the old key. Rotate to fresh material and issue a new operation and receipt for a fresh human decision. Never backfill legacy proofs. On rollback keep both services offline and preserve enrollments, withdrawals and history.

### Confirm an exact operator command

Keep public review disabled. This is a local service contract. No live signer,
enrollment service or operator interface is supplied. An independent administrator
must verify the human identity and custody of a dedicated Ed25519 key. Store
only the canonical 44 byte DER SPKI. Never reuse service keys or let the
writer enroll an operator. Within an owner transaction with the correct
workspace setting, use bound parameters and confirm one affected row.

```sql
INSERT INTO poggle.review_operators(workspace_id,spki,organization,installation,reviewer)
VALUES ($1,$2,$3,$4,$5);
```

1. The attester calls `prepareReviewIntent(db, session, command, localReview)`.
   A string is a hold. Only a returned object has a message to present.
   No database transaction stays open while the operator decides.
2. Independently inspect the verified receipt and evidence. Match its compact
   JWT SHA256 to receiptSha256. Display the complete subject, revision, suite,
   environment, tenant, run, operation, reviewer, action, trimmed reason,
   request, authority and expiry from the message. Reject unexpected scope,
   changes or ambiguous text. Cancel by discarding the unsigned message.
3. On explicit confirmation sign the exact UTF8 message with Ed25519, without
   a newline, reserialization or prehash. Send only `{spki,signature}` as the
   fifth argument of `attestReview`, both unpadded base64url. Keep the private
   key outside Poggle. The attester reconstructs the bytes from current state.
   A changed session, request, receipt or authority needs a new confirmation.
   An agent may transport this response but must never sign for the operator.
4. Only an attested result may proceed to recordReview. A lost response requires
   reconciliation by request before retrying. An existing proof pins its original
   key. If that key has been withdrawn, hold the old request. Only after proving
   no review exists may a human authorize a new request with a new key.
   An inconclusive lookup is a hold.

Withdraw with a separate owner transaction. Verify the affected row and commit.

```sql
UPDATE poggle.review_operators SET withdrawn_at=clock_timestamp()
WHERE workspace_id=$1 AND spki=$2 AND withdrawn_at IS NULL;
```

The database locks enrollment before final freshness checks and on replay.
Withdrawal cannot undo committed decisions. Keep old proofs and keys for audit.
Verify intent_signature over intent_message with operator_spki offline. Treat
those bytes as sensitive because they include the reason and session ID.
The database checks column agreement and key scope. It trusts the isolated
attester for cryptographic verification. Compromise of that login requires
holding reviews and independently checking stored signatures and enrollments.
