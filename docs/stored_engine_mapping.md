# Poggle on Stored's engine: how the records map

Status: design note, not built. ADR 0016 (Admetos product map, decision 7)
makes Poggle the memory coding agents share and runs it on Stored's engine, so
what coding agents learn is the workspace's memory too. This note says how
Poggle's records map onto that engine, so the later unit that moves storage has
a plan to argue with. Nothing here changes Poggle today; its tables stay the
source of truth until that unit ships.

## The two models side by side

Poggle (this repo, Postgres via Supabase):

- `projects`: one per repository a workspace's agents work in.
- `agent_sessions`: one agent's working session in a project (tool, model,
  branch, goal, status, end reason, `resumed_from_session_id`).
- `session_events`: the append-only log of a session, sequenced, with an
  `event_type` (prompt, tool call, file edit, command, decision, blocker,
  checkpoint and the rest), a one-line `summary`, `files`, `importance` 1 to 5.
- `session_transcripts`: full transcripts, windowed and searchable.
- `notes` in `boxes` and `folders`: markdown documents people and agents share.
- Handoff briefs: computed from sessions and events, not stored.

Stored (agentwiki, `src/db/migrations/pg/001_init.sql`):

- `memories`: a fact an agent or person saved (`content`, `kind`, `agent_id`,
  `session_id`, `source`, `source_ref`, `confidence`, validity window,
  `supersedes_id`, consolidation and triage fields, `scope` and `team_id`).
- `entities`: a wiki page about a thing (`type`, `name`, `canonical_name`,
  `aliases`, `wiki_md`), unique by (type, canonical name).
- `relations`: typed, time-valid edges between memories and entities
  (`predicate`, `weight`, `evidence`), plus `backlinks` from wikilinks.
- Admetos records arrive as a memory plus a page keyed by URN, joined by
  `same_as`, with each card link becoming an edge named by its `rel`
  (`web/docs/admetos.md`, "What is remembered").

## The mapping

| Poggle | Stored | Notes |
|---|---|---|
| project | entity, type `project`, page named after the repo | `same_as` the project's URN once projects become a declared noun; aliases carry the repo URL and slug. |
| session | entity, type `agent_session` | The page is the session's living summary (goal, branch, status, end reason). `same_as` `urn:admetos:poggle:session:<id>`, the URN Poggle already publishes. Edge `part_of` the project page; `from` the session it resumed. |
| log entry of importance 5 (decision, blocker, checkpoint, limit) | memory, kind by type (`decision`, `blocker`, `checkpoint`, `limit`) | `agent_id` the agent's principal, `session_id` the session id, `source` `poggle`, `source_ref` the log entry URN. Edge `part_of` the session page, `about` each file or entity it names. These are what the next agent must not relearn. |
| other log entries (tool calls, reads, edits, commands, prompts) | not memories | They stay an ordered log. Stored is not a log store; putting every tool call in it would drown recall. Kept in Poggle's own table (or a Stored side table, see below) and summarised into the session page. |
| transcript | not memories | Stays a windowed, searchable artifact referenced from the session page by `source_ref`. |
| note | entity, type `note`, `wiki_md` the note's markdown | Wikilinks become `backlinks` for free. `same_as` `urn:admetos:poggle:note:<id>`. Notes that are decisions a company reviewed belong in Company OS (ADR 0016 decision 6); Poggle notes are what agents and developers learned. |
| handoff brief | a query, not a record | Recall over the project's session pages and decision memories, newest first, plus open blockers. Symbolic's Handoff reads the same recall. |
| file path in `files` | entity, type `file`, canonical name the repo-relative path | Lets "what do we know about `src/lib/auth.ts`" answer across sessions and vendors. Edge `touched` from the log entry memory. |

### same_as, and why it matters

Every page Poggle writes gets a `same_as` edge to the Admetos URN of the record
it stands for, exactly as Stored already does for records arriving from the
bus. Two consequences:

- When Operate or Podium link to a Poggle session (`from`, `part_of`), Stored
  joins those links to the same page instead of making a stub.
- When the storage moves, Poggle's published URNs do not change, so links
  other products hold keep resolving.

## Scope and tenancy

- One Poggle workspace maps to one Stored organization: the org the workspace
  owner signed in with (`admetos_identities.org_id`), the same rule Poggle's
  bus publishing and agent tokens already use. A workspace whose owner never
  signed in with Admetos stays outside, as it does for events today.
- Stored's `scope` is `team` for everything Poggle writes, except sessions a
  person marks private, which map to Stored's private scope and are never
  published.
- Box-scoped OAuth grants (`context:box:<uuid>`) have no Stored equivalent.
  They must keep working, so either boxes become Stored teams or Poggle keeps
  filtering by box on read. To be decided in the migration unit.

## What the migration unit has to decide

1. Write path: Poggle writes to Stored through Stored's API and MCP (`memory.save`
   with `about`), or Stored's engine is embedded. ADR 0016 says "by port and
   link", which argues for the API.
2. Where the ordered log lives: Poggle's `session_events` stays, or Stored gains
   an append-only side table keyed by session entity. Recall must not page
   through tool calls either way.
3. Dedupe key for decision memories: the log entry URN in `source_ref`, so a
   replayed ingest is the same memory.
4. Supersession: a later decision that reverses an earlier one sets
   `supersedes_id`, which needs Poggle's agents to say which decision they
   reverse (a new optional field on `log_agent_event`).
5. Backfill order: projects, then sessions, then importance-5 entries, then
   notes, each idempotent on URN.

Until then nothing moves: Poggle keeps its tables and keeps publishing its four
events. Stored already remembers Poggle's notes from the bus (they are
`document` cards); session and log entry cards (`thread`, `message`) it ignores
today, which is the gap this mapping closes.
