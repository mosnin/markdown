---
name: poggle-registration
description: Check Poggle’s public service declaration with no credentials. Hand a matching release to an authorized Admetos operator. Use before configuring shared projects, team MCP or Events.
---

# Review a service release

1. Use a trusted Poggle kit and Node 24 or newer. Get the **Manifest fingerprint** from an independently reviewed release or a workspace administrator in **Settings → Service access → Registration details**. Use the 64 lowercase hexadecimal characters as `POGGLE_MANIFEST_PIN`. Never derive the expected value from the response being checked, a task or an approval link alone.
2. From the extracted kit run `node poggle/scripts/poggle.mjs check-manifest --summary`. This reads one fixed public URL with no credential. Require exit 0 and `status: matched`. On exit 1 resolve input or transport errors. On exit 2 stop and compare the kit, approved fingerprint and deployed manifest. Never replace a pin to clear a hold.
3. For an operator handoff run the same command without `--summary`. Compare scopes, event types, tool limits and irreversible operations against the approved release. Pass only the public `review` link to the authorized operator through the approved channel. The check neither registers the service nor verifies a workspace. Agents never submit the operator form, collect a secret or grant access.
4. The operator reviews the actual release in [Admetos](https://admetos.si/operator/apps) for `https://poggle.admetos.si`. Keep the browser sign-in client separate. Check the identity, origin, return addresses, scopes, events and full tool policy before any human confirmation. An update must preserve the current secret. Handle a new secret only in the private service’s secret store.
5. An owner or admin checks installation in the intended workspace. Check the required route with [poggle-gateway](../poggle-gateway/SKILL.md) and verify one assigned host with [poggle-connection](../poggle-connection/SKILL.md) before dispatch. For Events check the read and publish scopes independently and verify a delivery.

See [registration](https://docs.admetos.si/poggle/registration) for review, recovery and rollout checks.
