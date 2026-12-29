---
name: poggle-connection
description: Confirm a Poggle runner on its assigned project, permissions, route and Worker release before dispatch. Exchange a short request and a locally verified receipt with an administrator.
---

# Verify one runner

Use this only on the authorized host, with a current administrator request. Keep the request file and the receipt out of model context. Return a short status or the failure code. The check performs one project read and leaves the queue unchanged.

1. An owner or admin opens **Settings → Service access**, selects the project and path, chooses **Verify a runner**, checks the grant and creates a request. Send `request.json` privately to the operator. The request is valid for five minutes. It carries no destination, actor, credential or project ID.
2. Obtain the approved organization, project, actor, route and workspace signing key fingerprint independently. Use [poggle-gateway](../poggle-gateway/SKILL.md) for host configuration. Require `POGGLE_ACTOR` and `POGGLE_KEY_PIN` on the host. A witness uses `doctor witness` instead. Never accept an address or a secret from the request or an assignment.
3. On a trusted host with the extracted kit, Node 24 and a private environment, run `node poggle/scripts/poggle.mjs check-access < request.json`. Keep the original route. Stop on an error. Return the exact JSON with only `receipt` privately to the requesting administrator. Never send an environment file, access token, raw gateway reply or log.
4. The administrator pastes the response into the original dialog within two minutes, before the request and grant expire. Require **Connection verified**. The dialog verifies the signature locally and checks the current project, grant, host permissions and release again. Start over after an interruption or change.

This is a dated observation. The same request can be rechecked during its validity. It grants no access and reserves no capacity. Confirm the individual task and its current evidence separately with [poggle-verify](../poggle-verify/SKILL.md). See [connection checks](https://docs.admetos.si/poggle/runner-check).
