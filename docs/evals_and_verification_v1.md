# Eval suites and the verification gate (v1)

Poggle checks work before it moves on. A product or an agent hands Poggle a
subject (any Admetos object URN) and the output it produced; Poggle grades it
against an eval suite and answers pass, hold or fail, with evidence per case.

## Objects

| Table | What it holds |
|---|---|
| `eval_suites` | A named suite in a workspace: slug, pass threshold (0 to 1), optional baseline run. |
| `eval_cases` | One case: key, input, `expected` and/or a grader, and `must` (a failure fails the gate). |
| `eval_runs` | One verification: subject URN, verdict, counts, pass rate, baseline pass rate, reasons. |
| `eval_results` | One case's result in a run: pass, fail or neutral, a detail sentence, a bounded copy of the output. |

Migration: `supabase/migrations/20261214000001_eval_suites.sql`. Reads go
through RLS (`owns_workspace`); writes go through the service role only, and a
run with its results is one call (`record_eval_run`).

## Graders

Deterministic first (`src/lib/evals/graders.ts`): `equals` (text trimmed, or
values compared structurally), `contains`, `regex` (flags `imsu`), `json_schema`
and `numeric` (absolute or relative tolerance). A case that gives only
`expected` is `equals`. A grader that cannot run is refused when the case is
written.

`model` grades against a rubric through the `ModelGrader` port
(`src/lib/evals/model_grader.ts`). No provider ships: without an adapter a
model case is neutral, which holds the gate. `fakeModelGrader` is the
deterministic stand-in for tests.

## The verdict

`decideVerdict` (`src/lib/evals/verdict.ts`), in order: no cases holds; a
failed `must` case fails; a threshold out of reach fails; any unchecked case
holds; below the threshold fails; below the baseline holds as a regression;
otherwise pass. The answer is also given in Operate's gate vocabulary
(`gate_verdict`: go, hold, stop).

## Surfaces

- MCP (`/api/mcp`, scopes `evals:read` and `evals:write`): `list_eval_suites`,
  `get_eval_suite`, `get_verification`, `create_eval_suite`, `add_eval_cases`,
  `verify`, `set_eval_baseline`. Every tool is declared in the Admetos manifest
  with its effect; `src/lib/admetos/tool_policy.ts` derives the annotations, and
  `src/tests/unit/admetos_tool_policy.test.ts` runs the vendored conformance kit
  over the manifest and the live tool list.
- HTTP: `POST /api/v1/verify`, `GET|POST /api/v1/eval_suites`,
  `GET /api/v1/verifications/:run_id` (OAuth tokens with the same scopes).
- App: `/app/evals` (suites), `/app/evals/:slug` (cases and runs),
  `/app/evals/runs/:id` (one run's evidence).

## Admetos

A pass or a fail queues `verification.passed` or `verification.failed` in the
Admetos outbox in the same transaction as the run (published as
`com.admetos.poggle.verification.*`, subject
`urn:admetos:poggle:verification:<run id>`, linked `about` the subject). A hold
publishes nothing: nobody has decided yet. The event carries ids, the suite
slug, the verdict and the counts; never case inputs or outputs.

## Not in v1

Poggle does not run the work being checked: the caller supplies the outputs.
No model grader adapter ships.
