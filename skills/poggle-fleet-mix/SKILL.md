---
name: poggle-fleet-mix
description: Check capacity by skill across a Poggle fleet, verify a reviewed host profile and preview the first batch without reserving work. Use before distributing a project between specialists.
---

# Review a fleet before dispatch

Use the downloaded kit on the supervisor’s approved Node 24+ host. Keep task instructions, credentials and executors separate. For a new connection read poggle-gateway and poggle-connection first.

1. In Settings → Agent setup → Fleet, choose the project, route, executor profile and standard. Under Mixed skills enter one group for each distinct skill set. Each slot can perform any one of the group’s skills. Review slot totals, job and time limits, team, project, suite digest and executor version. For project API runners also check the signed evidence choice with poggle-submissions. Check the operator’s fingerprint under Verify on the runner. Store that value independently as `POGGLE_FLEET_PIN`.
2. Download the JSON profile into a private directory. Use this offline check before asking the project for work. Run commands from the unpacked kit directory.

~~~sh
node poggle/scripts/poggle.mjs fleet-coverage --summary < reviewed-fleet.json
~~~

`slots` counts the first 16 at most. Each group contributes one slot per round until exhausted. `skills` counts distinct names. `full`, `oneSlot` and `oneGroup` give the largest number of **different** skills for which every combination can run simultaneously, one job per skill, normally or after losing any one slot or group. There is no replacement during the check. A zero means at least one combination can fail with a single job. Inspect Skill coverage for an example. These counts ignore work already in flight, approvals, budgets, locks and priorities. Omit `--summary` to see the local digest, configured slots and number of groups. A locally calculated digest alone cannot authorize a run.

3. Use the reviewed route and grant. Set the separately approved workspace signing fingerprint in `POGGLE_KEY_PIN`. Keep the profile fingerprint in `POGGLE_FLEET_PIN`. Require the correct workspace, project, team, actor and `read` and `work` permissions. Check once.

~~~sh
node poggle/scripts/poggle.mjs check-fleet --summary < reviewed-fleet.json
~~~

Exit 0 with `ready` means some work matched. Compare `matched` with `requested` and inspect the upper reservation in tokens and US cents. Omit `--summary` for counts per group. Exit 2 holds on `paused`, `capacity`, `no_match`, `suite_changed` or `budget`. Exit 1 requires investigation. A check never reserves work. Wait for changed conditions. Never bypass a hold by changing transport.

4. For authorized dispatch read poggle-fleet. In trusted host code pass the original reviewed object and external fingerprint to `await approvedFleetOptions(client, profile, {profilePin})`. Supply the approved `perform` callback and a separate durable private SQLite `path`. Require fresh review for any edit, including order. Preserve prior journals until all pending sessions are reconciled. Count only current accepted results with checked signatures.

Both the original single-skill profile and `poggle.fleet.v2` use one standard. Version two replaces `skill` and `slots` with `groups`, up to 16 distinct lists of 1–32 lowercase skill identifiers and at most 128 slots in total. Separate hosts need individual capacity checks. Never infer independence between slots on the same host.
