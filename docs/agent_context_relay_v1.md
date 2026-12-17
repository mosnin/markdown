# Agent Context Relay v1

The pivot from Context Store (boxes / notes / proposals / workflows) to Poggle
as **shared memory for coding agents**. See `PRODUCT.md` for the product
argument; this document is the engineering record: what landed, how it works,
and what has not been built yet.

---

## The scenario this is designed around

1. Claude Code, on plan A, works for three hours on `feat/idempotent-charges`.
   Its hooks log prompts, edits, commands, test runs, and two decisions.
2. It hits a usage cap. The process is killed mid-tool-call. Its `SessionEnd`
   hook may not fire at all.
3. You open Codex on plan B, same repo.
4. Codex's `SessionStart` hook calls `GET /api/v1/relay/handoff`. The response
   is injected into its context before it reads a single file.
5. Codex starts knowing the goal, that the Stripe replay test approach was
   already ruled out, that the retry middleware is half-written, and that
   charges are keyed on `(merchant_id, request_id)` by deliberate choice.

Every design decision below serves some step of that sequence.

---

## Data model

`supabase/migrations/20260909000001_agent_context_relay.sql`

| Table | Purpose |
|---|---|
| `projects` | The unit context relays around. Slug derived from the git remote so a laptop, a CI runner, and a teammate's clone land on one project. |
| `agent_sessions` | One run of one agent. Carries `account_label` (which plan burned the tokens) and `end_reason` (`usage_capped` is first-class). `resumed_from_session_id` is the relay edge. |
| `session_events` | Append-only log. `summary` is what a brief carries; `payload` is the detail. `importance` 0–5 is the salience score the assembler sorts on. |
| `session_checkpoints` | Distilled state over a sequence range: goal, done, in_flight, blocked, decisions, next_steps, files_touched, open_questions. |
| `handoff_briefs` | Materialised briefs — the audit trail of what context crossed between accounts. |

### `append_session_events(session_id, events)`

One `SECURITY DEFINER` function does the whole write, under a row lock on the
session:

1. Locks the session — serialises sequence allocation across concurrent hooks.
2. Skips events whose `client_event_id` was already accepted.
3. Assigns sequences from `event_count + 1`.
4. Advances `event_count`, `last_seen_at`, and the usage counters.

It returns only the rows it actually inserted, so a replayed batch fans out to
zero webhooks. Duplicates do not consume a sequence number, which keeps the log
gap-free.

### RLS

Reads are workspace-member-scoped through the existing `owns_workspace()`
helper. There is deliberately **no insert or update policy for `authenticated`
on `session_events`**: events arrive from machine tokens through the service
role, and no UI path may rewrite history. Projects are the exception — humans
create and rename those.

---

## Ingest

`src/server/services/session_ingest_service.ts`

Three properties, in priority order:

1. **Do not block the agent.** Hooks run inline in the agent's process. Webhook
   fan-out is fire-and-forget and never awaited.
2. **Be idempotent.** Hooks retry from an on-disk spool after the process was
   killed — which is precisely the case we exist to serve.
3. **Do not lose an event to a validation quibble.** Unknown event types degrade
   to `custom`; unparseable importance degrades to the type's default. A partial
   log beats no log.

The one hard limit is payload size (64KB): a 4MB stdout dump per tool call would
make the log useless and expensive at once, so oversized payloads are replaced
with a marker.

### Redaction

`src/server/services/session_event_redaction.ts` — scrubs on the way in, on top
of the client-side pass in the CLI. Two passes because the client is code we do
not control once installed: an old shim, a custom integration, or a curl
one-liner will send raw text.

Covers bearer tokens, this product's own relay keys, GitHub / Anthropic /
OpenAI / AWS / Slack credentials, JWTs, connection-string credentials,
`SECRET=`-style shell assignments, and PEM private key blocks. Sensitive object
keys (`password`, `*_token`, `authorization`, …) are blanked regardless of the
value's shape. Depth-, node-, and length-capped so hostile input terminates.

---

## Handoff brief assembly

`src/server/services/handoff_brief_service.ts`

**Deterministic — no model call.** Same log plus same budget produces the same
brief byte for byte. A brief you cannot reproduce is one you cannot debug, and
an agent that gets a different story on each reconnect is worse off than one
that gets none. Model-written prose belongs upstream in checkpoint distillation,
where its output is stored and auditable.

**Budgeted in priority order.** Blocks are emitted cheapest-to-lose-last:

| Priority | Section | Why it ranks here |
|---|---|---|
| 0 | Header + why the last session stopped | A cap means unfinished, not done |
| 10 | Goal | Everything else is unreadable without it |
| 20 | Blocked / already tried and failed | Re-running a failed approach is the most expensive mistake a fresh agent makes |
| 30 | Open questions | |
| 40 | Decisions already made | Re-litigating them silently diverges the work |
| 50 | In flight | Half-applied edits are invisible in a clean-looking repo |
| 60 | Next steps | |
| 70 | Already done | |
| 80+ | Per-session log | Evidence for the above |
| 200 | Files touched | An agent can read the repo; it cannot recover a decision nobody wrote down |

Blocks are all-or-nothing — half a "Decisions" list reads as if it were
complete. When a block is skipped the assembler keeps going, because a later
block may still fit, and the footer says how many were dropped.

Checkpoints are preferred over raw events; salient events are only fetched for
sessions whose checkpoint has fallen behind the log.

---

## API

All under `/api/v1/relay`. Auth is a relay key or an OAuth token with the new
`relay:read` / `relay:write` scopes.

| Method | Path | Purpose |
|---|---|---|
| POST | `/sessions` | Open or resume a session (idempotent on project + external_id) |
| GET | `/sessions?project=` | List sessions; marks stale ones idle |
| GET | `/sessions/{id}` | One session plus a page of its events |
| PATCH | `/sessions/{id}` | `{action:"heartbeat"}` or `{action:"end", end_reason}` |
| POST | `/events` | Batch append. Accepts `session_id` **or** an inline `session` descriptor so one request can open-and-log |
| POST | `/checkpoints` | Write distilled state |
| GET | `/handoff?project=&budget=` | The brief. `format=markdown` returns raw text for piping into an agent |
| GET | `/stream?project=` | SSE: backfill then live events across every session on the project |

### Auth

`src/server/auth/relay_auth.ts`. Hooks cannot complete an OAuth browser dance at
the moment they need to log an event, so the relay accepts a second token
family: `pgr_v1_<64hex>` relay keys, stored like connection tokens (prefix for
lookup, sha256 for verification) under a connection of type `agent_hook`.

Resolved here rather than through the deprecated `csk_v1_` path, which is
env-gated off in production and should stay that way. A relay key can append to
the log and read briefs and can do nothing else; the log is append-only at the
database level, so a leaked key cannot rewrite history.

---

## Hooks (`cli/poggle.mjs`)

Zero dependencies, Node 18+. It has to run before `npm install`, in a fresh
container, on whatever Node the user has.

```
poggle init                     install hooks into this repo
poggle brief [--budget N]       print the handoff brief
poggle log <type> <summary>     log one event
poggle checkpoint --summary S   write distilled state
poggle end [--reason R]         close the session
poggle status                   config + spool state
poggle hook <HookEventName>     internal: called by agent hooks
```

`poggle init` writes `.poggle.json`, merges hook entries into
`.claude/settings.json` (replacing only its own entries, leaving other hooks
alone), installs a `post-commit` git hook if none exists that it did not write,
and gitignores the spool.

**The `SessionStart` behaviour is the product**: it logs the start, fetches the
brief, and emits it as `hookSpecificOutput.additionalContext`, which the runtime
injects into the model's context.

**Recovery after interruption.** The CLI writes each event under
`.poggle/relay/<destination>/<session>/spool/` before sending. Each invocation
retains its selected destination through acknowledgement. The destination
depends on the API URL, project, account label and credential. The session
depends on the external session ID. File notes and transcript cursors follow
the same boundary. Hooks require a valid session ID. A missing or invalid ID
is reported without dispatch or persistence. Ordinary CLI logs use the active
session for this destination or create one.

Resume the original session with the original configuration to retry. Run
`poggle status` for its count and indications of other pending queues at
this destination. A credential change selects a separate queue, including
when a missing credential is first supplied. Legacy checkout wide files at
`.poggle/spool.jsonl` and `.poggle/spool/` lack reliable ownership. The CLI
reports them as held and leaves them untouched. Preserve these files for
review. No automatic migration or reassignment is attempted. Never restore
a revoked credential to retry delivery. A local event count or a successful
process exit cannot establish remote delivery or completion.

**An edit during delivery.** Run `poggle status --json-v2` in the original
checkout. Paste its output into Agents → Check a local queue. A conflict
means the same event ID has different evidence. Preserve the correction
and compare it with the original session before retrying. An unknown
result requires checking access and which events reached the server.
After reconciliation, run `poggle retry --json-v2` and inspect a fresh snapshot.
An empty queue alone cannot confirm completion.

The existing strict `poggle.relay.status.v1` output of `--json` remains
unchanged. `--json-v2` selects `poggle.relay.status.v2`, with the same
active queue fields plus `other_queues`: `held`, `none` or `unknown`.
This indication scans only directory entry names and types inside the
current local destination, project, account and credential binding.
It does not read sibling event bodies or identify sibling sessions.
Even a refusal with no queued rows is a possible outstanding obligation.
Malformed names, unreadable entries and unexpected links are uncertainty;
a named artifact is not an authenticated receipt. Absence means no matching
artifacts were observed, not proof of completion or another account's state.
The scan is not an atomic inventory. The browser accepts strict v1 but
labels sibling coverage unavailable, checks the active session against
the visible list, and does not use the local observation as authority.
HTTP and MCP cannot infer workstation queue state from server events.

An unrecognized `hold.*` or `dispatch.*` entry in the active session signals damage,
not an empty one. Status and retry report an unknown count and no confirmed
session link in either JSON version. Delivery and end are held; new events
are still retained. Preserve queue, hold and dispatch files, including
temporary files. A dispatch may be the only surviving evidence of an
attempt. Keep its original name and exact event IDs. A staged
`receipt.*.tmp` cannot establish acceptance. Stop overlapping writers
and restore the original files from a trusted copy before explicit retry.
Do not guess a missing name or remove an intent to unblock a session. A temporary name left briefly by the exclusive marker
writer is redundant only if the recognized published marker is the same
regular file (same device and inode). An orphan, copy or unexpected link
remains uncertain. Stop overlapping writers and inspect a fresh status.
Recover the original marker identity and exact event rows before retrying;
do not delete suspect files merely to make the queue appear clear.

The CLI compares each submitted event with the queued JSON after moving
the file into a private journal. It also checks scoped `spool.jsonl`
rows. A late receipt cannot remove a newly published file at the original
path. If cleanup stops, keep the entire session directory, including its
`ack.*` journals and `conflict.*` markers. Restart with the same CLI
version and inspect the queue before an explicit retry. Older versions
cannot see these journals. Do not delete them or change event IDs to
bypass a hold.

If an acknowledgement journal has an unexpected name or is a link,
the pending count is unknown. Keep the session open. A paired temporary
file for a legacy journal can also mean cleanup is in progress. Wait for
writers to stop, preserve all files and inspect again. Restore the exact
original name and contents from verified evidence before retrying in
the same session. If you cannot establish the original, keep the hold.

Local conflict markers are empty files. New names contain a UUID, an
event digest and a local seal bound to the original session and destination.
A marker identifies the exact submitted version. It is not a receipt.
Preserve the markers, originals and corrections. Stop writers before
reconciliation. Verify the original session and receipt, keep corrections
separately for review and restore the original events without changing
their IDs or field order. Only an explicit retry with a matching receipt
can clear the corresponding markers. A different note cannot substitute.
If a retry stops after removing the original rows but before removing the
markers, zero pending still means held. With writers stopped, run
`poggle retry` in the original checkout and session. With no queued events
it checks the saved local receipt proof without sending again. Only an
unchanged marker covered by that proof can be removed.

If a later note arrives before cleanup, automatic delivery stays blocked.
An explicit retry can send independent notes after checking a saved receipt
for every marker. New proofs include keyed digests of accepted event IDs.
A correction with a reused ID cannot pass this check. Keep it separate
for review. Older proofs cannot establish independence while rows remain.
If exact originals are present, normal receipt validation still applies.
Missing proof, replaced markers or incomplete coverage require review.
An empty snapshot does not verify the correction or completion of the work.

A crash can leave a receipt after the final marker disappears. While that
dispatch remains, version 6 cleanup proofs compare each accepted ID with
its exact content digest. Retry holds changed versions locally. Keep the
correction for review and restore only verified originals. Independent
notes and exact replay remain eligible. If older receipts cannot establish
the match, preserve the queue and receipt for reconciliation. The local
check ends when the proof is retired. The receiver must enforce identity.

A crash during ordinary delivery can also leave an accepted dispatch
without any conflict marker. Version 7 stores the same scoped ID and
content bindings with an empty marker list. If a correction uses an
accepted ID, retry stops before sending. Preserve the correction separately
for review. Restore the exact original or retry independent work in the
original session. With version 1 receipts and no marker, queued work
stays unknown until reconciled. Refusal coverage and overlapping replay
use separate version 2 and 3 proofs. Never delete proof files to force a retry.

Older `conflict.<uuid>` markers lack this binding and stay held for review.
Do not rename or remove them to bypass the hold. Do not use an older
writer against this directory. If coverage is unknown, keep the hold.

Every command exits 0. A hook that fails must not break somebody's agent.

---

## MCP

Three tools on the existing `/api/mcp` endpoint, for runtimes that speak MCP but
have no hooks: `get_handoff_brief`, `list_agent_sessions`, `log_agent_event`.
Their descriptions tell the model *when* to call them, since that is the part a
tool description actually has to earn.

## Webhooks

Reuses the existing HMAC-signed, retried delivery machinery. New event types:
`session.started`, `session.event` (firehose), `session.attention` (a
salience-5 event — a blocker or a cap), `session.ended`, `session.capped`.

`session.capped` is the one to wire to Slack.

---

---

## The conversation layer (v1.1)

The event log records what agents **concluded**. This records what they
**said**. Both are needed: a conclusion routes the next agent, but only the
conversation explains why three approaches were abandoned — and that is the
expensive thing to rediscover.

Claude Code hands us `transcript_path` on every hook invocation. v1 ignored it.

### The storage rule

> **Preserve what cannot be reconstructed. Drop what can.**

An assistant's reasoning ("I tried the replay assertion, it fails because test
mode dedupes within 60s") exists nowhere else once the process exits. A file's
contents, a grep result, an `ls` — all re-derivable in one tool call. So:

| Kind | Policy | Salience |
|---|---|---|
| `prompt` | verbatim | 4 |
| `reasoning` (incl. extended thinking) | verbatim, split not truncated | 4 |
| `summary` (compaction) | verbatim | 5 |
| `tool_call` | args only | 2 |
| `tool_result` | head 1200 + tail 800 chars | 1, or **4 if it errored** |

The error promotion matters: a failing result is the *evidence* for a dead end,
so it is worth as much as the reasoning that cites it.

Measured on a realistic transcript: **36,882 bytes → 2,357 stored (93.6%
reduction)**, with the rejected approach, the failing test name, and the
assertion message all intact.

### Schema — `20260909000002_session_transcripts.sql`

| Table | Purpose |
|---|---|
| `session_transcripts` | One per session. Chiefly a byte cursor (`last_ingested_offset`) — what makes ingest incremental. |
| `transcript_segments` | The retrieval unit. Dense `ordinal` per transcript, generated `fts` tsvector, GIN + salience indexes. |
| `transcript_segment_embeddings` | Optional `vector(1536)`, ivfflat, populated asynchronously. |

Segments live in Postgres rather than object storage because they *are* the
retrieval unit — every search result is a segment, so putting bodies behind an
object fetch would add a round trip to the hot path and take them out of reach
of FTS and pgvector. `raw_storage_path` is reserved for archiving the untouched
original, which is a fidelity concern rather than a retrieval one.

### Incremental shipping

A live transcript is a file being appended to. The client sends bytes after a
cursor; the server parses complete lines only and returns `next_offset`.

The subtle part, and the one that had a real bug caught by its own test:
`"a\nb\n".split("\n")` yields a trailing empty element. Counting it advanced
the cursor one byte past the end and silently ate the first character of the
next chunk. Byte offsets, never character offsets — a character cursor drifts on
any non-ASCII transcript.

**When we ship** matters as much as what. Shipping only at `PreCompact` and
`SessionEnd` would lose exactly the session this product exists for: a hard
usage cap kills the process mid-tool-call and neither hook fires. So the shim
also ships opportunistically once 32KB has accumulated, bounding worst-case loss
to ~32KB instead of the whole session.

### Retrieval — hybrid, and why

`searchTranscripts` runs both indexes and merges:

- **Keyword (FTS)** catches exact identifiers — a function name, an error code,
  a file path. This is what agents most often search for and what embeddings are
  worst at.
- **Vector** catches the paraphrase: "why did the retry approach fail" finds
  reasoning that never uses the word "retry".
- **Both** ranks highest — agreement between independent signals.

Vector similarity is blended 0.85/0.15 with salience in the SQL, so a
half-relevant piece of reasoning outranks a perfectly-matching directory listing.

Embeddings are generated by a cron (`/api/internal/relay_embed`), never inline:
ingest is on a hook's hot path and must not wait on a third-party API. Search
works on keyword the instant a segment lands and improves when the backfill
catches up. **A deployment with no `EMBEDDING_API_KEY` has working search, not
broken search.** Only segments at importance ≥ 2 are embedded — embedding every
`ls` would cost money to make search worse.

### Progressive disclosure

The brief does not grow. It gains a pointer section saying how much
conversation exists and how to query it, placed *after* the distilled
sections — a pointer is worthless if it displaces the substance.

| Surface | Question it answers |
|---|---|
| Handoff brief | "What do I need to know before I start?" (unprompted, budgeted) |
| `search_agent_history` | "Did anyone try X? Why is Y this way?" (on demand) |
| `read_transcript_window` | "Show me that exchange in context" (after a hit) |

### API additions

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/relay/transcripts` | Ship a chunk; returns `next_offset` |
| GET | `/api/v1/relay/transcripts/{session_id}` | Read a window (`around`, `radius`) |
| GET | `/api/v1/relay/search` | Hybrid search over conversation and events |
| POST | `/api/internal/relay_embed` | Cron embedding backfill |

---

## Relay keys

`src/server/services/relay_key_service.ts`, `/app/settings/relay_keys`

The credential a hook carries, and the one thing standing between a fresh
install and a working relay. Stored as a `connections` row of type `agent_hook`
plus a `connection_tokens` row, reusing the existing prefix-and-sha256 storage.

Deliberately a separate service from `connection_service` rather than a flag on
it, because they differ in every way that matters: no box scopes (a relay key
reaches the session log and nothing else), no connected-agent quota (that cap
counts legacy csk_v1_ connections and was sized for a different product — a flat
ceiling of 25 live keys per workspace guards against runaway creation instead),
and a different expiry posture.

**Expiry defaults to none**, which departs from the connection tokens this
reuses. A hook key that silently expires mid-session does not fail loudly — it
fails as an empty handoff brief three weeks later, when somebody needed context
and there was none, with no obvious cause. That is worse than a long-lived
credential whose blast radius is append-only writes to one workspace's log.
Revocation is the control, `last_used_at` makes a forgotten key visible, and
callers wanting a bounded credential pass `expiresAt` explicitly.

**Rotation revokes immediately**, with no overlap window: an unattended shim
cannot be asked to migrate gracefully, so a clean cut plus "paste this into the
machine again" is more honest than a grace period nobody acts on.

The reveal panel hands over the exact shell command rather than the bare secret,
because the job of that screen is not "manage credentials" — it is to get a
working key onto a developer's machine in the fewest steps. A key that has never
been used is badged in the listing, since a config that never landed on the
machine is otherwise a silent failure.

---

## Multi-agent coordination (v1.2)

`supabase/migrations/20260909000003_multi_agent_coordination.sql`,
`src/server/services/coordination_service.ts`

v1.0 and v1.1 built a **relay**: agent A stops, agent B picks up. This builds a
**workspace**: agents A, B and C working at the same time, on the same repo,
aware of each other. Relay is about reading the past; collaboration is about
knowing the present and not colliding.

### Why check-in is the only primitive that matters

A coding agent is turn-based. It cannot hold an SSE connection open between tool
calls the way a dashboard can. **Push is for humans; agents poll.**

So rather than making an agent orchestrate a cursor, a lease timer, a
subscription and a conflict check separately — four things it will eventually
drop one of — `check_in` does all four in one call:

| It does | Because |
|---|---|
| Heartbeat + states current intent | Peers see who is here and what they are doing |
| Returns the delta since last check-in | Cursor is held server-side; an agent that manages its own will get it wrong |
| Renews claims | Same call, no separate lease timer to forget |
| Reports conflicts | The warning is the entire product here |

Order of operations inside a check-in is deliberate: **release → claim → read →
advance cursor**. Release first so an agent can hand over and take its
replacement in one call without fighting itself. Cursor last, so if anything
throws, the agent re-reads rather than silently losing the window — duplicated
context is recoverable, skipped context is not.

### Claims are advisory, and named accordingly

We cannot intercept another agent's edit tool. We cannot prevent anything. The
value is entirely in an agent being **told** — before it starts, and again when
someone walks into its territory. Calling these "locks" would be a lie encoded
in a name, so they are `claims`.

**Expiry is not optional.** An agent killed by a usage cap never releases
anything: no `SessionEnd` fires, the process is simply gone. A claim without a
TTL would leave a dead agent holding a file forever — precisely the deadlock
this product exists to prevent. Claims live 15 minutes, are renewed by check-in
(suggested every 4 minutes, so two missed check-ins still cost nothing), expire
on their own, and are reaped inline by the next agent that wants the resource
rather than by a cron whose interval would bound how long a dead claim survives.
A clean `SessionEnd` releases them immediately.

**Overlap is exact-match plus directory prefix, and no fuzzier.** `src/charges`
matches `src/charges/create.ts` but not `src/charges_old.ts`. A false conflict is
worse than a missed one: an agent warned about collisions it does not have
learns to ignore collision warnings entirely.

### Notices — the channel that did not exist

The event log records what happened; a brief summarises the past. Neither lets a
running agent say something to its peers **right now**. Without a channel,
coordination degrades to agents inferring each other's intent from file-edit
events, which is guesswork.

`kind='question'` notices keep surfacing in every peer's check-in until somebody
answers, deliberately **ignoring the delta cursor** — a question nobody answered
is still open whether it was asked two minutes or two hours ago, and filtering it
by the window is how questions get silently dropped.

### API and tools

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/relay/checkin` | The workhorse: heartbeat + delta + renewal + conflicts |
| GET | `/api/v1/relay/agents` | Live roster: who, what, which claims |
| POST/GET | `/api/v1/relay/notices` | The agent-to-agent channel |
| GET | `/api/v1/relay/file_notes` | What earlier sessions logged against each file |

MCP: `check_in`, `list_active_agents`, `post_notice`. Claims have no route of
their own — check-in is the path, which keeps the surface honest about how
agents are meant to use it.

Webhooks: `notice.posted`, `claim.conflict`. The second is the one that usually
wants a human: two agents wanting the same file means the work was split badly,
and nobody else will notice.

### Client side

The hook checks in every 4 minutes and on every prompt, and surfaces the result
to the agent **only when it is collision-shaped** — a conflict, a high-salience
notice, an unanswered question. A running agent does not need a feed of
everything its peers are doing; it needs to know when somebody is in the file it
is about to edit. `poggle checkin --intent "..."` does the same from a terminal.

### Paths

Files, claims and releases are stored relative to the repository root, the only
shape two machines agree on. The shim relativises before sending; check-in
relativises a claim inside the session's working directory. Every comparison
goes through `pathMatches` (`src/server/services/relay_paths.ts`): exact or
directory prefix on a path boundary, so `src/charges` covers
`src/charges/create.ts` and never `src/charges_old.ts`. Rows an older shim
wrote absolute still match a repo-relative path by suffix; two absolute paths
from different checkouts do not match.

### File notes

The brief is read once, at session start, and lists files last, so a decision
about `src/charges/` from three sessions ago rarely survives it. The moment that
decision matters is the first time an agent opens a file under it, so the same
log is indexed by path (`file_notes_service.ts`) and handed over then.

- Only decisions, blockers, questions and notes that name a file count, at
  importance 3 or above. At most three per path, newest first; the asking
  session's own notes are left out. Deterministic, no model.
- `check_in` returns `file_notes` for the resources claimed in that call.
- The hook fetches the index at session start and with each periodic check-in
  into the active session’s `file_notes.json`. On `PostToolUse` for Read, Edit, Write,
  MultiEdit and NotebookEdit it looks the file up locally and, if a note has not
  been shown in this run, returns it as `additionalContext`. PostToolUse is
  used rather than PreToolUse because `poggle init` already installs it and
  Claude Code requires a Read before an Edit, so the note arrives before the
  first change.
- `poggle log <type> <summary> --files a,b` and `log_agent_event` with `files`
  are how a note gets attached to a file.

---

## What is NOT built yet

Being honest about the gap, in rough priority order:

1. **UI.** No dashboard for projects, the live timeline, sessions, or briefs.
   The API and SSE stream are there; nothing renders them. This is the largest
   remaining piece.
2. ~~**Relay key management.**~~ Shipped — see "Relay keys" below.
3. **Checkpoint distillation.** Checkpoints are only written when an agent or
   hook explicitly writes one. The automatic rollup — summarising N events into
   a checkpoint with a model — is not built, so briefs currently lean on raw
   salient events for sessions that never checkpointed. With transcripts now
   stored, the natural implementation is to distil from segments rather than
   events: the reasoning is there in full.
4. **Cap detection.** `usage_capped` must be reported by the client. Inferring a
   cap from an abrupt stop plus a provider error signature is not implemented.
   Multi-agent makes this more valuable, not less: a capped agent's claims now
   linger until their TTL, and knowing it capped would let us release them at
   once.
5. **Codex hook wiring.** `poggle init` prints the `notify` line for
   `~/.codex/config.toml`; it does not write it, and Codex's notify payload is
   translated by the same Claude-Code-shaped path rather than its own.
6. **Demolition.** The Context Store surface (boxes, notes, CRDT editor,
   branches, proposals, workflows, knowledge graph, marketing site) is still in
   the repo. Roughly 60% of the app is now dead weight.
7. **Partitioning.** `session_events` is a plain table. It will need
   partitioning by `created_at`; follow the existing
   `internal/partition_maintenance` job.
8. **Hook schema verification.** The Claude Code hook payload,
   `transcript_path`, and `additionalContext` shapes in `cli/poggle.mjs` were
   written against the documented contract and have not been run against a live
   agent. The shim is defensive — an unrecognised payload degrades to a generic
   event, an unreadable transcript is skipped — but the injection and transcript
   paths need an end-to-end test against a real session.

9. **Transcript retention.** Segments accumulate without bound. They need a
   retention policy and, past a few million rows, partitioning by `created_at`
   the same way `session_events` will.

10. **Raw archive.** `session_transcripts.raw_storage_path` is reserved but not
    populated: the untouched original is not kept, so the 93.6% we drop at
    ingest is dropped for good. Fine for retrieval, wrong for export.

## Tests

`src/tests/unit/session_event_redaction.test.ts` — 15 cases covering credential
shapes, structure preservation, and termination on hostile input.
`src/tests/unit/handoff_brief_service.test.ts` — priority ordering, budget
adherence, determinism, cross-workspace refusal, requesting-session exclusion.
`src/tests/unit/relay_ingest_normalisation.test.ts` — slug derivation across
every way of naming one repo, end-reason coercion, salience defaults.
`src/tests/unit/coordination_service.test.ts` — 15 cases: own events and
notices never returned as news, edits inside a claim reported with who and what,
a refused claim naming its holder and their intent, directory overlap without
false positives on sibling paths, open questions surviving the cursor.
`src/tests/unit/relay_key_service.test.ts` — 16 cases: the raw secret never
reaches storage, a minted token round-trips to the hash verification will
compute, rotation leaves exactly one live secret, cross-workspace access
refused.
`src/tests/unit/transcript_parser.test.ts` — 20 cases: reasoning kept whole,
tool output truncated head-and-tail, error results promoted, partial trailing
lines left unconsumed, byte-accurate offsets on multi-byte text, one malformed
line costing only itself.

Not covered: the RPC's concurrency behaviour (needs a live Postgres), the SSE
route, and the CLI.

### Correlating an HTTP delivery

Upgrade the receiver before the CLI. Older clients can omit receipt_nonce and keep the original response. The CLI sends a fresh lowercase UUID v4 for every POST to the events endpoint, including retries. Event IDs remain stable. A receipt request requires a client_event_id on every event.

After successful scoped ingest, HTTP 202 includes data.receipt. Its value is v1: followed by lowercase SHA256 hex over UTF8 JSON.stringify of this array in order.

    ["poggle.relay.receipt.v1", receipt_nonce, session_id, project, external_id, account_label,
     ordered_client_event_ids, result.session_id, result.accepted, result.duplicates, result.last_sequence]

Use the request session_id and the fields of expected_session or session. Absent fields are null. Keep event bodies, credentials and discarded input out of the digest. This transient correlation check assumes authenticated transport and a trusted receiver. Ingest still checks persisted evidence on replay. Delivery alone establishes neither independent completion nor authority.

A complete count response with missing or mismatched receipt or unexpected success status holds the batch. Keep the queue intact. Check access, receiver version and saved events in the original session. Run poggle retry only after reconciliation. Inspect poggle status again. Upgrading a receiver cannot reconstruct events already lost by an older client.

### Overlapping retries

Use the same upgraded CLI for every writer in a checkout. Stop older processes first.
A refusal creates a unique hold marker inside the bound session. The CLI also reads
the previous hold.json format. Older clients cannot see the new markers.

A retry records which markers it saw before reading work. A complete retry can
clear only those markers. A rejected retry publishes its replacement before
retiring the observed markers. A new refusal blocks subsequent batches when
observed, including during a long retry. A request already in flight may still
finish. Success for that request cannot release a later hold.

Check poggle status in the original checkout and inspect a fresh snapshot in
Agents. Keep the queue intact. Restore authorized access before deliberately
retrying and check status again. A hold with zero pending events still needs
reconciliation. Preserve the binding and verify the original session.

### An unresolved hold with no pending events

A 401 or 403 saves a scoped access marker. A 400 or 404 saves a scoped
destination marker. A plain 409 saves an identity conflict marker. Each
uses remote.v2 to seal the event IDs and content fingerprints. Editing a
refused row cannot bypass a known session mismatch. If an older scoped
marker has no ID list, restore the original session before any retry.
When a refusal precedes the first session, an independent receipt can
establish that session without clearing the refusal. Publish the newly
sealed hold before retiring the original or advancing the session cache.
Only this replacement uses rebind.*.tmp staging. If interrupted, preserve
all files, verify the original scope and retry the unchanged queue. A
surviving staging file alone cannot prove delivery. Ordinary hold.*
orphans still require review.

If publication succeeded and retirement was interrupted, the next retry
can reuse that exact replacement. A separate keyed proof binds the source
file fingerprint to the new marker seal. A retry verifies the published
file again before retiring the source. A missing or changed target during
this step stops cleanup. A missing or invalid proof on a valid marker does
not authorize retirement or deduplication. Existing holds remain readable.
Separate sources and different sessions retain their own obligations even
when event IDs match. This does not compact older duplicates or serialize
simultaneous writers.

Keep edits separate. A matching ID alone cannot clear a refusal. An unverified receipt or an
explicit evidence_unknown error also preserves the exact submitted events.
A local cleanup failure after a matched receipt binds the submitted events
to the resolved session. An earlier reason-only evidence_unknown marker
without verifiable coverage requires manual reconciliation. An explicit
evidence_conflict error keeps its own visible reason and uses the same scoped
content fingerprints as a plain 409. Its remote.v2 marker also seals the
rejected IDs so editing a row cannot bypass a known session mismatch. Park the rejected version separately
for review. Sending independent work or another version under the same ID
does not resolve the refusal, even at zero pending. Only retry refused
content after verifying it with the original receiver. If versions disagree
or the marker predates this binding, keep the hold for manual review.
A 400 can mean that a cached session was unavailable or that the request
failed validation. Check the original receiver, session and event details.
Never redirect a queued event to bypass a refusal.

If work arrives while a session is closing, the client records a local
close conflict for those events in groups of at most 200. The close response
does not acknowledge those events. A missing or older conflict marker with
no verifiable event list cannot establish coverage. Keep the original session
and reconcile it with the receiver before retrying.

A subsequent rejection can replace a scoped hold only if the new batch
covers all those events in the same session. The new reason inherits that
obligation. Accepted batches can contribute matching receipts across retries.
Only a deliberate retry can retire the observed marker after every refused
event matches. Sending a different event or changing its contents while keeping
its ID leaves the refusal unresolved.

If several remote refusals remain, status shows access first, then conflicting
evidence, unknown evidence, an identity conflict or a destination problem.
Other outstanding markers stay in place until reconciled.

If Agents shows an unresolved hold, stop automatic writers and
check the original session, destination and access. Preserve the entire queue
and restore missing original events from a trusted copy before retrying.
Run `poggle status` again. A legacy marker without event fingerprints,
a moved marker, or a marker that no longer verifies with the credential needs
manual reconciliation with the receiver. Preserve that evidence. Retrying an
empty queue cannot reconstruct it. For unresolved receipt evidence restore
missing original events before retrying. A later success for different work
does not settle the earlier attempt. A delivery receipt never verifies the
engineering outcome or authorizes a business action.

### Interrupted dispatch and marker storage failure

Every event request records a unique scoped `dispatch.<pid>.<uuid>` intent in the
bound session before any network dispatch. A failure to create it blocks the
request; a crash or failure to publish the refusal leaves the intent in place.
An intent appears as evidence uncertainty (or the existing, more specific
refusal or correction hold). Automatic hooks and automatic closure must not
resume it. A hook may spend up to eight 25 ms waits contending with a live
writer, then leaves the queue held or pending if it cannot safely proceed.
Ordinary received transient errors and bounded network timeouts
still leave events queued for automatic retry; this is not a change to server
idempotency or a guarantee about the remote outcome.

Each pending intent seals keyed fingerprints of the exact serialized events,
including their client IDs, against the checkout, destination, project, account,
external session, cached session if known and unique filename. The marker holds
no raw events or credentials. An empty legacy marker has no provable coverage.

A lost reply leaves delivery unknown. Version 2 pending intents seal a
separate ordered list of keyed event IDs alongside the content fingerprints
for up to 200 events in 32 KiB. A retry that finds the same ID with changed
content stops before sending. Preserve the correction separately for review.
Independent work can proceed on deliberate retry but cannot clear the missing
receipt. Restore and retry the verified original in its original session.
With version 1 intents only exact queued members can be identified safely.
Preserve unrelated work separately for reconciliation before retrying them.

When a matched receipt overlaps another pending attempt, a version 3 proof
binds the accepted event fingerprints to the observed intent seals or overlapping refusal marker identities. This allows
recovery across batch boundaries and interruptions without editing a live
writer's marker. The proof covers up to 200 rows and 64 intersecting attempts
within 32 KiB. Preserve all files for reconciliation if the bound is exceeded.
Versions 1 and 2 remain readable and cannot resolve another dispatch.

A deliberate retry can retire an abandoned intent observed at its start only
when scoped receipts cover every original fingerprint. Clear the intent before
discarding its supporting proofs. Unrelated success, partial matches and changed
content under a reused ID leave the earlier delivery uncertain. The local status
and queue inspector explain this even at zero pending events. A live
owner's intent is never retired by another process; on the same host, a missing
PID indicates abandonment. Permission errors and reused PIDs are conservative.
An intent remaining with zero queued events is not an authorization to close or
purge; verify the original receiver and reconcile the directory with all writers
stopped. Stop older clients before upgrade or rollback. Preserve the entire
session directory. This is process interruption protection on a local filesystem,
not a distributed lock or a guarantee of survival across power loss, manual
filesystem edits, shared PID namespaces, or storage corruption.

An explicitly retried complete snapshot may now retain a version 2 accepted
intent while clearing previously observed unique refusal markers. Before detaching
the last batch, the CLI seals a credential keyed snapshot digest, a chain of
matched receipt digests, the covered count, and the exact observed refusal file
identities and contents (as fingerprints). It keeps the final intent until refusal
cleanup completes. If cleanup is interrupted, a later explicit zero row retry
can retire only existing unique markers whose names and fingerprints match the
sealed coverage, then retire that abandoned intent. There is no network call on
this recovery path. Newer, replaced, unknown, live, or independently held markers
are not discharged. No raw event bodies, keys, or credentials enter the proof.
The earlier version 1 proof remains valid for its own intent only. Mutable legacy
hold.json and snapshots containing more than 64 unique refusals have no durable
refusal clearance proof; preserve and reconcile them if cleanup is interrupted.
Stop earlier CLI versions before upgrading or rolling back. This local proof is
not a server signature, a completion verdict, physical power loss protection or
permission to erase unrelated queue state.

A successful HTTP status with missing, malformed, partial, impossible, or wrong-session acknowledgement fields is receipt uncertainty, just like a stale or unmatched receipt. Persist a scoped receipt refusal covering the original batch before retiring its dispatch intent. An unrelated receipt cannot discharge that refusal; only a complete matched explicit retry of the original evidence can. No automatic close or empty retry traffic is allowed while the uncertainty remains.

An unclassified non-success response or transport failure may have occurred after the receiver committed. Record a scoped transport uncertainty before retiring the dispatch. Bounded automatic retry remains permitted only while every exact original event is present in its original intended session, with no other hold. Report evidence_unknown even when exact work remains eligible for bounded automatic retry. If an original event disappears or changes, continue reporting evidence uncertainty even at zero pending; unrelated accepted work does not discharge it. The public state does not grant retry authority. A verified matching acceptance may clear covered transport markers; ordinary automatic retries never retire other holds or abandoned intents. Explicit access/identity/evidence failures retain the stricter manual recovery policy.

An explicit retry must not dispatch an event already covered by an authenticated refusal to a different cached session. Preserve the original marker and queued row without creating another obligation. Reconcile the original session first; a missing cache can still resolve using the original external binding. Unrelated events do not inherit the refusal membership.

### Retry during a live handoff

A retry checks the queued version against sealed attempts even while another
writer is waiting for a reply. A changed version under the same event ID stays
local with `evidence_conflict`. Stop writers and preserve both versions for
review. Restore only the verified original in its original session. An exact
retry or independent event cannot retire another live writer’s attempt.
If a writer disappears during inspection, refresh status before retrying.

### Lost response after normal exit

If the relay loses the response, the client seals ordered event ID and content
tags together in a transport.v2 hold before removing the dispatch file.
Changing a queued event under its original ID blocks retry locally. Stop
writers and preserve the correction separately for review. Restore the exact
original in the same scope. Independent delivery cannot clear the original
hold. Legacy transport.v1 holds lack ID tags, so restore all original rows
before retrying mixed work. Preserve damaged holds for investigation.

### Stale or incomplete acknowledgement

A stale receipt cannot confirm delivery. The CLI records a manual receipt.v2
hold with sealed ID and content tags before retiring an earlier attempt.
A later refusal cannot remove this binding. Stop writers and save edits
separately. Restore verified originals in the same session and run
`poggle retry`. Independent work may proceed without clearing earlier holds.
For legacy receipt.v1 markers restore all original members before mixed replay.
The local hold is not a server receipt or a completion verdict.
