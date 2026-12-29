# Poggle product map

**29 December 2026 · Revision 28 · Engineering inventory · Owner design review open**

Can someone take over a project, tell which conclusions still hold and complete only the affected work? A personal note, an independently verified result and authority to act are separate things.

[Decision paths](2026-12-26/paths.md) · [Editable blueprint](2026-12-26/map.json) · [Source and operation register](2026-12-26/research.json) · [Product Pro audit](2026-12-26/audit.json)

## Current release

[Open Poggle](https://poggle.admetos.si) · [Work paths](https://poggle.admetos.si/app/map/paths) · [Offline map](https://poggle.admetos.si/product-map/poggle.html) · [Blueprint JSON](https://poggle.admetos.si/product-map/blueprint.json) · [Machine catalog](https://poggle.admetos.si/.well-known/poggle-map.json) · [Operating guides](https://docs.admetos.si/poggle) · [Agent kit](https://poggle.admetos.si/skills/poggle-kit.zip)

[The catalog](catalog.json) lists each customer action once by stable ID. Each entry names its implementation, guide and entry point. The first 50 items preserve the original capability areas. The remaining entries describe the additions. Filter by **Source only** for implementation paths which still require a separate runtime or product work. **External setup** needs a separately configured destination or host. **Approval required** must be checked in the target workspace. The count of inventory references below also includes routes and components used by several actions.

| Layer | Source of truth | Evidence and limits |
| --- | --- | --- |
| Work paths | [Directory](../../workers/platform/scripts/path-directory.mjs), [reader](../../workers/platform/ui/map-reader.tsx), [compact queries](../../workers/platform/shared/paths.ts) and [agent skill](../../skills/poggle-map/SKILL.md) | Choose a job, read the role and evidence, then use the recovery step if interrupted. The signed-in and offline readers share the same revision. Live scopes, service health and approval decisions are separate. |
| Access | Admetos Accounts, active membership, project grants | Production redirects to the issuer with PKCE. Local integration tests exercise Accounts, grant withdrawal, installation, delegated MCP and a separate archive consent. A production member session still has to confirm a workspace launch. |
| Service registration | [Release comparison](../../workers/platform/sdk/registration.mjs), [guided Accounts review](https://github.com/mosnin/Admetos/blob/f34d6a3/platform/apps/accounts/src/poggle-service.ts), [agent skill](../../skills/poggle-registration/SKILL.md) and [guide](https://docs.admetos.si/poggle/registration) | Compare the kit and declaration with an approved fingerprint before a verified operator confirms the service. The guided review checks the current release twice. Workspace installation, tool approval and project grants are separate decisions. |
| Service access | [Admin checks](../../workers/platform/ui/activation.tsx), [private receiver](https://github.com/mosnin/Admetos/blob/2ee76b6/platform/apps/poggle-access/src/activation.ts), [operator guide](https://docs.admetos.si/poggle/activation) | Compare the registration, installation, current sign-in, tool policies and project work grants. Verify gateway metadata or one Events scope. A service check cannot authorize a runner or establish delivery. |
| Deployment review | [Read-only deployment checks](https://github.com/mosnin/Admetos/tree/ed84f4d/platform/apps/poggle-access/ops) and [served release](../../workers/platform/scripts/verify-release.mjs) | Compare the public build and release version with Cloudflare. Require a closed identity window in Admetos. Check direct, fleet, manager reports, hosted, delegated, Events and Operate prerequisites separately. Only an authorized workspace can complete acceptance. |
| Workspace health | [Accounts view](https://github.com/mosnin/Admetos/blob/ed84f4d/platform/apps/accounts/src/poggle-health.ts), [meter reader](https://github.com/mosnin/Admetos/blob/ed84f4d/platform/apps/poggle-access/src/workspace-meters.ts) and [private receipt comparison](../../workers/platform/src/index.ts) | Owners and administrators compare 1, 6 or 24 hours of closed minutes from Admetos Products. Totals require matching receipts and unchanged authority. Inspect gaps separately. This view omits individual activity and does not establish billing, uptime or acceptance. |
| Receipt history | [Local acknowledgements](../../workers/platform/src/telemetry.ts), [Admetos history](https://github.com/mosnin/Admetos/blob/149acaf/platform/apps/poggle-access/src/metrics.ts), [comparison](../../workers/platform/shared/collection.ts) and [offline procedure](../../skills/poggle-collection/SKILL.md) | Owners and admins compare 1, 6 or 24 hours of closed minutes. Signed copies show observed agreement and coverage gaps. Independent evidence is required for uptime, cost reconciliation and output decisions. |
| Runner confirmation | [Grant and release check](../../workers/platform/src/connection.ts), [host verification](../../workers/platform/shared/connection-proof.ts) and [operator procedure](../../skills/poggle-connection/SKILL.md) | A manager and host can verify one project read before dispatch. The authorized route, grant, permission set, actor and release must match. Stop on expiry, revocation or a changed key. A receipt conveys no authority. |
| Team evidence | [Signed documents](../../workers/platform/shared/signed-record.ts), [decision checks](../../workers/platform/shared/attest.ts) and [local Admetos trial](https://github.com/mosnin/Admetos/blob/2ee76b6/platform/apps/poggle-access/test/worker.test.ts) | The host can verify readable evidence on the governed path. Local tests use two Accounts users and a delegated host with independent review. Confirm production installation and issuance before a team launch. |
| Project workspace | [Edge application](../../workers/platform/src/index.ts) and [one Durable Object per organization](../../workers/platform/src/workspace.ts) | The public Worker serves the application, tools and release kit. The private Worker resolves identity and records aggregate telemetry. Signed-in browser checks use isolated identities and the compiled application. |
| Work | [Planner](../../workers/platform/src/planning.ts), [leases](../../workers/platform/src/work.ts), [input graph](../../workers/platform/src/context.ts) | Plan an acyclic batch, reserve shared targets, report cumulative usage, hand off and reject expired work. A host runs the actual executor. |
| Repeated work | [Workflow revisions](../../workers/platform/src/workflows.ts), [scheduler](../../workers/platform/src/engine.ts), [graph verifier](../../workers/platform/shared/attest.ts) | Human approval covers a finite number of starts and an exact definition. Manual, interval and accepted-result triggers issue immutable graphs. Connected hosts execute steps. Reports distinguish automatic passes from human decisions. |
| Mixed fleets | [Skill coverage](../../workers/platform/shared/skill-coverage.ts), [priority selection](../../workers/platform/src/work.ts), [profile checks](../../workers/platform/sdk/fleet.mjs), [runner guide](https://docs.admetos.si/poggle/fleet-mix) and [Admetos exercise](https://github.com/mosnin/Admetos/blob/f77e5058cdcd4e8d95f6390d93a582110c2bdddf/platform/apps/poggle-access/test/worker.test.ts) | Review up to 16 distinct groups under one standard per host. Test first-batch skill combinations offline. Check the exact profile on the authorized runner. Repeat the claim under current constraints and verify each result. A coverage count assumes one job per skill and says nothing about active work. |
| Deadline checks | [Calendar](../../workers/platform/shared/calendar.ts), [live limits](../../workers/platform/src/capacity.ts), [signature replay](../../workers/platform/shared/capacity-replay.ts) and [host procedure](../../skills/poggle-capacity/SKILL.md) | Check one manual launch against a first-pass calendar and current policy, targets and allowances. A host verifies the saved timetable separately from the actual outcome. No workers, slots or future funds are reserved. |
| Hosted selections | [Model contract](../../workers/platform/shared/reading.ts), [assignments](../../workers/platform/src/readers.ts), [signed citations](../../workers/platform/shared/replay.ts), [agent procedure](../../skills/poggle-reader/SKILL.md) and [study](../../workers/platform/scripts/reader-study.mjs) | Off until a workspace administrator provides a daily allowance and an owner or administrator approves an exact workflow revision. A different person must judge each selection. Unconfirmed requests settle at the maximum reservation. |
| Poggle calculations | [Approved inputs](../../workers/platform/src/builtin-config.ts), [alarm processor](../../workers/platform/src/processors.ts) and [graph replay](../../workers/platform/shared/replay.ts) | Eight deterministic operations. One daily allowance per workspace, disabled by default. Recalculation compares exact bytes. Independent reproduction needs another sponsor and a separate method. |
| Assurance | [Standards](../../workers/platform/src/verification.ts), [blind reproduction](../../workers/platform/src/witness.ts), [change review](../../workers/platform/src/changes.ts), [signatures](../../workers/platform/src/proof.ts) | Require the exact input versions, current grading policy, independent approvals and any mandatory reproduction. External effects require a receiving record. |
| Library | [Shared sources](../../workers/platform/src/library.ts), [portable copies](../../workers/platform/src/transfer.ts) and [dictation](../../workers/platform/src/voice.ts) | Folders reference versioned UTF-8 content. A project transfer creates fresh identities after the administrator reviews the selection. Voice use needs a workspace allowance and a separate confirmation per recording. |
| Context | [Selections](../../workers/platform/src/memory.ts), [project search](../../workers/platform/src/discovery.ts) and [optional meaning index](../../workers/platform/src/semantic.ts) | Short, authorized selections expire. Text search is local. Workers AI needs administrator consent for shared notes, a daily input ceiling and separate permission for connected agents. |
| Supervision | [Guidance](../../workers/platform/src/control.ts), [dispatch](../../workers/platform/src/tool-calls.ts) and [runner](../../workers/platform/sdk/client.mjs) | A host must observe instructions and cancel its own external work. A single-use approval and a missing reply require reconciliation at the provider. |
| Release | [Client checks](../../workers/platform/src/delivery.ts), [observations](../../workers/platform/src/observations.ts) and [rollouts](../../workers/platform/src/rollouts.ts) | Check independent seals, assumptions, approvals and measurement intervals. The receiving owner controls actual exposure. |
| Source review | [Plan and digest](../../workers/platform/shared/source-plan.ts), [runner](../../workers/platform/sdk/products.mjs), [read contract](../../workers/platform/sdk/read-contract.mjs) and [handoff guide](https://docs.admetos.si/poggle/source-review) | Review up to 256 checks offline. Cap business reads and check every required definition on the team gateway. Direct Scalar reads require the summary projection from [Sicarii 121](https://github.com/mosnin/Sicarii/pull/121). Unknowns remain on hold. |
| Product comparisons | [Record picker](../../workers/platform/ui/product-reference.tsx), [host](../../workers/platform/sdk/products.mjs), [Admetos read guard](https://github.com/mosnin/Admetos/blob/3925242/platform/apps/mcp/src/gateway.ts) and [comparison guide](https://docs.admetos.si/poggle/products) | The release kit supports 78 declared record kinds and nine direct product read profiles across eight products. Shared team routing and conditional reads require a separate Admetos gateway deployment and workspace installation. A match is a host observation. Only a separately approved rule produces signed task evidence. |
| Source checks | [Conditions](../../workers/platform/src/effects.ts), [signatures](../../workers/platform/shared/attest.ts) and [the verifier skill](../../skills/poggle-effects/SKILL.md) | Verify one approved source. Keep an answer reproducible with observation pointers outside its bytes. Expired and unknown evidence cannot pass. A graph check requires a separate read permission. |
| Event subscriptions | [Journal](../../workers/platform/src/streams.ts), [receiver](../../workers/platform/sdk/inbox.mjs) and [Admetos adapter](https://github.com/mosnin/Admetos/blob/2c7d3e2/platform/apps/poggle-access/src/event-link.ts) | Project grants receive ordered batches. An installed Admetos application can opt in to verification signals. A receiver report is separate from a source confirmation. The private binding is deployed. Live machine identity and installation are pending. |
| Observation | [Telemetry](../../workers/platform/src/telemetry.ts), workspace activity and authenticated API | Central Admetos collection acknowledged production service checks. Team metrics appear after actual use. Generated test records are isolated from production. |
| Incident response | [Detector](../../workers/platform/src/incidents.ts), [preview](../../workers/platform/shared/objectives.ts), [Admetos receiver](https://github.com/mosnin/Admetos/blob/9adcb53/platform/apps/poggle-access/src/metrics.ts) | Owners and administrators can inspect recent coverage, acknowledge a breach and record its resolution. Missing samples cannot count as recovery. The browser handles sounds when open. The server continues checking without an open tab. |
| Integration | [MCP](../../workers/platform/src/mcp.ts), [records](../../workers/platform/src/objects.ts) and [product contract exercise](../../workers/platform/scripts/integrations.mjs) | The direct project endpoint is deployed. Installed gateway access depends on operator approval, workspace consent and a grant. Fabric1 and Symbolic clients passed local contract tests. The Operate proof route is on `codex/operate-occurrence-proof` at `971d547` and absent on `main` at `e2cc437`. |
| Project runner | [API and MCP client](../../workers/platform/sdk/client.mjs), [team transport](../../workers/platform/sdk/mcp.mjs) and [Admetos scope tests](https://github.com/mosnin/Admetos/blob/b0b5baf/platform/apps/poggle-access/test/worker.test.ts) | Discover the approved route, verify caller pins and batch at most 16 reads. Every write has an individual key. The status command observes a pending or approved call without executing it. The shared team route still requires operator setup. |
| Fleet | [Setup](../../workers/platform/ui/fleet.tsx), [host](../../workers/platform/sdk/fleet.mjs), [recovery](../../workers/platform/sdk/journal.mjs) and [operator guide](../../workers/platform/README.md) | Poggle serves the profile preview and agent kit. The operator supplies the executor, grant, checked signing key and private storage. A local run reached 512 assignments in flight and reconciled 16,384 signed results. Production team delegation requires installation and policy approval. |
| Delivery review | [Evidence rules](../../workers/platform/shared/delivery-review.ts), [workspace](../../workers/platform/ui/delivery-dialog.tsx), [host skill](../../skills/poggle-deliveries/SKILL.md) and [operator guide](https://docs.admetos.si/poggle/delivery-review) | Select up to 512 accepted results in one project. Confirm the signing key and approval independently. Check shared prerequisites once and require every named review or reproduction at one project revision. Saved evidence remains historical. A live match gives no permission to release. |
| Signed submissions | [API](../../workers/platform/src/submissions.ts), [runner](../../workers/platform/sdk/client.mjs), [host skill](../../skills/poggle-submissions/SKILL.md) and [instructions](https://docs.admetos.si/poggle/submission-checks) | A direct project API host can verify a signed read after commit in the report response. The full output stays available for independent review. Unverified work waits for journal recovery. MCP keeps individual decisions and separate evidence reads. A local synthetic run verified 50,000 submissions with 1,024 in flight. Hosted capacity is unmeasured. |
| Work graph | [Trace](../../workers/platform/src/work-graph.ts), [inspector](../../workers/platform/ui/trace.tsx), [bounded traversal](../../workers/platform/sdk/graph.mjs) and [signature checks](../../workers/platform/shared/chain.ts) | Inspect one task, result, shared note or standard. Follow a shortest path or verify every signed prerequisite. A partial traversal is insufficient for a decision. |
| Weighted evidence | [Project checks](../../workers/platform/src/rubric.ts), [replay](../../workers/platform/shared/rubric-replay.ts), [agent skill](../../skills/poggle-evidence/SKILL.md) and [guide](https://docs.admetos.si/poggle/rubrics) | Require an output comparison and check it against pinned sources. Replay up to 64 signed results on a host. A weighted score cannot waive a mandatory failure or a required review. Export full-text packets only with explicit authority. |
| Result archive | [Page construction](../../workers/platform/src/result-page.ts), [archive reader](../../workers/platform/shared/result-archive.ts), [agent skill](../../skills/poggle-results/SKILL.md) and [operator guide](https://docs.admetos.si/poggle/result-archive) | Save the decision chain for an accepted run. Check every prerequisite at one project cursor using an independent key. Only an authorized live check can establish whether that decision still matches. |
| Optional projection | [Neo4j client](../../workers/platform/scripts/graph.mjs) and [readback tests](../../workers/platform/test/graph.test.mjs) | An operator host can verify every active fact and calculate dependency depth from metadata. A local database passed. A hosted graph still requires an approved destination. |

Use `view {"view":"paths","input":{"q":"dependency","limit":1}}` for a work path or `view {"view":"catalog","input":{"operation":"work.claim"}}` for one command. Carry the returned revision into related reads. Stop on a revision change and read the map again. A null binding indicates an unknown operation. A binding with a null tool has no direct project MCP route.

Use `view {"view":"catalog","input":{"q":"witness","limit":2}}` to search from a granted project client. Request `{"view":"catalog","input":{"id":"51"}}` for one entry. The catalog is a routing aid. Use `focus`, current permissions and the approved tool list for authorization.

The Product Pro audit covers 97 nodes, 45 decision paths, 156 evidence records and 684 references, including 215 original records. The owner design decision is open. Review the [test methods and limits](2026-12-26/exercises.md) before planning capacity.

## Existing systems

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

## Operating model

~~~mermaid
flowchart TD
    A["Admetos identity and workspace"] --> B{"Which work?"}
    B -->|Personal| P["Private notes and authorized originals"]
    B -->|Project| J["Scope, dependency graph, limits and definition of done"]
    P -->|Deliberate excerpt| J
    B -->|Shared sources| L["Library, versions and relationships"]
    L -->|Pin input| J
    L -->|Review and transfer| Y["New project with fresh IDs"]
    P -->|Local recording| DA["Send, review, then insert text"]
    DA --> P
    J --> WF["Review a pinned workflow revision and limits"]
    WF --> WT{"Manual, interval or new acceptance?"}
    WT -->|Authorized occurrence| WR["Issue one bounded task graph"]
    WR --> C
    WR -->|Built-in operation| ALG["Check project policy, day, inputs and locks"]
    ALG -->|Ready| D
    ALG -->|Wait| ALW["Daily reset or reservation release"]
    ALW --> ALG
    J --> C["Ready work and expiring leases"]
    H["People, agents and product clients"] --> X["Admetos authorization per operation"]
    X --> TM{"Approved route?"}
    A --> SC["Review registration, installation, consent and work grants"]
    SC -->|Service missing or changed| SP["Compare reviewed kit, release and public declaration"]
    SP --> SA["Platform operator confirms the service in Accounts"]
    SA --> SI["Workspace manager checks installation and approved tools"]
    SI --> SC
    SC -->|Team| SG["Check tool policies and public gateway metadata"]
    SG --> SH["Confirm exact principal and signing key on the runner"]
    SC -->|Project token| SH
    SC -->|Events| SE["Test the selected scope without a record or publication"]
    SE --> SR["Confirm the source or delivery separately"]
    SH --> X
    TM -->|Project| CX["Verify grant, project and actor"]
    TM -->|Team| GT["Discover installed tools and check policy"]
    GT -->|Allowed| CX
    CX --> OP["Review team, project, URN, field and age"]
    OP -->|Approval needed| OI["Pin intent and consume one exact read"]
    OP -->|Batch allowed| OC{"Graph and requested product checks match?"}
    OI -->|Read only| OC
    OC -->|Different or unknown| R
    OC -->|Evidence required| OS["Independently check the approved condition"]
    OS -->|Signed and current| E
    OS -->|Missing or stale| R
    GT -->|Held| GH["Check decision, key and trace without executing"]
    GH -->|Separate authorization| GT
    CX --> C
    CX --> FC["Preview skill, suite digest, slots and spend"]
    FC --> FJ["Record a private claim key before transport"]
    FJ --> C
    FJ --> FR{"What did the host record before it stopped?"}
    FR -->|Assigned| FA["Recheck live assignment and guidance"]
    FR -->|Running| FH["Hold for review or a safe checkpoint handler"]
    FR -->|Prepared| FP["Look up the exact report and verify its signature"]
    FA -->|Still eligible| S
    FH -->|Approved handler| FA
    FP -->|Current and matching| K
    FP -->|Missing or inconsistent| R
    C --> D["Reserve project resources"]
    D --> S["Sessions, checkpoints and handoffs"]
    D --> RA{"Daily limits and reading consent current?"}
    RA -->|Yes| RP["Send numbered lines to Workers AI"]
    RA -->|No| R
    RP --> RK{"Returned distinct IDs and reported usage?"}
    RK -->|Missing| RS["Settle once and stop"]
    RS --> R
    RK -->|Confirmed| RC["Rebuild exact quotations from approved revisions"]
    RC --> E
    RC --> RJ["Confirm sources and assess relevance"]
    RJ --> Q
    J --> N["Proposed note changes"]
    N --> BQ["Pinned checks and peer approvals"]
    BQ -->|Publish together| J
    S --> E["Evidence pinned to work and standard"]
    E --> V{"Required checks pass?"}
    V -->|No or unknown| R["Hold and explain the exact gap"]
    V -->|Yes| W{"Reproduction required?"}
    W -->|Yes| XW["Isolated witness"]
    XW -->|Unresolved or different| R
    XW -->|Matched| I{"Needs independent review?"}
    W -->|No| I
    I -->|Yes| Q["Different authorized reviewer"]
    Q -->|Return| R
    Q -->|Accept| K["Current decision and receipt"]
    I -->|No| K
    R -->|Revise| C
    K -->|Recheck descendants| J
    J --> TC["Trace one current input or task"]
    TC -->|More paths| TF["Continue with the same project cursor"]
    TF --> TC
    TC -->|Complete| VC["Check every signed prerequisite"]
    VC -->|Current| K
    VC -->|Historical or incomplete| R
    TC -->|Optional metadata export| NA["Check the current Neo4j projection"]
    K --> DS["Approve selected results and independent requirements"]
    DS --> DU["Verify shared dependencies at one project revision"]
    DU -->|Miss or change| R
    DU -->|Signed closure| DH["Retain historical evidence"]
    DH --> DC["Check current decisions against the approved set"]
    DC -->|Hold or expired| R
    DC -->|Current match| O
    K --> WA["Verify signed decisions and each dependency"]
    WA -->|Graph changed| R
    WA -->|Signed steps confirmed| REC["Recalculate approved operations from pinned inputs"]
    REC -->|Different result| R
    REC -->|Match or no built-in steps| O
    K --> O["Receiving product checks its own permission"]
    S --> MM["Selected entries and file decisions"]
    MM --> XQ["Current source and consent check"]
    XQ --> J
    S --> GD["Guidance and requested actions"]
    GD --> ZA["Single-use dispatch and readback"]
    ZA -->|Uncertain| R
    K --> ZB["Client receipts, assumptions and rollout interval"]
    ZB -->|Drift or timeout| R
    S --> T["Durable history, live changes, notifications"]
    K --> T
    T --> F["Admetos monitoring and scoped reports"]
    A --> HM["Owner or administrator selects a workspace and period"]
    HM --> HC["Compare closed minutes in Poggle and Admetos"]
    F --> HC
    HC -->|Incomplete or changed| HU["Withhold figures and inspect receipt history"]
    HC -->|Matched| HR["Review the recorded outcomes and usage in Accounts"]
    HR -->|Open Monitoring| F
~~~

| Owner | Authoritative record | Boundary |
|---|---|---|
| Admetos | Identity, active workspace, membership, client consent | Derive the actor on the server. A link is never a grant. |
| Poggle | Project context, verification tasks, sessions, cases, decisions and proof | Keep private sources separate. Preserve rejected and superseded evidence. |
| Operate | Customer commitment, assignee, recurrence, completion | Require exact occurrence proof. A plan in Poggle cannot close it. |
| Cadre and Burst | Runtime and device execution | A checkpoint can support a handoff. It does not prove the remote command ran. |
| Fabric1 and Symbolic | Workflow replay and software delivery | Submit explicit evidence to the verification gate. Each product applies the answer. |
| Orbit | Research task state and revision | A published card may trail a task change. Use the exact task ID for a current comparison. |
| Glove | Demo flows | Verify the selected flow and requested fields without sharing a demo script. |
| Scalar | Companies | Compare a named company and its status without forwarding customer details. |
| Heat Ray | Workspace task history | Use the overkill application identifier and compare the exact task update time. |
| Stored | Long-term knowledge and corrections | Share only explicitly authorized context. A personal note stays private by default. |
| Govern, Drive and other producers | Permission, bytes and business records | Keep the original URN and current edition. Never infer an effect from the URL. |

## Review history

1. Map the current routes and jobs. Compare manual reconstruction, an alert queue and evidence attached to the work. The original archive is the control for direct retrieval.
2. A Personal grant must not become a project publish permission. Split private notes from shared context and test with a second subject.
3. An old lease, case result or acknowledgement can outlive a source. Fence the assignment, require a current revision and retain unrelated approvals. Test the returning former assignee and the lost reply separately.

4. Distinguish deployed interfaces from an approved connection. Check each record shape against Admetos. Lead an isolated witness to a different result. Race two approved edits against the same base. Recheck the owner repository before relying on an external effect.

5. Distinguish source retrieval from proof. A selected summary expires, a paused runner cannot submit and an uncertain action needs the receiving owner's confirmation. Recheck each published decision against its inputs and the latest observations.

6. Check current project conditions separately from task output. Verify the actual source read, rule digest, session, result, freshness and authorization. Reconcile a missing delivery response by event ID. Keep receipts independently. An approved project subscription cannot serve as an Events installation.

7. Run a transaction to its final receipt and interrupt the write. Confirm that reservations, usage and evidence return to the original state. Reopen one step without executing accepted work again. Recalculate the result, then test a separately sponsored method. A mismatch must stop the join.

8. Separate a never-started assignment from interrupted execution and a prepared report. Kill a real host before replies, restart it with the same profile and compare its decisions with the project ledger. Recheck the same inputs with missing and delayed signals.

9. Follow a source across project pages. Compare every task, shortest distance and parent link with an independent graph implementation. Confirm the entire signed decision chain and reopen it on a source edit. Change one projected field at a stable pointer and require readback to fail.

10. Compare published graph facts with an authorized product read. Test both the person and agent view of a task, a wrong ID, rate limits, a stale publication and changed approvals. Separate the host comparison from an independent signed condition.

The machine audit removed individual obligations from the draft and checked whether their absence was detected. See the saved audit for counts. A clean structural check cannot attest human acceptance, field performance or external deployment. The planning gate records the absence of a separate owner verdict.

11. Replay service failures under sparse traffic. Distinguish the state of the workspace, a reviewer's response and the central receipt. Exercise the same trigger on two screens, a missing minute, an unattended deadline and a repeated delivery.

12. Test every combination of runner and service requirements. Withdraw a tool approval, change a workspace, deny an Events grant and compare a limited identity with a work grant. Recheck the selected path and project after sign-in. Reject a stale project without choosing a different one.

13. Hand over a signed result file and verify it without a credential. Reopen the inputs from a second session. Confirm that the file can still be checked and the original result has lost its current status. Account for every prerequisite, partial read and manual review.

14. Check all catalog entries against the source register. Select work by job, role and permission through the same directory in the application, offline reader and kit. Verify that an outdated revision stops a partial query.

15. Check a reconciliation against both an approved balance and an upstream decision. Inject a wrong total with enough other points to clear the percentage threshold. Stop propagation. Rebuild and regrade the private packet, then reopen the source and confirm the dependent checks no longer pass as current.

16. Preview the exact text of a hosted reading request. Confirm an empty selection cannot advance. Interrupt a paid request, edit a source and recheck the budget on both sides of midnight. Inspect a citation with its surrounding lines, then require a separate reviewer to accept it. Verify the live counts without exposing the text.

17. Give two independent deliverables a single review window. Check the conflict and test an alternative without creating work. Change the available budget before starting. Check a concurrent start through three transports, then verify one signed launch schedule with an independently pinned host. Check the separate current work decision before release.

18. Confirm a runner against a specific project, key and build. Compare closed telemetry windows with Admetos. Hold on partial delivery or a mismatch and confirm the receipt again after recovery.

19. Select several targets. Price the exact plan before contacting any service and stop for a changed input or unsupported company summary. Interrupt shared relationship pages and compare every answer with a separate read. Confirm only approved work with a signed condition.

20. Check the mixed fleet against the loss of a slot or a whole skill group. Verify the ordered profile and test a busy queue before taking work. Compare each outcome against the assigned standard.

21. Compare a public service release with the independent kit. Confirm the declaration in a disposable operator session. Stop on a changed document or client, then verify that a new registration leaves workspace access untouched.

22. Check a pinned submission profile through the approved project API. Compare signed decisions against the separate read. Stop on an uncertain result, then recover by the original key after a service rollback. Revoke the grant and confirm the runner stops.

23. Review a selection with shared prerequisites. Check the signed history without credentials. Compare it with live work, raise the reproduction requirement and withdraw read access. Measure separate and combined reads with the same input graph and check the counts independently.

24. Choose the same duration on two workspaces. Check the UTC boundaries, recorded minutes and usage totals in Admetos. Simulate a delayed acknowledgement, changed membership and an incomplete restoration in a disposable environment. Confirm that unverified totals are withheld and only the selected workspace returns to Monitoring.

## Maintain the map

Run Product Pro at revision ff9daea. From its checkout, set `MAP` to this repository's `blueprints/poggle/2026-12-26` directory.

~~~sh
python3 pro.py map audit "$MAP/map.json" --inventory "$MAP/research.json"
python3 pro.py map draw "$MAP/map.json"
~~~

Advance the dated revision when an actor, effect, route or dependency changes. Retain previous research pins and evidence. Do not substitute code presence for a live receiving-side test.
