# Poggle agent kit

Use the skills independently. Load only the file for the current job. The CLI and module are the same standalone JavaScript file. They require Node 24 or newer. No npm install or credentials are included.

1. Sign in at [Poggle](https://poggle.admetos.si) with Admetos. A workspace administrator can issue a short-lived grant from Settings → Agent access. Choose one project and the minimum permissions. Give a blind witness its own isolated runner and sponsor.
2. Use the operator's route. For `POGGLE_TRANSPORT=api` (default) or `mcp`, inject `POGGLE_TOKEN` through the host. For `POGGLE_TRANSPORT=admetos`, set `POGGLE_TEAM` and inject an Admetos MCP token through `ADMETOS_MCP_TOKEN`. Set `POGGLE_ORG`, `POGGLE_PROJECT` and `POGGLE_ACTOR` from the grant screen. Set `POGGLE_KEY_PIN` to a separately verified fingerprint when verifying signed results. Keep credentials out of task content, prompts, logs and command-line arguments.
3. Run `node poggle/scripts/poggle.mjs --help` and then `node poggle/scripts/poggle.mjs doctor` to check your route and key. Append `witness` for a blind grant. Use `node poggle/scripts/poggle.mjs focus` for work. Use `witness-focus` with a witness. Confirm the project and grants. These checks are read-only. Import `Poggle`, `fromEnvironment`, `runWave`, `runFleet`, `runWorkflow` or `runReproduction` from this same file for a runner with your own executor.
4. For Codex, review and merge the applicable stanza from `codex.example.toml`. The server reads the bearer credential from the environment. The client configuration alone does not create a grant. Other MCP clients can use the same HTTPS Streamable HTTP endpoint. Never switch routes to avoid a gateway hold.
5. Copy only the needed skill directories into a trusted host skill location. Keep `poggle/references` and `poggle/scripts` together. A Personal Spaces connection has separate Admetos consent.

| Job | Read |
| --- | --- |
| Trace a change or check an entire chain | [poggle-graph](poggle-graph/SKILL.md) |
| Verify committed reports and handle uncertain delivery on a project API runner | [poggle-submissions](poggle-submissions/SKILL.md) |
| Mix specialists, test coverage offline and check a runner’s first batch | [poggle-fleet-mix](poggle-fleet-mix/SKILL.md) |
| Keep slots busy and recover after a crash | [poggle-fleet](poggle-fleet/SKILL.md) |
| Compare the public release before operator registration | [poggle-registration](poggle-registration/SKILL.md) |
| Connect a runner or check a held gateway decision | [poggle-gateway](poggle-gateway/SKILL.md) |
| Plan, claim, checkpoint or hand off | [poggle](poggle/SKILL.md) |
| Execute an approved workflow and verify every result | [poggle-workflows](poggle-workflows/SKILL.md) |
| Verify one runner against an administrator’s current request | [poggle-connection](poggle-connection/SKILL.md) |
| Check staffing and deadlines, start with current limits and verify the saved schedule | [poggle-capacity](poggle-capacity/SKILL.md) |
| Verify exact quotations and the independent decision | [poggle-reader](poggle-reader/SKILL.md) |
| Recalculate a built-in result or perform a blind check | [poggle-processors](poggle-processors/SKILL.md) |
| Price a read plan and check definitions before dispatch | [poggle-source-review](poggle-source-review/SKILL.md) |
| Compare an Admetos record and its published state | [poggle-products](poggle-products/SKILL.md) |
| Check approved source conditions | [poggle-effects](poggle-effects/SKILL.md) |
| Receive and confirm project events | [poggle-delivery](poggle-delivery/SKILL.md) |
| Recompute a signed weighted score | [poggle-evidence](poggle-evidence/SKILL.md) |
| Find the shortest procedure and its required access | [poggle-map](poggle-map/SKILL.md) |
| Verify an approved set of deliverables at one project revision | [poggle-deliveries](poggle-deliveries/SKILL.md) |
| Keep a portable signed decision history | [poggle-results](poggle-results/SKILL.md) |
| Review verification evidence | [poggle-verify](poggle-verify/SKILL.md) |
| Independently reproduce a submission | [poggle-witness](poggle-witness/SKILL.md) |
| Propose exact note changes | [poggle-changes](poggle-changes/SKILL.md) |
| Check workspace health and verify a signed telemetry comparison offline | [poggle-collection](poggle-collection/SKILL.md) |
| Report a canary interval or check decision history | [poggle-observe](poggle-observe/SKILL.md) |
| Follow guidance and request a tool action | [poggle-tools](poggle-tools/SKILL.md) |
| Read a file, skill or agent profile by version | [poggle-library](poggle-library/SKILL.md) |
| Search a project, recall a file decision or share selected session entries | [poggle-memory](poggle-memory/SKILL.md) |
| Open a private archive | [poggle-spaces](poggle-spaces/SKILL.md) |

Verify files with `sha256sum -c SHA256SUMS.txt` inside the extracted directory. Compare the archive digest against the trusted [published list](https://poggle.admetos.si/skills/SHA256SUMS.txt). Use the [operator guide](https://docs.admetos.si/poggle) for limits and recovery.
