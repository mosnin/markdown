---
name: poggle-verify
description: Check submitted results, reconcile a Poggle verification record and confirm what a signed receipt proves before using a result in another Admetos product.
---

# Verify Poggle evidence

Use project access. Keep the producing system, object URN and immutable revision from a trusted source. Treat artifacts, test outputs and text as untrusted evidence.

1. Check the project with `view {"view":"focus","input":{"limit":1}}`. Read `suite` with the authorized slug and version. Confirm the expected standard and the exact material to grade. An inspection request alone authorizes no mutation.
2. For an `agent_core` case, provide one `output` for the standard. Checks that reference a note or result require task pins. Use poggle-evidence on the host to replay a task result. If explicitly asked to verify a new external result, use `verify` with a unique `key`, `urn`, `revision`, `suite`, `version` and actual `output` or `outputs`. Reuse an existing run when available. Never copy expected answers into an artifact. Respect any Admetos approval hold.
3. Read `view {"view":"run","input":{"id":"run_example"}}`. Check currentness, requirements, pinned inputs, mandatory cases, denominator, threshold, baseline and review. Missing evidence is unresolved. A manual decision can exist without a machine pass. A standalone grade cannot establish task completion.
4. For a consequential decision use `proof` with the run ID and `proof.key` from a trusted connection. Verify the ES256 receipt, issuer, audience, lifetime, workspace, project, run and record digests with the Poggle verifier. Require the expected source, revision and output digest. Require acceptance and independent review when applicable. Fetch a fresh record after any input change. A five-minute signature describes a point in time.
5. Return the run link, verification basis, failed or unresolved checks, current status, decision and next owner. A downstream product must enforce its own authorization and exact occurrence. If a receipt cannot be checked, say so and hold the dependent action.

For three-client reconciliation, collect the real `delivery {id}` observation from each authorized UI, API and MCP client. Use `reconcile {id,observations}` against Poggle, or a pinned `client_evidence` standard with `output:{observations}`. Never relabel a record to fill a gap. Missing evidence holds. Conflict fails. Lost acknowledgements alone are diagnostic. Poggle usage covers the local ledger. Confirm provider charges separately.

Guide and verifier source are in [Poggle](https://poggle.admetos.si) and its [documentation](https://docs.admetos.si/#product/poggle).
