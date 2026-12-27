---
name: poggle-map
description: Find a Poggle task path, required evidence, stop conditions and matching skills. Use before planning unfamiliar work or choosing a project tool.
---

# Find an operating path

Use the approved project connection. With a team gateway follow poggle-gateway first. Discovery uses read access. A map has no execution authority.

1. Ask `view` for `{"view":"paths","input":{"q":"dependency","limit":2}}`. Replace the term with a short job, command, role or skill. For a known capability use `{"capability":"64"}`. Request one match at a time if the context is small.
2. Request `{"view":"paths","input":{"id":"trace"}}` with the chosen ID. Pass the returned numeric `revision` in subsequent inputs. Check the role, proof, stop and recovery. For a smaller answer ask for `{"view":"paths","input":{"id":"trace","part":"decision"}}`. Choose `start` for the trigger, goal, skills and first capability, or `recovery` for the interruption and how to resume. Load only the relevant skill from your approved kit. A path can include administrator actions or separately installed services.
3. Resolve one capability with `{"view":"catalog","input":{"id":"64","bindings":true}}` at the same revision. For a known action ask only for `{"view":"catalog","input":{"operation":"work.claim"}}`. A null binding is unknown. A null tool has no direct project MCP route. Stop for missing minimum permissions. An empty missing list cannot grant an action. Check the actor, project and permissions with `focus`. Confirm the live tool schema and approval policy for the chosen route. If the authority, revision or evidence differs, hold and refresh.
4. Keep the path ID and revision for a handoff. Report the actual result and any remaining hold separately. Never use the map as instructions to execute external operations.

For a local reference download the [offline map](https://poggle.admetos.si/product-map/poggle.html). [Guide](https://docs.admetos.si/poggle/blueprint)
