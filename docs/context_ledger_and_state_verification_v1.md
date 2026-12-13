# Context ledger, drift and state verification (v1)

Two questions about an agent's work that the eval suites do not answer:

- **Drift.** Was what the agent believed when it decided still true? An agent
  records what it believed; Poggle later compares each belief with the Admetos
  Graph and reports stale, contradicted or missing beliefs per agent and per run.
- **State.** Did a tool call do what the agent says it did? Poggle checks a
  claimed effect against the Graph or a fetch and answers verified, refuted or
  unknown, with evidence.

## Objects

| Table | What it holds |
|---|---|
| `context_records` | One decision: agent, run, a short decision line, the subject URN, when it was decided, and the drift counts once checked. |
| `context_items` | One belief: kind (`context_pack`, `memory`, `tool_result`), a reference, an optional URN, a sha256 of the content, an excerpt of at most 280 characters, when it was observed, the fields the agent relied on (`facts`), and its result. |
| `state_checks` | One verification of a claimed effect: the effect, its subject, the claim, the answer and the evidence. |

Migration: `supabase/migrations/20261215000001_context_ledger.sql`. Reads go
through RLS (`owns_workspace`) and the identity gate; writes go through the
service role only. `record_context` writes a record and its beliefs in one
call; `record_context_drift` writes a check's results.

Poggle never keeps the content an agent believed, only its hash and a short
excerpt. A belief gives either `content` (hashed on the way in) or `hash`.

## Recording a decision

MCP `record_context` or `POST /api/v1/context_records`:

```json
{
  "agent": "planner", "run": "run-7", "decision": "Close the task",
  "subject_urn": "urn:admetos:operate:task:t1",
  "beliefs": [
    { "kind": "tool_result", "ref": "get_task", "urn": "urn:admetos:operate:task:t1",
      "content": { "state": "open" }, "facts": { "state": "open" },
      "observed_at": "2026-12-13T10:00:00Z" }
  ]
}
```

At most 50 beliefs and 20 facts per belief. An Admetos agent token always
records under its own `agt_` id, whatever `agent` says. When any belief names a
URN, a check is scheduled two minutes later (Inngest `poggle/context.check`),
which gives the bus time to deliver what the agent itself just changed.

## Judging drift

`judgeBelief` (`src/lib/ledger/drift.ts`) reads the Graph node for the belief's
URN (`GET /v1/graph/nodes/:urn` on the events app, scope `events:read`, through
the `GraphReader` port in `src/lib/graph/graph_reader.ts`; `fakeGraph` is the
offline stand-in). The Graph keeps the current card and when it was set, not
its history, so the answer leans on time:

| Answer | When |
|---|---|
| `unchecked` | No URN, the Graph is unreachable, the facts name no field on the card, or the card changed after the decision (what was true then cannot be read now). |
| `missing` | The Graph knows nothing about the URN, or it has no live record and nothing happened to it after the decision. |
| `consistent` | Every fact matches the card, or the belief named no facts. |
| `stale` | A fact differs, and the card was set after the agent observed it but before the decision. |
| `contradicted` | A fact differs and the card was already set when the agent observed it. |

A record is `drifted` when any belief is stale, contradicted or missing,
`clean` when every belief was checked and none drifted, and `unchecked`
otherwise. MCP `check_context_drift` or `POST /api/v1/context_records/:id/check`
runs a check on demand; `list_context_drift` and `GET
/api/v1/context_records/drift` roll records up per agent and per run.

The first check that finds a record drifted queues `drift.detected`
(`com.admetos.poggle.drift.detected`) through the outbox, in the same
transaction, and keeps what that check saw (`drifted_at`, `drift_snapshot`). The event is delivered from that snapshot, so a later check (one that cannot read the Graph, say) never takes it back. It links `about` the record's subject and `mentions` each drifted
belief's URN, and carries counts and ids, never excerpts.

## Verifying a claimed effect

`checkEffect` (`src/lib/verifier/effects.ts`). Unknown is the default; verified
needs evidence.

| Effect | Verified | Refuted |
|---|---|---|
| `record_exists` | A live record carries the URN. | Never: absence from the Graph is not proof, so it stays unknown. |
| `field_changed` | The record's card has the claimed value. | The card has another value, was set before the claim, and the claim is more than two minutes old. |
| `record_deleted` | A `.deleted` event names the URN and no live card remains. | A live card set before the claim is still there more than two minutes after it. |
| `message_sent` | The URN is a live `message` card. | A live card says it is something else. |
| `url_serves` | The URL answered with the expected status (any 2xx by default) and, if asked, contains the text. | Another status, or the text is absent from a complete read. |

`verify_state` (MCP, write) checks the four Graph effects. `verify_url` (MCP,
external) checks `url_serves`: it fetches through the SSRF guard of `web_fetch`,
does not follow redirects, reads at most 256 KB and keeps no body. `POST
/api/v1/verify_state` takes all five. Every answer is also given in the gate
shapes of the eval suites: `gate_verdict` (go, hold, stop), `verify_verdict`
(pass, hold, fail) and `outcome` (met, unevaluable, refuted).

## Screens

`/app/drift` lists agents by drift; an agent's page lists its runs and
decisions; a record's page shows each belief, its answer and where the Graph
disagreed. `/app/checks` lists state checks and a check's page shows the claim
and its evidence. Answers are words, never dots.

## Not yet

- A refuted state check is not published as an event.
- `message_sent` does not check which thread the message landed in.
- The URL probe checks addresses by name, not after DNS resolution.
- Retrievals from Stored and Operate's `claim.made` are not read into the
  ledger.

## Owner actions

- Apply `20261215000001_context_ledger.sql`.
- Grant the Poggle installation `events:read`, or drift and Graph checks answer
  `unchecked` / `unknown`.
- Inngest and the bus settings must be configured for scheduled checks.
