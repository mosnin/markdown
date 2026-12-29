---
name: poggle-submissions
description: Choose and verify signed evidence for Poggle fleet submissions. Use on an approved project API host to reduce round trips, handle mixed decisions and recover uncertain writes.
---

# Verify each submission

Use the approved Node 24+ host and current agent kit. Keep executors, grants, pins and the journal outside task content. The model needs a task brief and the resulting state. Keep artifacts, signatures and recovery records on the host.

1. Use the approved route. Admetos team and project MCP runners always use a separate evidence read. Keep every MCP decision and scope check. Never switch routes in response to a denial, missing capability or timeout.
2. For an approved direct `read` and `work` grant, choose **Settings → Agent setup → Fleet → Direct → Project API**. Use **Separate read** by default. **With report** sets `observe: "attached"` and verifies a read after commit in the submission response. The host supplies the exact output it sent when checking the complete signed record.
3. Verify the workspace, project, actor, standard, executor, skills, limits, transport and observation mode. Use a fresh protected journal for a changed configuration. Review the profile fingerprint independently. Save the displayed `runner.env`. Set `POGGLE_ACTOR`, `POGGLE_TOKEN`, `POGGLE_KEY_PIN` and `POGGLE_FLEET_PIN` through trusted host configuration.
4. From the unpacked kit directory run the following with the actual approved file.

```sh
node --env-file=runner.env poggle/scripts/poggle.mjs check-fleet --summary < reviewed-fleet.json
```

For attached verification require `ready` and `observe` equal to `attached`. Stop on `reports_unavailable` or a changed fingerprint. Use `approvedFleetOptions` and `runFleet` as in poggle-fleet. The runner checks support again before taking work. Do not start jobs from a preview alone.

- Each report has its own key, assignment, receipt and decision. The host groups at most 16 ready reports. A block or handoff returns no signed run. A verified submission can be blocked or awaiting review. Count only a checked, current acceptance. Recheck before a dependent release.
- On a missing response, bad proof or mismatch, keep the journal. Use `reconcileFleet` with the original grant, configuration, pins and path. It reads the original receipt and requests fresh evidence even after a server rollback. Never re-execute for a lost reply. Escalate unresolved sessions using poggle-fleet.
- For a custom host, `client.reportMany(reports, { observe: 'attached' })` returns settled entries in order. Pass a distinct `{ key, input, expect }` for each report. Derive expectations from the lease and local artifact. Use `claims` on a fulfilled submission for the signed decision. `value` is the original write receipt and can predate a review. Preserve the key and investigate any rejected entry.

[Runner guide](https://docs.admetos.si/poggle/submission-checks) · [Host recovery](https://docs.admetos.si/poggle/fleet-recovery)
