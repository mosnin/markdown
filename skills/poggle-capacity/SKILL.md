---
name: poggle-capacity
description: Check staffing, target conflicts and a workflow deadline before one authorized manual Poggle start. Verify the saved schedule with the workspace key.
---

# Check one workflow start

Keep the project, approved workflow digest, staffing assumptions and run intent on the trusted host. Keep evidence content out of the estimate. Require read permission. Starting also needs plan permission, a current activation and permission to start as this actor.

1. Use a standalone `view` with `{"view":"workflow.capacity","input":{"id":"flw_example","revision":1,"scenario":{"withinMinutes":15,"workers":2,"witnesses":2,"reviewers":1}}}`. Substitute real values. For a team connection use the installed Admetos gateway and the same project. Count each qualified participant once across disjoint groups. Never assume independence from a label. See [timing, shifts and specialist pools](https://docs.admetos.si/poggle/workflow-capacity).
2. Check `digest`, `status`, `holds`, `stamp` and `validUntil` locally. Use `detail:true` only on the host. Give the model only the status, finish minute and limiting pool or hold. The estimate assumes one successful pass. The spending check counts configured attempts and one reproduction per attempt where required. It reserves nothing.
3. Stop on any hold, unknown staffing, an unresolved or impossible schedule, drift or missing approval. For an explicitly authorized start before expiry, call `plan` with `{key,workflow:{id,revision,occurrence,capacity:{at,stamp,scenario},input?}}`. Persist the exact arguments first. Use the same occurrence across hosts and the same key per caller. Reconcile a lost response using its receipt before any new intent. Never remove the check to proceed.
4. Keep the returned run ID and original stamp. With an independently pinned `POGGLE_KEY_PIN` send `{"digest":"…","stamp":"…"}` as stdin to `node poggle/scripts/poggle.mjs check-capacity RUN_ID`. Require exit zero and `historical`. This verifies the saved schedule, not staffing, deadline performance or output quality. Use poggle-workflows for assignments and current signed results.
