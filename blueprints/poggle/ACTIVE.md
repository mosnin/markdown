# Poggle product map

**26 December 2026 · Revision 3 · Active engineering plan · Owner design review open**

Can someone take over a project, tell which conclusions still hold and complete only the affected work? A personal note, an independently verified result and authority to act are separate things.

[Decision paths](2026-12-26/paths.md) · [Editable blueprint](2026-12-26/map.json) · [Source and operation register](2026-12-26/research.json) · [Product Pro audit](2026-12-26/audit.json)

## Starting point

~~~mermaid
flowchart LR
    P["Person"] --> V["Public site"]
    V --> S["Personal Spaces reader"]
    S --> A["Admetos Accounts and Personal MCP"]
    S --> M["Private mirror check"]
    G["Agent"] --> A
    T["Native Poggle source"] --> N["Editor, boxes, workflows, relay and MCP"]
    N --> L["Supabase integrations"]
    N --> E["Postgres records, checks and review"]
    U["UI study"] --> D["Example sessions only"]
~~~

The reader and the native source have different release histories. An active private archive does not establish availability of the editor or a write grant. The product register pins the merged source at c78058c. It includes HTTP routes, pages, operator files, CLI, Workers and manifest tools. Counts describe inspection coverage. Individual entries can depend on private services.

## Target operating model

~~~mermaid
flowchart TD
    A["Admetos identity and workspace"] --> B{"Which work?"}
    B -->|Personal| P["Private notes and authorized originals"]
    B -->|Project| J["Scope, dependency graph, limits and definition of done"]
    P -->|Deliberate excerpt| J
    J --> C["Ready work and expiring leases"]
    H["People, agents and product clients"] --> X["Admetos authorization per operation"]
    X --> C
    C --> S["Sessions, checkpoints and handoffs"]
    S --> E["Evidence pinned to work and standard"]
    E --> V{"Required checks pass?"}
    V -->|No or unknown| R["Hold and explain the exact gap"]
    V -->|Yes| I{"Needs independent review?"}
    I -->|Yes| Q["Different authorized reviewer"]
    Q -->|Return| R
    Q -->|Accept| K["Current decision and receipt"]
    I -->|No| K
    R -->|Revise| C
    K -->|Recheck descendants| J
    K --> O["Receiving product checks its own permission"]
    S --> T["Durable history, live changes, notifications"]
    K --> T
    T --> F["Admetos monitoring and scoped reports"]
~~~

| Owner | Authoritative record | Boundary |
|---|---|---|
| Admetos | Identity, active workspace, membership, client consent | Derive the actor on the server. A link is never a grant. |
| Poggle | Project context, verification tasks, sessions, cases, decisions and proof | Keep private sources separate. Preserve rejected and superseded evidence. |
| Operate | Customer commitment, assignee, recurrence, completion | Require exact occurrence proof. A plan in Poggle cannot close it. |
| Cadre and Burst | Runtime and device execution | A checkpoint can support a handoff. It does not prove the remote command ran. |
| Fabric1 and Symbolic | Workflow replay and software delivery | Submit explicit evidence to the verification gate. Each product applies the answer. |
| Stored | Long-term knowledge and corrections | Share only explicitly authorized context. A personal note stays private by default. |
| Govern, Drive and other producers | Permission, bytes and business records | Keep the original URN and current edition. Never infer an effect from the URL. |

## Review history

1. Map the current routes and jobs. Compare manual reconstruction, an alert queue and evidence attached to the work. The original archive is the control for direct retrieval.
2. A Personal grant must not become a project publish permission. Split private notes from shared context and test with a second subject.
3. An old lease, case result or acknowledgement can outlive a source. Fence the assignment, require a current revision and retain unrelated approvals. Test the returning former assignee and the lost reply separately.

The machine audit removed individual obligations from the draft and checked whether their absence was detected. See the saved audit for counts. A clean structural check cannot attest human acceptance, field performance or external deployment. The planning gate records the absence of a separate owner verdict.

## Maintain the map

Run Product Pro at revision ff9daea. From its checkout, set `MAP` to this repository's `blueprints/poggle/2026-12-26` directory.

~~~sh
python3 pro.py map audit "$MAP/map.json" --inventory "$MAP/research.json"
python3 pro.py map draw "$MAP/map.json"
~~~

Advance the dated revision when an actor, effect, route or dependency changes. Retain previous research pins and evidence. Do not substitute code presence for a live receiving-side test.
