# Poggle on Prisma Postgres and Cloudflare

## Decision

Keep one durable verification history in Prisma Postgres. A caller receives the committed decision directly from Poggle. Cloudflare can protect ingress, wake subscribers and deliver large artifacts without becoming part of the database commit. A queue outage delays notifications. It must never change the verdict or require the agent to submit the operation again.

**Implemented here**. The independent Node service uses the PostgreSQL driver `pg` with Prisma Postgres. The optional publisher below sends a small change notice from the existing database outbox. Both run independently of the old application. There is no hosted deployment, automatic delivery loop, consumer or live performance result in this change.

**Prisma boundary**. Prisma Postgres is the managed database. The kernel does not use Prisma ORM. Preserve its parameterized SQL, migration ledger, transaction scoped workspace, forced row security, advisory locks and atomic outbox. If a typed Prisma Client is useful for dashboards, generate it from a reviewed read model and test tenant isolation inside a single scoped transaction. Keep one migration owner and never run a second schema manager against this schema.

The transitional web app still uses legacy authentication, membership and other services. Retiring Supabase requires replacing those dependencies, reconciling identities and workspace IDs, validating import counts and hashes, rehearsing restore and cutting over each caller. The standalone native API is the first pilot. Keep independent approval disabled pending trusted identity history, revocation locking and managed database tests.

## Isolated pilot

1. Follow the [database setup](prisma-postgres.md) on an empty authorized Prisma Postgres instance with synthetic workspaces. Run migrations through 0005 with the direct owner connection on `db.prisma.io`. Use a restricted pooled login on `pooled.db.prisma.io` for `POGGLE_PRISMA_DATABASE_URL`. Require TLS with certificate checks. Set `POGGLE_VERIFICATION_STORE=prisma` and start `pnpm prisma:verification` near the database. Test the independent API before adding an edge proxy.
2. Create a separate NOLOGIN group `poggle_dispatcher`, apply [the dispatcher grants](../prisma/grant_dispatcher.sql) as owner and give only that group to a dedicated restricted login. Keep migration, runtime and review credentials out of the publisher. Verify the managed pool supports transaction local role selection. An incompatible permission or role check must stop delivery.
3. Choose one synthetic workspace and its current organization. Confirm `publish_events` is enabled before generating test traffic. Provision a private test queue, a consumer with durable deduplication and a dead letter queue. Use a dedicated Cloudflare API token limited to Queues Write on the pilot account. Check the destination against the organization in operator configuration. Never take the destination or credentials from a request or event.
4. Supply the following secrets and settings only to the publisher process. The database URL uses the dedicated login, port 5432 and only `sslmode=require`. Use lowercase 32 digit hexadecimal account and queue IDs. The workspace is a UUID. The organization must match the database exactly.

    ```text
    POGGLE_PRISMA_DISPATCH_URL
    POGGLE_CF_ACCOUNT_ID
    POGGLE_CF_QUEUE_ID
    POGGLE_CF_QUEUE_TOKEN
    POGGLE_CF_WORKSPACE
    POGGLE_CF_ORGANIZATION
    ```

5. From the repository root with development dependencies installed, run a single batch using `node --import tsx scripts/cloudflare-notices.ts --dispatch`. It claims up to four notices for 60 seconds. Network requests run outside SQL transactions with a five second timeout and no redirects. Output counts describe this batch only. A pending count or a configuration failure produces a nonzero exit. Zero claimed can also mean an ineligible workspace, a binding mismatch or active leases. Check the database backlog separately.

### Delivery contract

Use exactly one delivery route per workspace. Each outbox row has one delivered timestamp. Two independent publishers would divide events between them. Keep any other relay off this feed until there is a downstream fanout service or a delivery table keyed by destination. Leave the separate legacy Admetos relay untouched.

The only JSON message body is a version, event UUID, workspace UUID and origin. Treat even these identifiers as private metadata. The queue carries no approval, actor, proof, token or access grant.

```json
{"version":1,"event_id":"11111111-1111-4111-8111-111111111111","workspace_id":"22222222-2222-4222-8222-222222222222","origin":"verification"}
```

A confirmed HTTP 200 with success and no errors permits an acknowledgement only while the same lease and current workspace binding are valid. Disabling publication cannot recall an in flight message. An ambiguous send or failed acknowledgement leaves the row available after expiry. Retry with bounded backoff and jitter. Alert on repeated failures and oldest pending age. A queue dead letter policy covers consumer failures only. The operator must monitor publisher failures separately.

The consumer must validate the schema, reject unknown tenants and treat the notice solely as a signal to refresh. Deduplicate by workspace and event ID with a durable unique constraint. Commit the deduplication entry with any durable work it creates. Use the same idempotency key for external effects. Never assume delivery order. Check current permission on every refreshed read. Fetch the latest authorized snapshot on reconnect. Queue ingestion alone does not prove consumption.

## Rollout order and exit tests

1. **Ingress**. Put Cloudflare WAF and rate limits before the native HTTP and MCP routes. Restrict origin access to authenticated ingress. Bypass caches for authenticated traffic, enforce body limits and redact credentials and evidence from logs. Test blocked origin bypass, tenant mismatch, expired keys, retries and immediate revocation.
2. **Notifications**. Run the publisher against a synthetic queue. Interrupt it after ingestion and before acknowledgement. Confirm the duplicate has one durable consumer effect. Exercise queue unavailability, stale organization bindings, expired leases, consumer restart and dead letter replay. Keep the original API usable during the outage.
3. **Live review**. A Worker can route notices to a Durable Object per workspace with hibernating WebSockets. Reauthorize subscriptions on connection, expiry and membership change. Send a refresh hint only to authorized recipients. After a disconnect, recover state from Poggle. Close revoked connections. Never use socket presence to establish review authority.
4. **Evidence**. Store large immutable files in private R2. Bind object key, size, content digest and version to the Postgres record after upload verification. Clean up orphan uploads. Authorize downloads through a Worker when immediate revocation matters. Test tampering, object substitution and revoked access. Keep the existing optional bundle cache and diff Workers separate from private verification reads.
5. **Long running checks**. Use Workflows for waits, retries and timeouts only after step idempotency and budget accounting are proven. Resume with the original operation identity and recheck authority. Keep all decisions and access grants out of KV and response caches.
6. **Optional database acceleration**. Measure a Worker read path using Hyperdrive against the direct Prisma endpoint with an independent restricted login and query caching disabled. Use a request scoped PostgreSQL client and transaction local workspace state. Keep the existing Node host validation intact. Avoid stacking two transaction poolers. Test alternating tenants on reused connections, role changes, cancellation and revocation before considering adoption.

Record baseline and pilot p50, p95 and p99 verification latency, database wait time, connection count, queue lag, duplicate effects, failed authorizations and cost per thousand completed verifications at the same load. Require zero unauthorized disclosures, lost committed decisions and duplicate durable effects. Adopt acceleration only where measurements justify it. Roll back by stopping dispatch, retaining pending rows, reconciling accepted messages and draining or replaying the queue before changing routes. Continue serving the native database through protected ingress.

## Provider references

[Prisma connection pooling](https://www.prisma.io/docs/postgres/database/connection-pooling) · [Queue API](https://developers.cloudflare.com/api/resources/queues/subresources/messages/methods/push/) · [Delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) · [Dead letter queues](https://developers.cloudflare.com/queues/configuration/dead-letter-queues/) · [WAF](https://developers.cloudflare.com/waf/) · [WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) · [R2 access](https://developers.cloudflare.com/r2/buckets/public-buckets/) · [Workflows](https://developers.cloudflare.com/workflows/) · [Hyperdrive for Prisma Postgres](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/prisma-postgres/) · [Query caching](https://developers.cloudflare.com/hyperdrive/concepts/query-caching/)
