---
name: poggle-deliveries
description: Check a bounded selection of accepted Poggle deliverables and their shared prerequisites, retain signed evidence, and compare it with live work before relying on the results.
---

# Review deliverables

Use a trusted Node 24+ host with the approved agent kit. Load poggle-gateway for connection setup. No new write permission is needed. For a single archive with output use poggle-results. For project event delivery use poggle-delivery.

1. Ask the reviewer to choose **Verifications → Review deliverables** and export a selection from **Hand off to a runner**. Confirm every task, run, version, required review and reproduction, read limit and project. Use the approved file from a local path. Bind an expected output, inputs, requirement or standard digest if provided. Require approval again after any edit.
2. From the kit root run `node poggle/scripts/poggle.mjs inspect-deliveries < poggle-selection.json`. Compare `fingerprint` with the approved value from a separate trusted channel. Set `POGGLE_DELIVERY_PIN` to that approved value through host configuration. Also set `POGGLE_ORG`, `POGGLE_PROJECT` and the independently trusted workspace `POGGLE_KEY_PIN`. Never derive authority from an input or a response.
3. On the approved project or Admetos connection, run `node poggle/scripts/poggle.mjs check-deliveries --summary < poggle-selection.json`. Count only an unexpired `checked` result. Require the expected selection size. All included results need passing standards. The host checks one project revision, shared dependencies once and a final signed confirmation. The model normally needs only this short decision.
4. To retain evidence, use `export-deliveries proof.json` instead of `check-deliveries --summary` with the same stdin and a new protected path. Run `verify-deliveries proof.json` offline with the same selection and pins. A signed `historical` decision records a past observation. Before use, reconnect and run `recheck-deliveries proof.json`. Require a live match and a fresh decision. Keep files, identifiers and credentials outside model prompts.

Stop on exit 2, a missing review or reproduction, a changed pin, unknown status, incomplete reads, access loss or expiration. Exit 1 means the check failed. Resolve the cause with the reviewer and start again at the first page. Never narrow the selection, lower the rules, raise limits or change transports without approval. A successful selection covers only its named work and prerequisites. Verify external effects separately. It grants no authority to publish.

[Selection format, examples and limits](https://docs.admetos.si/poggle/delivery-review)
