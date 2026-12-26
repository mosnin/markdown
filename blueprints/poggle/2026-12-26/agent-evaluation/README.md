# Agent policy exercises

Agent Core Pro at `89032f3b99e2bc22b1795d90995b0d96d647a344` evaluated synthetic controls against the [policy portfolio](workflows.json) for Poggle revision `0e7b104`. The author selected the price assumptions and thresholds for this exercise. They are neither an invoice nor new workspace rules.

The portfolio covers permission to start a run, verification of a reviewed result, one-time dispatch, confirmation by an external owner and retry of a blocked step. Each case uses an isolated world. The engine generates pressure, timing, partial data, duplicate or lost answers and revoked access. Its baseline and candidate are deterministic controls. Simulated reviews are derived from the same policy. Neither production users nor an external agent were measured.

| Scenario | Candidate on held-out cases | Escalations in 186 held-out requests | Estimated cost per successful action or answer | Outcome |
| --- | --- | --- | --- | --- |
| [$2.00 per handoff](high.json) | 62 / 62 | 36 | $2.654 | Above hypothetical $1 limit |
| [$0.50 per handoff](low.json) | 62 / 62 | 36 | $0.854 | Simulation only |

The baseline passed 52 of 62 held-out cases. All five groups improved. The stronger control handled equality boundaries and retries after a lost reply. Of 186 held-out requests, only the 30 successful actions or answers count as resolutions in this cost model. The other correct outcomes include refusing and requesting information. Allowing $1 per resolution leaves $22.38 for 36 handoffs after $7.62 of request and tool charges. The largest handoff price inside this assumption is 621,666 microdollars. A team should measure its own response time, cost and disposition mix before deciding on capacity. A required handoff still stands.

Run with the pinned Agent Core Pro checkout, Python 3.12, Linux process isolation, Bubblewrap, util-linux and OpenSSL. Keep a fresh assessment directory outside the source tree. From the framework checkout set `PG_CASES` to this directory. Use `low-cost.json` for the second scenario. The demo command can exit 1 on a held or synthetic decision. Verify the assessment independently with the audit command.

~~~sh
python3 -IB framework.py "$PG_CASES"
trial=$(mktemp -d)/assessment
python3 -B agent_core.py workflow demo "$trial" --workers 3 --definition "$PG_CASES/workflows.json" || test "$?" -eq 1
python3 -B agent_core.py workflow audit "$trial" --keyring "$trial"
~~~

[Compilation coverage](coverage.json) · [First audit summary](high-audit.json) · [Second audit summary](low-audit.json)

The full disposable trial ledgers and signing material stay outside the repository. Reproduction generates fresh timestamps, seeds, keys and report hashes. The separate [application exercise](../exercises.md) checks the compiled Poggle implementation.
