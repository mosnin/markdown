# Auth architecture

Context Store uses Supabase Auth with email magic links as the sole V1 sign-in method. This document covers the implementation structure, the session flow, and how to extend auth in later prompts.

---

## Overview

```
Browser request
  → middleware.ts           (session proxy — refreshes JWT silently)
  → Server Component        (getRequestContext / requireAuthenticatedUser)
  → page renders or redirects

Sign in flow:
  /sign_in (form)
    → signInWithEmail server action
    → Supabase sends magic link email
    → user clicks link → /auth/callback?code=xxx
    → exchangeCodeForSession (PKCE)
    → redirect to /app
```

---

## File map

| File | Purpose |
|---|---|
| `src/proxy.ts` | Next.js proxy (formerly middleware). Runs on all non-static requests: CSP nonce, then delegates to `src/lib/supabase/proxy.ts`. It must sit beside `src/app`; at the repo root Next never ran it. |
| `src/lib/supabase/proxy.ts` | Session refresh logic. Creates a Supabase client wired to request cookies and calls `getUser()` to refresh expired JWTs. |
| `src/lib/supabase/browser.ts` | Browser-side Supabase client factory. Use in Client Components only. |
| `src/lib/supabase/server.ts` | Server-side Supabase client factory. Use in Server Components, Server Actions, Route Handlers. |
| `src/server/auth/get_request_context.ts` | **The canonical entry point for auth state.** Returns `{ user, isAuthenticated }`. Extend this for workspace and permission context. |
| `src/server/auth/require_authenticated_user.ts` | Convenience guard. Calls `getRequestContext` and redirects to `/sign_in` if unauthenticated. |
| `src/app/sign_in/page.tsx` | Sign in page (server component, checks auth, redirects if already signed in). |
| `src/app/sign_in/sign_in_form.tsx` | Sign in form (client component, uses `useActionState`). |
| `src/app/sign_in/actions.ts` | Server action: `signInWithEmail` — calls Supabase OTP. |
| `src/app/auth/callback/route.ts` | Route handler that exchanges the magic link `code` for a session. |
| `src/app/app/actions.ts` | Server action: `signOut` — clears session and redirects to `/sign_in`. |
| `src/components/product/user_menu.tsx` | Client component: user email + sign out dropdown in the sidebar. |

---

## Session proxy

`middleware.ts` runs on every non-static request. It does **not** enforce route access — it only refreshes the Supabase session cookie so JWTs stay valid across page navigations.

Important: the proxy calls `supabase.auth.getUser()`, not `getSession()`. `getUser()` validates the JWT against the Supabase server, which is required for correct token refresh behavior.

---

## Route protection

Route protection is enforced in **server components**, not middleware. The pattern:

```ts
// In any protected layout or page:
const user = await requireAuthenticatedUser();
// If no session → automatic redirect('/sign_in')
// If session present → user object returned
```

The `/app` route tree is protected at `src/app/app/layout.tsx`, which means all child routes inherit the auth guard automatically.

### Why not middleware?

Middleware runs before the Next.js rendering pipeline. Route-level protection in server components is:
- More reliable (verifies with Supabase server, not just cookie presence)
- Easier to extend (workspace checks, permission checks)
- More composable (each layout can add its own guards)

---

## Request context

`getRequestContext()` is the single source of truth for auth state on the server.

```ts
const ctx = await getRequestContext();
// ctx.user        — Supabase User | null
// ctx.isAuthenticated — boolean
```

**Do not call `supabase.auth.getUser()` directly in product code.** Always go through `getRequestContext()` so that future extensions (workspace context, permissions) are available in the same call.

### Extending request context

When workspace and permissions are added, extend `RequestContext` in `get_request_context.ts`:

```ts
export interface RequestContext {
  user: User | null;
  isAuthenticated: boolean;
  // Add here:
  workspace: WorkspaceContext | null;
  permissions: PermissionContext | null;
}
```

And update `getRequestContext()` to resolve those fields after auth is confirmed. Everything downstream (`requireAuthenticatedUser`, layouts, pages) will automatically gain access.

---

## Magic link flow (detailed)

1. User visits `/sign_in`, submits email.
2. `signInWithEmail` server action calls `supabase.auth.signInWithOtp({ email, options: { emailRedirectTo } })`.
3. Supabase sends an email with a link to `/auth/callback?code=xxx` (PKCE flow).
4. User clicks the link. `/auth/callback/route.ts` calls `supabase.auth.exchangeCodeForSession(code)`.
5. Supabase issues session cookies. Route redirects to `/app`.
6. Subsequent requests carry the session cookie. Middleware refreshes it silently.

### Supabase dashboard requirements

- **Enable Email OTP**: Authentication → Providers → Email → "Enable Email OTP"
- **Redirect URL allow-list**: Authentication → URL Configuration → Redirect URLs
  - Dev: `http://localhost:3000/auth/callback`
  - Prod: `https://your-domain.com/auth/callback`
- **Site URL**: Authentication → URL Configuration → Site URL

---

## Sign out

The `signOut` server action (in `src/app/app/actions.ts`) calls `supabase.auth.signOut()` and redirects to `/sign_in`. It's invoked from `UserMenu` in the sidebar.

---

## External API auth (bearer tokens)

API route handlers do not use the cookie-based session. Instead, they use a separate auth path: `getConnectionContext()`.

```
External API request
  → Authorization: Bearer csk_v1_<64hex>
  → getConnectionContext(request)
        → createAdminClient()  (service role, bypasses RLS)
        → lookup token by prefix
        → verify sha256 hash (timingSafeEqual)
        → load connection + box scopes
        → return ConnectionRequestContext
  → route handler checks ctx.allowedBoxIds
  → data queries use adminClient with explicit workspace_id filters
```

### Two auth systems — never mix

| Property | Human session (`getRequestContext`) | API token (`getConnectionContext`) |
|---|---|---|
| Client | Cookie-based (`createClient`) | Admin (`createAdminClient`) |
| RLS | Active | Bypassed — app-level filters required |
| Identity | Supabase `User` | `Connection` record |
| Scope | Workspace | Set of allowed boxes |
| Entry point | `get_request_context.ts` | `get_connection_context.ts` |

### Token format

```
csk_v1_<64 hex chars>
Bearer csk_v1_a3f9bc12d7...  (Authorization header)
```

Stored in DB:
- `token_prefix` = first 8 hex chars — indexed, used for fast lookup
- `secret_hash` = sha256 of the 64 hex chars — compared with timingSafeEqual

The raw secret is never persisted. It is shown to the user once at creation/rotation time.

### Admin client security contract

`createAdminClient()` uses the `SUPABASE_SERVICE_ROLE_KEY`, which bypasses all RLS policies.

Rules:
- NEVER use the admin client in human-facing product code. Only for API token auth.
- ALWAYS add explicit `workspace_id` and `box_id` ownership filters to every query.
- The admin client should only be called from `get_connection_context.ts` and API route handlers.

### Connection context type

```ts
interface ConnectionRequestContext {
  connection: Connection;      // The authenticated connection
  workspaceId: string;         // connection.workspace_id
  allowedBoxIds: Set<string>;  // connection_box_scopes → box_id set
  tokenId: string;             // For last_used_at tracking
}
```

See `src/server/auth/get_connection_context.ts` and `docs/connections_v1.md` for full details.

---

## Sign in with Admetos (optional)

Set `ADMETOS_ISSUER`, `ADMETOS_CLIENT_ID` and `ADMETOS_CLIENT_SECRET` (all
three) and Admetos becomes the **only** human sign-in. Leave any one unset and
nothing changes. `SUPABASE_JWT_SECRET` (the project's JWT secret) is also
required when it is on.

**One seam.** `src/server/auth/identity.ts` answers who is signed in
(`getSignedInUser`), updates profile metadata, signs out, and says what the
sign-in page shows (`hostedSignIn`) and whether passwords exist
(`identityCapabilities`). `createClient()` in `src/lib/supabase/server.ts`
picks the right token. Pages and components never check the provider.

**Flow** (`src/lib/admetos/`, routes under `/api/auth/admetos/*`): code flow +
PKCE S256 + state + nonce, `resource=urn:admetos:app:poggle` on the authorize
and token requests, discovery whose `issuer` must match, ES256 only. The ID
token is checked for iss, aud, exp, azp and nonce; the access token for
`at+jwt`, the app audience, one `org` object with a person's role (`app` is
refused) and the same `sub`.

**Sessions.** The cookie holds a random token; `admetos_sessions` stores its
SHA-256. Each request mints a 5-minute HS256 token for Supabase
(`iss = poggle:admetos`, `session_id`, and the claims a Supabase Auth token
gives RLS: `role`, `aud`, `email`, `aal`, `is_anonymous`, `app_metadata`). The
browser gets one from `/api/auth/admetos/token` for Realtime.

**Realtime.** Presence, note edit notices, Yjs updates and cursors, operator
run events, project session events and the activity feed all ride private
channels (`src/lib/realtime/topics.ts`, the one place topics are named and
channels opened). The browser's channels come from `useSupabaseBrowserClient`,
which carries the minted token under Admetos and the cookie session otherwise.
Supabase Realtime authorizes each join, broadcast and presence track through
the RLS policies on `realtime.messages`
(`20261208000001_private_realtime_channels.sql`): reading needs membership of
the workspace that owns the topic's record (note, branch, run, project or
workspace), presence needs membership, broadcast needs a role that can write
and is open only on note edits and Yjs, and operator runs, projects and the
activity feed take no writes from end users. Both policies also pass the
identity gate. The token names no workspace: membership decides, request by
request. One dashboard step per project: Realtime settings, turn off "Allow
public access", so the same topic cannot be opened as a public channel with
the anon key. `src/tests/integration/realtime_channel_rls.test.ts` runs the
policies on a real Postgres and checks that a user cannot join, send to or
track presence on another workspace's channels.

**Supabase Auth is refused end to end.** The sign-in, sign-up, reset and
callback flows redirect away; its cookies are never read or refreshed; and
migration `20261207000001_admetos_identity.sql` adds a restrictive
`identity_gate` policy to every table and to `storage.objects`. Once the app
sets `identity_settings.admetos_only` (at boot and on every sign-in), the
database accepts only tokens minted for an active, unrevoked, unexpired session
of a user who is not suspended. A token Supabase Auth issued reads nothing.
New tables must call `public.apply_identity_gate('public.<table>')`; a test
enforces it. Turning Admetos off again needs
`update identity_settings set admetos_only = false;`.

**Linking.** On a subject's first sign-in only, it links to an existing account
whose email matches the verified email, and only when exactly one matches (more
than one: refused). Linking runs in one transaction and revokes, never
deletes: Supabase refresh tokens and sessions, the password (disabled),
earlier Admetos sessions, and every connection and connection token. Later
sign-ins resolve by subject alone.

**Org.** Workspaces are single-owner, so the `org` claim (id, slug, name, role)
is recorded on the user's link in `admetos_identities` and refreshed on every
sign-in.

**Back-channel logout** (`POST /api/auth/admetos/backchannel-logout`): a
`logout+jwt` with the back-channel event, no nonce, at most 5 minutes old; a
replayed `jti` is refused. It revokes by `sid`, else every session of `sub`.

**Manifest:** `public/.well-known/admetos-app.json` (`id: "poggle"`), on
`https://poggle.xyz`, the marketing site's canonical host.

### Agent tokens on MCP

`/api/mcp` also accepts an Admetos agent token (Admetos ADR 0011): a
five-minute ES256 `at+jwt` with `aud` = `urn:admetos:app:poggle`, an
`agent:<agt_id>` subject and `org.role` = `agent`. It is checked offline in
`src/lib/admetos/agent_token.ts` (issuer, audience, `typ`, lifetime, agent
shape; a person's token is refused by name), only when Sign in with Admetos is
configured. Poggle access tokens (`cso_a_`) are unchanged.

- **Which workspace.** The one owned by someone who signed in with Admetos in
  the token's org as its owner or admin (`admetos_identities.org_id`,
  `org_role`). None is a 403 `no_workspace`; more than one is a 403
  `ambiguous_workspace`. A member's personal workspace is never reachable.
- **As whom.** Role `member`, client id `admetos:<agt_id>`, so writes are
  attributed to the agent and share the per-client write budget.
- **Scopes.** The manifest declares `context:read` and `context:write` under
  `auth.agents.scopes`. Read maps to `context:read`, `context:search`,
  `context:bundles` and `relay:read`; write adds `context:propose` and
  `relay:write`. Neither grants `context:generate` or `context:branch`: an
  agent from another app writes through review.

### Person tokens on MCP

`/api/mcp` also accepts a person's Admetos access token: what the org's MCP
gateway sends after its token exchange, or what any MCP client a person signed
in at Accounts holds. It is checked offline in `src/lib/admetos/person_token.ts`:
ES256, issuer, `typ: at+jwt`, Poggle's audience among the token's audiences
(userinfo may sit beside it; the gateway's and the bus's audiences are
refused), a lifetime of at most five minutes, one org whose role is `owner`,
`admin` or `member`, and a `client_id` that is not the subject. Agent tokens,
machine tokens (`role: app`) and delegated tokens (`act`) are refused here.
`/api/mcp` picks the verifier by the token's shape; both verify fully.

- **As whom.** The Poggle account linked to the token's subject when that
  person signed in with Admetos (`admetos_identities`). Never signed in: 403
  `not_linked`. Suspended: 403 `account_suspended`.
- **Where.** The workspaces of the token's org (as for agents), narrowed to
  those where the person holds a live role. None: 403 `no_workspace`; more
  than one: 403 `ambiguous_workspace`.
- **With what.** Their live role there, so viewers cannot write. Scopes:
  `context:read` gives read, search, bundles and relay reads; `context:write`
  adds propose, generate, branch and relay writes, each kept only if the
  role could consent to it on Poggle's own consent screen. Client id
  `admetos:<client_id>` for attribution and the write budget.
- **Gateway listing.** `tools/list` tags each tool with
  `_meta["com.admetos/scopes"]` (`context:read` or `context:write`), so the
  gateway lists write tools only to tokens that can use them. The manifest's
  `mcp.url` is what declares the endpoint; a test parses the manifest with the
  Admetos contract when that checkout is present.

### Shared model and events

Poggle's nouns in the Admetos model (`src/lib/admetos/objects.ts`, the
manifest's `objects`): `session` is a `thread`, `log_entry` is a `message`,
`note` is a `document`. Each is named `urn:admetos:poggle:<kind>:<id>` and
opens at `https://poggle.xyz/app/o/<kind>/<id>`, which checks the record
against the signed-in workspace and redirects to the project page (sessions
and log entries) or shows the note read-only.

With `ADMETOS_EVENTS_URL` set as well as the three sign-in variables, Poggle
publishes `com.admetos.poggle.session.started`, `session.ended`,
`log_entry.created` (only entries of importance 5: decisions, blockers,
checkpoints, limits) and `note.created`. Each of those changes writes a row to
`admetos_outbox` from a trigger, in the same transaction as the change
(`supabase/migrations/20261211000001_admetos_outbox.sql`), so a crash after the
commit delays the event and never loses it. The service that made the change
then takes the fast path: it keeps the request's `traceparent` on the row and
hands it to Inngest (`admetos/publish`), which sends that row at once. Every
minute the `drain-admetos-outbox` function sends whatever is due: rows the fast
path never reached and rows whose send failed. Each send first claims its row
with a conditional update, so no row is sent twice at once; the function reads
the record, builds a CloudEvent whose id is derived from the change's event,
record and time (the same on every resend), mints an org machine token
(`events:publish`) and posts it. A transient failure backs off exponentially
(30 seconds, doubling, at most 6 hours); after 8 attempts the row stays as a
dead letter and an error is logged naming it. A refusal settles the row
unsent, with the reason in `last_error`. Sent rows are pruned after 7 days;
unsent rows are kept (`src/server/services/admetos_outbox_service.ts`).
The event's org is the one the workspace owner signed in with; a workspace
whose owner never did publishes nothing. Cards carry labels only: a session's title, a log entry's type
("Decision"), a note's title. Never a summary, a note body, a payload or a
file path. A resumed session links `from` the one it continued; a log entry is
`part_of` its session.

### Leaving an org

With `ADMETOS_WEBHOOK_SECRET_KEY` set as well as the bus variables, Poggle
consumes `com.admetos.accounts.member.removed`, `member.role_changed` and
`person.erased` (`src/lib/admetos/inbound.ts`). An hourly Inngest function makes one bus
subscription per type for every org an identity link records, with an
`events:subscribe` machine token, and keeps the signing secret sealed
(AES-256-GCM, bound to its org and subscription). `POST /api/webhooks/admetos`
verifies `admetos-signature` (HMAC-SHA256 over `t.body`, constant time, five
minutes either way; every refusal is 401) and ignores an event unless it comes
from Accounts, its `data.org` is the envelope's org and its subject is the
person's URN. One SQL function (`admetos_apply_member_event`) then records
`(org, event id)` and applies the change in the same transaction, so a
redelivery changes nothing.

Poggle workspaces are single-owner, and an org reaches them through the
workspaces its owners and admins own (the rule Admetos agent and person tokens
already follow). A removal deletes the person's memberships in those
workspaces, except one they own. When their Poggle sign-in was for that org,
it also clears the org from their identity link (so their own workspace stops
being the org's) and revokes their Admetos sessions, which the database's
identity gate then refuses at once. Their person tokens find no workspace in
the org and are refused. A role change sets the org role on an existing link,
as signing in would; it never creates a link or a membership and never changes
a role Poggle granted in a workspace. Both write a `member.removed` or
`member.role_changed` audit event by the system actor `admetos`.

Membership changes apply newest first, whatever order they arrive in.
Accounts stamps `membershipVersion` on `member.removed`,
`member.role_changed` and `person.erased`, and on the `org` claim of a
sign-in or person token. Poggle keeps the newest version it applied per
(issuer, org, person) in `admetos_membership_marks`, a row that outlives the
membership and the account and is never erased
(`supabase/migrations/20261213000001_admetos_membership_versions.sql`; the rule
is `membershipChangeApplies` in `src/lib/admetos/membership.ts`). Events go
through `admetos_apply_member_change`, which admits the change first: one
older than the mark is recorded and ignored, an unstamped one is older once a
mark exists, and an erasure applies whatever its version. A sign-in whose
token is older is refused (`membership_stale`) before anything is written, so a
token issued before a removal cannot put the org link back; a person token
that is older is refused on `/api/mcp` (403 `stale_membership`) and never
moves the mark. `src/tests/integration/admetos_member_events.test.ts` runs the
ordering cases against real Postgres.

`person.erased` means the person deleted their Admetos account. Accounts sends
it once per org they belonged to, after `member.removed`, but either may arrive
first, so `admetos_apply_person_erased` performs the removal itself (audited as
`member.removed` with reason `erased`) under the same `(org, event id)` record.
It deletes their notification preferences, feed cursors and OAuth consents in
the org's workspaces. The first `person.erased` from any org erases the
account, since the Admetos account is gone whatever other org or workspace
they were in: everything it could be entered with ends, the Supabase Auth email
and phone are cleared and the name becomes "Former member", their Supabase
identities, passkeys, OAuth tokens and personal preferences are deleted, the
account is banned, the identity link's org is cleared and the link is marked
`erased_at`, and a `person.erased` audit event is written in each workspace
they own. A later erasure from another org only ends their place there. The
account row and the workspaces they own stay, so documents keep their owner id
and every name Poggle shows for them reads "Former member". Signing in with
the same subject is refused (`account_erased`) before the org link could be
filled in again, and their person tokens on /api/mcp are refused too.

### The org and its agents

Poggle also consumes the org and agent lifecycle
(`supabase/migrations/20261212000001_admetos_lifecycle.sql`), each type on its
own subscription and recorded under `(org, event id)` like the member events:

- `com.admetos.accounts.installation.removed` (only when `data.appId` is
  `poggle`): the Admetos sessions of the people whose sign-in was for the org
  are revoked, and `admetos_org_ends` refuses the org's agent and person
  tokens. The next sign-in through the org means Poggle is installed again and
  lifts it.
- `com.admetos.accounts.organization.deleted`: the same for good (it refuses
  sign-in, `org_deleted`), and those people's memberships in the org's
  workspaces, except ones they own, and their org links end.
- `com.admetos.accounts.agent.revoked` and `com.admetos.govern.agent.deleted`:
  `admetos_agent_blocks` refuses the agent's tokens for good.
- `com.admetos.govern.agent.status_changed`: any status but `active` refuses
  the agent's tokens; `active` lifts only a block a Govern status set, and only
  when the event is not older than it.

Accounts events count only from `adm://accounts` and when `data.org` is the
envelope's org; Govern's only from `adm://govern` or one of its instances.
Admetos's events spec says the two org events cannot reach the app being
removed or the apps of a deleted org, because the grant is gone when the event
fans out; Poggle handles them anyway, so the effect is right if one is ever
delivered.

## Future extensions

| Feature | Where to add |
|---|---|
| OAuth providers (Google, GitHub) | New action in `sign_in/actions.ts` + new UI in `sign_in_form.tsx` |
| Workspace membership check | Extend `RequestContext`, resolve in `getRequestContext` |
| Role-based permissions | `src/server/policies/` + new field in `RequestContext` |
| Session expiry handling | Already covered by middleware proxy refresh |
| Account management (email change, etc.) | `src/app/app/settings/` + new actions |
| Token expiry enforcement | Set `connection_tokens.expires_at`; checked in `getConnectionContext` |
| Write proposals via API | Add `propose_writes` handler; check `permission_mode` in route handler |
