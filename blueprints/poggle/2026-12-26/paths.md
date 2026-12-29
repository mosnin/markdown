# poggle · blueprint 28

Can a new reviewer trust this exact result and resume only the work that changed?

## Open the original selection · Returning owner

**resume** · A source is needed

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Private archive"]
  n0 --> n1
  n2["Poggle · Handoff"]
  n1 --> n2
  n2 --> q{"What changed?"}
  q -->|"confirmed"| b0["Open the original selection"]
  q -->|"unconfirmed"| b1["Keep the archive closed"]
~~~

**Interruption** · Personal grant expired Keep the archive closed Authorize Personal again with the same selection

**Proof** · Original source and revision agree

**confirmed** · Original source and revision agree → Open the original selection

**unconfirmed** · Personal grant expired → Keep the archive closed

**Admetos** · workspace hint, local destination and single-use authorization state → resume selection in the confirmed workspace. Keep the destination local and offer sign in again

## Keep private context or share a deliberate excerpt · Writer

**write** · New information

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Context"]
  n1 --> n2
  n3["Poggle · Decision context"]
  n2 --> n3
  n4["Poggle · Work graph"]
  n3 --> n4
  n4 --> q{"What changed?"}
  q -->|"confirmed"| b0["Keep private context or share a deliberate excerpt"]
  q -->|"unconfirmed"| b1["Keep the source private"]
~~~

**Interruption** · A link is opened by a different person Keep the source private Ask the owner for a scoped copy of the needed passage

**Proof** · A second identity sees the shared excerpt only

**confirmed** · A second identity sees the shared excerpt only → Keep private context or share a deliberate excerpt

**unconfirmed** · A link is opened by a different person → Keep the source private

**Admetos** · workspace hint, local destination and single-use authorization state → write selection in the confirmed workspace. Keep the destination local and offer sign in again

## Accept a reviewed result with current prerequisites · Coordinator

**delegate** · A project needs multiple independent outputs

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Work graph"]
  n2 --> n3
  n4["Poggle · Dispatch"]
  n3 --> n4
  n5["Poggle · Session"]
  n4 --> n5
  n6["Poggle · Handoff"]
  n5 --> n6
  n7["Poggle · Recovery"]
  n6 --> n7
  n8["Poggle · Evaluation"]
  n7 --> n8
  n9["Poggle · Decision"]
  n8 --> n9
  n10["Poggle · Independent review"]
  n9 --> n10
  n11["Poggle · Activity"]
  n10 --> n11
  n11 --> q{"What changed?"}
  q -->|"confirmed"| b0["Accept a reviewed result with current prerequisites"]
  q -->|"unconfirmed"| b1["Reject its stale submission without erasing the new checkpoint"]
~~~

**Interruption** · The old executor returns after a handoff Reject its stale submission without erasing the new checkpoint Compare the current lease and receipt, then continue only the affected branch

**Proof** · Current lease, exact input editions, passing checks and separate approval

**confirmed** · Current lease, exact input editions, passing checks and separate approval → Accept a reviewed result with current prerequisites

**unconfirmed** · The old executor returns after a handoff → Reject its stale submission without erasing the new checkpoint

**Admetos** · workspace hint, local destination and single-use authorization state → delegate selection in the confirmed workspace. Keep the destination local and offer sign in again

## Accept the current evidence · Reviewer

**review** · Submitted result

~~~mermaid
flowchart TD
  n0["Poggle · Decision context"]
  n1["Poggle · Standard"]
  n0 --> n1
  n2["Poggle · Evaluation"]
  n1 --> n2
  n3["Poggle · Decision"]
  n2 --> n3
  n4["Poggle · Work graph"]
  n3 --> n4
  n5["Poggle · Independent review"]
  n4 --> n5
  n5 --> q{"What changed?"}
  q -->|"confirmed"| b0["Accept the current evidence"]
  q -->|"unconfirmed"| b1["Hold the affected branch"]
~~~

**Interruption** · The governing input changed Hold the affected branch Inspect the source and recheck that output

**Proof** · All required cases and a separate review agree

**confirmed** · All required cases and a separate review agree → Accept the current evidence

**unconfirmed** · The governing input changed → Hold the affected branch

## Recover a trustworthy state · Operator

**respond** · A reported change

~~~mermaid
flowchart TD
  n0["Poggle · Activity"]
  n1["Poggle · Monitoring"]
  n0 --> n1
  n2["Poggle · Recovery"]
  n1 --> n2
  n3["Poggle · Work graph"]
  n2 --> n3
  n3 --> q{"What changed?"}
  q -->|"confirmed"| b0["Recover a trustworthy state"]
  q -->|"unconfirmed"| b1["Do not assume that the write failed"]
~~~

**Interruption** · The reply is missing Do not assume that the write failed Read the receipt with its original request ID

**Proof** · The stored event matches the command

**confirmed** · The stored event matches the command → Recover a trustworthy state

**unconfirmed** · The reply is missing → Do not assume that the write failed

## Obtain the gate verdict · Product client

**grade** · Build or replay report

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Product handoff"]
  n0 --> n1
  n2["Poggle · Standard"]
  n1 --> n2
  n3["Poggle · Evaluation"]
  n2 --> n3
  n4["Poggle · Decision"]
  n3 --> n4
  n4 --> q{"What changed?"}
  q -->|"confirmed"| b0["Obtain the gate verdict"]
  q -->|"unconfirmed"| b1["The caller must keep the gate closed"]
~~~

**Interruption** · The service did not answer The caller must keep the gate closed Read the run or retry the same idempotent request

**Proof** · The run points to the requested subject

**confirmed** · The run points to the requested subject → Obtain the gate verdict

**unconfirmed** · The service did not answer → The caller must keep the gate closed

## Locate dependent checks · Project lead

**protect** · Changed commitment

~~~mermaid
flowchart TD
  n0["Poggle · Work graph"]
  n1["Poggle · Product handoff"]
  n0 --> n1
  n2["Poggle · Decision context"]
  n1 --> n2
  n3["Poggle · Recovery"]
  n2 --> n3
  n3 --> q{"What changed?"}
  q -->|"confirmed"| b0["Locate dependent checks"]
  q -->|"unconfirmed"| b1["Withhold completion"]
~~~

**Interruption** · Only a title matches Withhold completion Ask the owner for its current reference

**Proof** · Owner confirms the exact occurrence

**confirmed** · Owner confirms the exact occurrence → Locate dependent checks

**unconfirmed** · Only a title matches → Withhold completion

## Set limits and preferences · Workspace owner

**govern** · A new team or client joins

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Preferences"]
  n1 --> n2
  n3["Poggle · Monitoring"]
  n2 --> n3
  n3 --> q{"What changed?"}
  q -->|"confirmed"| b0["Set limits and preferences"]
  q -->|"unconfirmed"| b1["Reauthorize each change"]
~~~

**Interruption** · A former admin returns Reauthorize each change Ask the current owner

**Proof** · Fresh read shows the intended scope

**confirmed** · Fresh read shows the intended scope → Set limits and preferences

**unconfirmed** · A former admin returns → Reauthorize each change

**Admetos** · workspace hint, local destination and single-use authorization state → govern selection in the confirmed workspace. Keep the destination local and offer sign in again

## Carry out authorized history · Member

**exit** · A transfer or departure

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Continuity"]
  n1 --> n2
  n2 --> q{"What changed?"}
  q -->|"confirmed"| b0["Carry out authorized history"]
  q -->|"unconfirmed"| b1["Do not call an excerpt a full backup"]
~~~

**Interruption** · Export interrupted Do not call an excerpt a full backup Resume at a saved cursor

**Proof** · Recorded boundaries match the workspace

**confirmed** · Recorded boundaries match the workspace → Carry out authorized history

**unconfirmed** · Export interrupted → Do not call an excerpt a full backup

**Admetos** · workspace hint, local destination and single-use authorization state → exit selection in the confirmed workspace. Keep the destination local and offer sign in again

## Choose an authorized tool · Agent host

**discover** · An unfamiliar operation

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Product map"]
  n0 --> n1
  n2["Poggle · Work paths"]
  n1 --> n2
  n3["Poggle · Product handoff"]
  n2 --> n3
  n4["Poggle · Admetos object"]
  n3 --> n4
  n4 --> q{"What changed?"}
  q -->|"confirmed"| b0["Choose an authorized tool"]
  q -->|"unconfirmed"| b1["Keep project content unavailable"]
~~~

**Interruption** · Only the Personal archive is connected Keep project content unavailable Request a scoped project connection

**Proof** · A permitted project view resolves the original object

**confirmed** · A permitted project view resolves the original object → Choose an authorized tool

**unconfirmed** · Only the Personal archive is connected → Keep project content unavailable

## Publish reviewed revisions together · Note reviewer

**publish** · Proposed note changes

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Project"]
  n0 --> n1
  n2["Poggle · Context"]
  n1 --> n2
  n3["Poggle · Proposal"]
  n2 --> n3
  n4["Poggle · Work graph"]
  n3 --> n4
  n5["Poggle · Activity"]
  n4 --> n5
  n5 --> q{"What changed?"}
  q -->|"confirmed"| b0["Publish reviewed revisions together"]
  q -->|"unconfirmed"| b1["Publish none of the proposed edits"]
~~~

**Interruption** · Another writer changed one note Publish none of the proposed edits Compare all current revisions and re-propose

**Proof** · Quorum and checks apply to exact revisions

**confirmed** · Quorum and checks apply to exact revisions → Publish reviewed revisions together

**unconfirmed** · Another writer changed one note → Publish none of the proposed edits

## Release to the configured decision gate · Isolated executor

**witness** · A candidate needs independent evidence

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Dispatch"]
  n0 --> n1
  n2["Poggle · Shared target"]
  n1 --> n2
  n3["Poggle · Session"]
  n2 --> n3
  n4["Poggle · Evaluation"]
  n3 --> n4
  n5["Poggle · Witness"]
  n4 --> n5
  n6["Poggle · Independent review"]
  n5 --> n6
  n7["Poggle · Decision"]
  n6 --> n7
  n7 --> q{"What changed?"}
  q -->|"confirmed"| b0["Release to the configured decision gate"]
  q -->|"unconfirmed"| b1["Block acceptance"]
~~~

**Interruption** · Evidence differs or cannot be obtained Block acceptance Inspect the disagreement before scheduling new work

**Proof** · Independent digest matches and all required decisions hold

**confirmed** · Independent digest matches and all required decisions hold → Release to the configured decision gate

**unconfirmed** · Evidence differs or cannot be obtained → Block acceptance

## Reuse only current authorized evidence · Project contributor

**retrieve** · A worker needs a prior decision

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Project"]
  n0 --> n1
  n2["Poggle · Selected history"]
  n1 --> n2
  n3["Poggle · Project search"]
  n2 --> n3
  n4["Poggle · Decision context"]
  n3 --> n4
  n5["Poggle · Handoff"]
  n4 --> n5
  n5 --> q{"What changed?"}
  q -->|"confirmed"| b0["Reuse only current authorized evidence"]
  q -->|"unconfirmed"| b1["Withhold stale content"]
~~~

**Interruption** · Entry expired or input changed Withhold stale content Read the current source or seek a new decision

**Proof** · The source and pinned version match

**confirmed** · The source and pinned version match → Reuse only current authorized evidence

**unconfirmed** · Entry expired or input changed → Withhold stale content

## Reconcile an approved action · Runner operator

**supervise** · A host needs to change another system

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Dispatch"]
  n0 --> n1
  n2["Poggle · Session"]
  n1 --> n2
  n3["Poggle · Runner"]
  n2 --> n3
  n4["Poggle · Control"]
  n3 --> n4
  n5["Poggle · Tool call"]
  n4 --> n5
  n6["Poggle · Activity"]
  n5 --> n6
  n6 --> q{"What changed?"}
  q -->|"confirmed"| b0["Reconcile an approved action"]
  q -->|"unconfirmed"| b1["Do not invoke again"]
~~~

**Interruption** · Reply lost after approval Do not invoke again Read back from the receiving product and reconcile under review

**Proof** · The provider confirms the exact intended outcome

**confirmed** · The provider confirms the exact intended outcome → Reconcile an approved action

**unconfirmed** · Reply lost after approval → Do not invoke again

## Check a measured rollout and its current evidence · Release operator

**operate** · A decision is ready to stage

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Evaluation"]
  n0 --> n1
  n2["Poggle · Client checks"]
  n1 --> n2
  n3["Poggle · Independent review"]
  n2 --> n3
  n4["Poggle · Decision"]
  n3 --> n4
  n5["Poggle · Rollout"]
  n4 --> n5
  n6["Poggle · Monitoring"]
  n5 --> n6
  n6 --> q{"What changed?"}
  q -->|"confirmed"| b0["Check a measured rollout and its current evidence"]
  q -->|"unconfirmed"| b1["Hold further exposure"]
~~~

**Interruption** · A required observation is late or contradictory Hold further exposure Inspect and correct the originating records before proposing another step

**Proof** · Current seals agree and the latest interval meets agreed limits

**confirmed** · Current seals agree and the latest interval meets agreed limits → Check a measured rollout and its current evidence

**unconfirmed** · A required observation is late or contradictory → Hold further exposure

## Compare a restored source against the original · Workspace administrator

**restore** · Two teams need an approved copy

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Project"]
  n0 --> n1
  n2["Poggle · Shared library"]
  n1 --> n2
  n3["Poggle · Library transfer"]
  n2 --> n3
  n3 --> q{"What changed?"}
  q -->|"confirmed"| b0["Compare a restored source against the original"]
  q -->|"unconfirmed"| b1["Reject the package"]
~~~

**Interruption** · Source changed or checksum failed Reject the package Start a new export and review omissions

**Proof** · The expected source hashes match in a fresh project

**confirmed** · The expected source hashes match in a fresh project → Compare a restored source against the original

**unconfirmed** · Source changed or checksum failed → Reject the package

## Insert only reviewed text into the intended note · Project contributor

**dictate** · A person wants to speak a draft

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Dictation"]
  n0 --> n1
  n2["Poggle · Context"]
  n1 --> n2
  n2 --> q{"What changed?"}
  q -->|"confirmed"| b0["Insert only reviewed text into the intended note"]
  q -->|"unconfirmed"| b1["Keep the original draft unchanged"]
~~~

**Interruption** · Recording stopped or allowance exhausted Keep the original draft unchanged Edit by hand or try a fresh recording with permission

**Proof** · The person saved the intended text for the chosen audience

**confirmed** · The person saved the intended text for the chosen audience → Insert only reviewed text into the intended note

**unconfirmed** · Recording stopped or allowance exhausted → Keep the original draft unchanged

## Authorize only the current inputs and bounded starts · Project lead

**repeat** · A reviewed procedure needs to run repeatedly

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Workflow approval"]
  n2 --> n3
  n4["Poggle · Workflow run"]
  n3 --> n4
  n5["Poggle · Dispatch"]
  n4 --> n5
  n6["Poggle · Session"]
  n5 --> n6
  n6 --> q{"What changed?"}
  q -->|"confirmed"| b0["Authorize only the current inputs and bounded starts"]
  q -->|"unconfirmed"| b1["Stop outdated work and check the skipped count"]
~~~

**Interruption** · Inputs change or an interval is missed Stop outdated work and check the skipped count Save a new revision after inspecting the exact changed input

**Proof** · One occurrence creates one complete set of tasks under the reviewed revision

**confirmed** · One occurrence creates one complete set of tasks under the reviewed revision → Authorize only the current inputs and bounded starts

**unconfirmed** · Inputs change or an interval is missed → Stop outdated work and check the skipped count

**Admetos** · organization hint and internal workflow path in a single-use authorization exchange → workflow selection in the authenticated project. Keep the definition inactive while membership is unresolved

## Report current acceptance, automated checks and independent decisions separately · Executor host

**join** · All approved workflow tasks should be complete

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Project"]
  n0 --> n1
  n2["Poggle · Workflow run"]
  n1 --> n2
  n3["Poggle · Session"]
  n2 --> n3
  n4["Poggle · Evaluation"]
  n3 --> n4
  n5["Poggle · Decision"]
  n4 --> n5
  n6["Poggle · Run evidence"]
  n5 --> n6
  n6 --> q{"What changed?"}
  q -->|"confirmed"| b0["Report current acceptance, automated checks and independent decisions separately"]
  q -->|"unconfirmed"| b1["Withhold completion and surface the unresolved step"]
~~~

**Interruption** · A branch fails, a decision expires or a source changes Withhold completion and surface the unresolved step Authorize correction, recheck matching receipts and read current state

**Proof** · Signed inputs match every earlier result and the closing read of the graph

**confirmed** · Signed inputs match every earlier result and the closing read of the graph → Report current acceptance, automated checks and independent decisions separately

**unconfirmed** · A branch fails, a decision expires or a source changes → Withhold completion and surface the unresolved step

## Submit a reproducible answer supported by a fresh, scoped observation · Verifier

**attest** · An answer depends on real state in another record

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Effect approval"]
  n2 --> n3
  n4["Poggle · Session"]
  n3 --> n4
  n5["Poggle · Signed observation"]
  n4 --> n5
  n6["Poggle · Standard"]
  n5 --> n6
  n7["Poggle · Evaluation"]
  n6 --> n7
  n8["Poggle · Decision"]
  n7 --> n8
  n8 --> q{"What changed?"}
  q -->|"confirmed"| b0["Submit a reproducible answer supported by a fresh, scoped observation"]
  q -->|"unconfirmed"| b1["Collect the actual source response before relying on the answer"]
~~~

**Interruption** · The service is unavailable or denies the claim Collect the actual source response before relying on the answer Check the approved source again under the same assignment if still active

**Proof** · Check the signed observation and run, including the approved condition digest and final judgment

**confirmed** · Check the signed observation and run, including the approved condition digest and final judgment → Submit a reproducible answer supported by a fresh, scoped observation

**unconfirmed** · The service is unavailable or denies the claim → Collect the actual source response before relying on the answer

**Admetos** · one scoped graph read only for an installed project expectation → condition result and source time available to the verifier. Use unknown until source-owner confirmation arrives

## Deliver new events in sequence and reconcile confirmed IDs with the recipient · Project operator

**notify** · A receiver needs approved project updates

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Preferences"]
  n1 --> n2
  n3["Poggle · Project subscription"]
  n2 --> n3
  n4["Poggle · Runner"]
  n3 --> n4
  n5["Poggle · Ordered receipts"]
  n4 --> n5
  n6["Poggle · Activity"]
  n5 --> n6
  n7["Poggle · Monitoring"]
  n6 --> n7
  n7 --> q{"What changed?"}
  q -->|"confirmed"| b0["Deliver new events in sequence and reconcile confirmed IDs with the recipient"]
  q -->|"unconfirmed"| b1["Pause publication and preserve the batch"]
~~~

**Interruption** · A response is lost, permission is revoked or the recipient sends a mismatch Pause publication and preserve the batch Inspect the recipient ledger, restore authorization and resume with the same event IDs

**Proof** · A durable receiver commit matches the receipt chain and the resulting cursor

**confirmed** · A durable receiver commit matches the receipt chain and the resulting cursor → Deliver new events in sequence and reconcile confirmed IDs with the recipient

**unconfirmed** · A response is lost, permission is revoked or the recipient sends a mismatch → Pause publication and preserve the batch

**Admetos** · organization and the approved permission of the registered Poggle application → subscription selection for the confirmed project. Leave publication off until product registration and installation are active

## Complete bounded operations while leaving any judgment to the authorized reviewer · Project owner

**calculate** · A periodic close requires a checked ledger without a connected runner

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Preferences"]
  n1 --> n2
  n3["Poggle · Project"]
  n2 --> n3
  n4["Poggle · Workflow approval"]
  n3 --> n4
  n5["Poggle · Built-in calculation"]
  n4 --> n5
  n6["Poggle · Workflow run"]
  n5 --> n6
  n7["Poggle · Dispatch"]
  n6 --> n7
  n8["Poggle · Shared target"]
  n7 --> n8
  n9["Poggle · Unattended execution"]
  n8 --> n9
  n10["Poggle · Standard"]
  n9 --> n10
  n11["Poggle · Evaluation"]
  n10 --> n11
  n12["Poggle · Decision"]
  n11 --> n12
  n12 --> q{"What changed?"}
  q -->|"confirmed"| b0["Complete bounded operations while leaving any judgment to the authorized reviewer"]
  q -->|"unconfirmed"| b1["Discard partial work, keep confirmed receipts and show why the step is waiting"]
~~~

**Interruption** · An invalid row or an unavailable resource prevents the operation Discard partial work, keep confirmed receipts and show why the step is waiting Resume after a reservation clears or use a fresh approved revision for corrected data

**Proof** · An authorized run binds each accepted result to its sources, daily allowance and actual check

**confirmed** · An authorized run binds each accepted result to its sources, daily allowance and actual check → Complete bounded operations while leaving any judgment to the authorized reviewer

**unconfirmed** · An invalid row or an unavailable resource prevents the operation → Discard partial work, keep confirmed receipts and show why the step is waiting

**Admetos** · the current organization and owner permission for this workspace → project workflow and policy after Admetos confirmation. Keep the executor disabled until an authorized reviewer can approve limits

## Compare signed results with their pinned inputs and distinguish an exact replay from independent confirmation · Independent reviewer

**replay** · A completed workflow must be checked against its original definition

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Workflow approval"]
  n2 --> n3
  n4["Poggle · Built-in calculation"]
  n3 --> n4
  n5["Poggle · Workflow run"]
  n4 --> n5
  n6["Poggle · Evaluation"]
  n5 --> n6
  n7["Poggle · Run evidence"]
  n6 --> n7
  n8["Poggle · Recalculation"]
  n7 --> n8
  n9["Poggle · Decision"]
  n8 --> n9
  n9 --> q{"What changed?"}
  q -->|"confirmed"| b0["Compare signed results with their pinned inputs and distinguish an exact replay from independent confirmation"]
  q -->|"unconfirmed"| b1["Keep the decision on hold and show which evidence needs review"]
~~~

**Interruption** · An input changes, the receipt expires or the independent check disagrees Keep the decision on hold and show which evidence needs review Fetch current receipts. For disagreement use independent verification and a separate decision.

**Proof** · Every signature, rule, input revision and output matches and the last read confirms current acceptance

**confirmed** · Every signature, rule, input revision and output matches and the last read confirms current acceptance → Compare signed results with their pinned inputs and distinguish an exact replay from independent confirmation

**unconfirmed** · An input changes, the receipt expires or the independent check disagrees → Keep the decision on hold and show which evidence needs review

**Admetos** · a read-only project grant or a distinct independently sponsored reproduction grant → scoped evidence inspection or blind assignment. Keep the evidence on hold when a separate reviewer cannot be established

## Know which account executed each authorized command without bypassing a hold · Team operator

**gateway** · A runner must work on an installed project under team policy

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Product handoff"]
  n2 --> n3
  n4["Poggle · Product map"]
  n3 --> n4
  n5["Poggle · Runner connection"]
  n4 --> n5
  n6["Poggle · Scoped read batch"]
  n5 --> n6
  n7["Poggle · Dispatch"]
  n6 --> n7
  n8["Poggle · Session"]
  n7 --> n8
  n9["Poggle · Team approval status"]
  n8 --> n9
  n10["Poggle · Evaluation"]
  n9 --> n10
  n11["Poggle · Decision"]
  n10 --> n11
  n11 --> q{"What changed?"}
  q -->|"confirmed"| b0["Know which account executed each authorized command without bypassing a hold"]
  q -->|"unconfirmed"| b1["Stop the affected assignment. Keep all unrelated decisions. Do not try a different route."]
~~~

**Interruption** · Approval is pending, the project changed, or a submitted report lacks an answer Stop the affected assignment. Keep all unrelated decisions. Do not try a different route. Read approval state without running the call and reconcile the receipt with the original team principal before allowing continuation.

**Proof** · One authorized subject matches the project. Each report has a corresponding key and decision. An approved call remains held until explicitly executed.

**confirmed** · One authorized subject matches the project. Each report has a corresponding key and decision. An approved call remains held until explicitly executed. → Know which account executed each authorized command without bypassing a hold

**unconfirmed** · Approval is pending, the project changed, or a submitted report lacks an answer → Stop the affected assignment. Keep all unrelated decisions. Do not try a different route.

**Admetos** · team address, approved installation and subject-bound grant → pinned Poggle connection after authentication and authorization. Hold at the operator until the installation and principal can be verified.

## Resume eligible work and distinguish confirmed outputs from operator holds · Fleet operator

**fleet** · A project needs bounded parallel work across a restart

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Runner connection"]
  n2 --> n3
  n4["Poggle · Preferences"]
  n3 --> n4
  n5["Poggle · Standard"]
  n4 --> n5
  n6["Poggle · Dispatch"]
  n5 --> n6
  n7["Poggle · Bounded fleet profile"]
  n6 --> n7
  n8["Poggle · Session"]
  n7 --> n8
  n9["Poggle · Team approval status"]
  n8 --> n9
  n10["Poggle · Scoped read batch"]
  n9 --> n10
  n11["Poggle · Durable assignment journal"]
  n10 --> n11
  n12["Poggle · Evaluation"]
  n11 --> n12
  n13["Poggle · Decision"]
  n12 --> n13
  n14["Poggle · Recovered evidence"]
  n13 --> n14
  n14 --> q{"What changed?"}
  q -->|"confirmed"| b0["Resume eligible work and distinguish confirmed outputs from operator holds"]
  q -->|"unconfirmed"| b1["Stop new claims. Preserve active keys and any approval handle, drain independent replies and record outstanding work."]
~~~

**Interruption** · A lease expires, a claim or report loses its reply, or the executor exits with incomplete work Stop new claims. Preserve active keys and any approval handle, drain independent replies and record outstanding work. Read the original receipt. Check the live assignment before running. Require an authorized checkpoint handler or a reviewed end to an unresolved request.

**Proof** · One durable request maps to each assignment. Each submission has a verified result and its own current decision.

**confirmed** · One durable request maps to each assignment. Each submission has a verified result and its own current decision. → Resume eligible work and distinguish confirmed outputs from operator holds

**unconfirmed** · A lease expires, a claim or report loses its reply, or the executor exits with incomplete work → Stop new claims. Preserve active keys and any approval handle, drain independent replies and record outstanding work.

**Admetos** · approved scope, route and project grant → the pinned fleet host after identity checks. Hold while the grant, installation or consent is unavailable.

## Report which tasks are affected and whether the expected chain still holds · Delivery reviewer

**trace** · A source revision or accepted delivery needs a fresh check

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Work graph"]
  n2 --> n3
  n4["Poggle · Dependency trace"]
  n3 --> n4
  n5["Poggle · Standard"]
  n4 --> n5
  n6["Poggle · Evaluation"]
  n5 --> n6
  n7["Poggle · Decision"]
  n6 --> n7
  n8["Poggle · Signed prerequisite check"]
  n7 --> n8
  n8 --> q{"What changed?"}
  q -->|"confirmed"| b0["Report which tasks are affected and whether the expected chain still holds"]
  q -->|"unconfirmed"| b1["Withhold verification and preserve the earlier record as historical."]
~~~

**Interruption** · A source changes, a frontier is cut short or a required record cannot be confirmed Withhold verification and preserve the earlier record as historical. Reopen the current graph and repeat the check with the latest authorized grant and the expected delivery.

**Proof** · Signed decisions connect the expected result to all prerequisites at the checked project cursor.

**confirmed** · Signed decisions connect the expected result to all prerequisites at the checked project cursor. → Report which tasks are affected and whether the expected chain still holds

**unconfirmed** · A source changes, a frontier is cut short or a required record cannot be confirmed → Withhold verification and preserve the earlier record as historical.

**Admetos** · workspace and current project permission → the selected trace under its current scope. Stop before reading any tasks.

## Confirm the scoped projection and identify unfinished work · Graph operator

**projected** · A project projection is needed for structural analysis

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Project"]
  n0 --> n1
  n2["Poggle · Work graph"]
  n1 --> n2
  n3["Poggle · Dependency trace"]
  n2 --> n3
  n4["Poggle · Graph projection review"]
  n3 --> n4
  n4 --> q{"What changed?"}
  q -->|"confirmed"| b0["Confirm the scoped projection and identify unfinished work"]
  q -->|"unconfirmed"| b1["Hold analysis. Preserve the source ledger and any external history."]
~~~

**Interruption** · The graph source changes or the readback fails Hold analysis. Preserve the source ledger and any external history. Refresh the source and verify the projection after the database operator reconciles it.

**Proof** · All active graph facts match a live authorized snapshot. The analysis lists its scope and any truncation.

**confirmed** · All active graph facts match a live authorized snapshot. The analysis lists its scope and any truncation. → Confirm the scoped projection and identify unfinished work

**unconfirmed** · The graph source changes or the readback fails → Hold analysis. Preserve the source ledger and any external history.

## Compare the approved record and attach the independent observation to the correct assignment · Verification host

**compare** · A handoff depends on a record held by another product

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Admetos object"]
  n2 --> n3
  n4["Poggle · Reviewed source plan"]
  n3 --> n4
  n5["Poggle · Runner connection"]
  n4 --> n5
  n6["Poggle · Product and graph comparison"]
  n5 --> n6
  n7["Poggle · Effect approval"]
  n6 --> n7
  n8["Poggle · Session"]
  n7 --> n8
  n9["Poggle · Signed observation"]
  n8 --> n9
  n10["Poggle · Evaluation"]
  n9 --> n10
  n11["Poggle · Decision"]
  n10 --> n11
  n11 --> q{"What changed?"}
  q -->|"confirmed"| b0["Compare the approved record and attach the independent observation to the correct assignment"]
  q -->|"unconfirmed"| b1["Hold the handoff without issuing a completion. Preserve the reviewed file and reason code."]
~~~

**Interruption** · The record is stale, access changes, the gateway declines a read or the graph disagrees with the product Hold the handoff without issuing a completion. Preserve the reviewed file and reason code. Recheck the original authority, tool declaration and source age. Start a fresh comparison within budget.

**Proof** · The selected checks agree and the approved Poggle rule produces an unexpired signed observation for this assignment.

**confirmed** · The selected checks agree and the approved Poggle rule produces an unexpired signed observation for this assignment. → Compare the approved record and attach the independent observation to the correct assignment

**unconfirmed** · The record is stale, access changes, the gateway declines a read or the graph disagrees with the product → Hold the handoff without issuing a completion. Preserve the reviewed file and reason code.

**Admetos** · authorized organization and team principal → the approved project comparison. Stop without contacting the target.

## Complete one reviewed read and preserve its actual outcome · Responsible operator

**oneread** · A host needs human permission to read one field set

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Project"]
  n0 --> n1
  n2["Poggle · Admetos object"]
  n1 --> n2
  n3["Poggle · Reviewed source plan"]
  n2 --> n3
  n4["Poggle · Runner connection"]
  n3 --> n4
  n5["Poggle · Session"]
  n4 --> n5
  n6["Poggle · Runner"]
  n5 --> n6
  n7["Poggle · Control"]
  n6 --> n7
  n8["Poggle · Tool call"]
  n7 --> n8
  n9["Poggle · One supervised read"]
  n8 --> n9
  n10["Poggle · Activity"]
  n9 --> n10
  n10 --> q{"What changed?"}
  q -->|"confirmed"| b0["Complete one reviewed read and preserve its actual outcome"]
  q -->|"unconfirmed"| b1["Stop and reconcile the original tool call before any new attempt."]
~~~

**Interruption** · Approval was edited, expired or already taken, or the result was lost Stop and reconcile the original tool call before any new attempt. Review the pinned intent with the approver and inspect the existing receipt or interrupted state.

**Proof** · A matching single-use authorization issued the selected read and recorded its outcome without claiming a provider change.

**confirmed** · A matching single-use authorization issued the selected read and recorded its outcome without claiming a provider change. → Complete one reviewed read and preserve its actual outcome

**unconfirmed** · Approval was edited, expired or already taken, or the result was lost → Stop and reconcile the original tool call before any new attempt.

## Review the breach and distinguish a measured recovery from a human resolution · Workspace administrator

**triage** · A service objective or quality condition needs a responsible person

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Preferences"]
  n1 --> n2
  n3["Poggle · Activity"]
  n2 --> n3
  n4["Poggle · Monitoring"]
  n3 --> n4
  n5["Poggle · Workspace alert rules"]
  n4 --> n5
  n6["Poggle · Incident timeline"]
  n5 --> n6
  n7["Poggle · Recovery"]
  n6 --> n7
  n7 --> q{"What changed?"}
  q -->|"confirmed"| b0["Review the breach and distinguish a measured recovery from a human resolution"]
  q -->|"unconfirmed"| b1["Keep the incident open and the work decision unchanged. A disabled rule is recorded separately."]
~~~

**Interruption** · Too few eligible samples, a late receipt or an incident updated by someone else Keep the incident open and the work decision unchanged. A disabled rule is recorded separately. Check the authorized timeline again. Compare current measurements, confirm the work or wait for consecutive healthy minutes.

**Proof** · The timeline identifies the rule and terminal evidence. Admetos acknowledges numeric transitions without a project payload.

**confirmed** · The timeline identifies the rule and terminal evidence. Admetos acknowledges numeric transitions without a project payload. → Review the breach and distinguish a measured recovery from a human resolution

**unconfirmed** · Too few eligible samples, a late receipt or an incident updated by someone else → Keep the incident open and the work decision unchanged. A disabled rule is recorded separately.

**Admetos** · active workspace and administrator membership → the incident in the authorized workspace. Require sign-in again. Never show private incident details.

## Confirm the project grant and perform an independent runner check · Workspace administrator

**enroll** · A project needs a new human or autonomous executor

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Preferences"]
  n1 --> n2
  n3["Poggle · Service access"]
  n2 --> n3
  n4["Poggle · Project"]
  n3 --> n4
  n5["Poggle · Product handoff"]
  n4 --> n5
  n6["Poggle · Runner connection"]
  n5 --> n6
  n6 --> q{"What changed?"}
  q -->|"confirmed"| b0["Confirm the project grant and perform an independent runner check"]
  q -->|"unconfirmed"| b1["Keep the executor idle until the right operator or project administrator resolves the missing requirement."]
~~~

**Interruption** · Missing work permission, changed approvals or stale team metadata Keep the executor idle until the right operator or project administrator resolves the missing requirement. Refresh Service access and run doctor under the intended identity before a limited first assignment.

**Proof** · A current report identifies the relevant permissions. The host then matches the project, intended identity, expiry, work permission and key fingerprint.

**confirmed** · A current report identifies the relevant permissions. The host then matches the project, intended identity, expiry, work permission and key fingerprint. → Confirm the project grant and perform an independent runner check

**unconfirmed** · Missing work permission, changed approvals or stale team metadata → Keep the executor idle until the right operator or project administrator resolves the missing requirement.

**Admetos** · signed-in manager and selected organization → the selected project and runner path in Service access. Require a matching manager sign-in before loading any report.

## Confirm one service scope without accessing the destination · Workspace administrator

**checkscope** · A project expects a source observation or verification delivery through Admetos

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Preferences"]
  n1 --> n2
  n3["Poggle · Service access"]
  n2 --> n3
  n4["Poggle · Events authorization"]
  n3 --> n4
  n4 --> q{"What changed?"}
  q -->|"confirmed"| b0["Confirm one service scope without accessing the destination"]
  q -->|"unconfirmed"| b1["Keep the source or destination unconfirmed. Do not send a test record or substitute the other scope."]
~~~

**Interruption** · The installation was withdrawn, Accounts declined the scope or the service identity is absent Keep the source or destination unconfirmed. Do not send a test record or substitute the other scope. Review registration and installation. Test the selected scope again and inspect a real result separately.

**Proof** · The private service reports fresh authorization for the selected scope alone. A subsequent source check or receipt establishes the actual outcome.

**confirmed** · The private service reports fresh authorization for the selected scope alone. A subsequent source check or receipt establishes the actual outcome. → Confirm one service scope without accessing the destination

**unconfirmed** · The installation was withdrawn, Accounts declined the scope or the service identity is absent → Keep the source or destination unconfirmed. Do not send a test record or substitute the other scope.

**Admetos** · signed-in manager and selected organization → the selected Events scope in Service access before a fresh test. Require a matching manager sign-in before loading any report.

## Save the approved evidence and verify the delivered copy · Project reviewer

**capture** · A receiving team needs a private handoff for one accepted task

~~~mermaid
flowchart TD
  n0["Poggle · Access control"]
  n1["Poggle · Project"]
  n0 --> n1
  n2["Poggle · Evaluation"]
  n1 --> n2
  n3["Poggle · Decision"]
  n2 --> n3
  n4["Poggle · Result archive"]
  n3 --> n4
  n5["Poggle · Historical verification"]
  n4 --> n5
  n5 --> q{"What changed?"}
  q -->|"confirmed"| b0["Save the approved evidence and verify the delivered copy"]
  q -->|"unconfirmed"| b1["Discard all partial reads. Preserve any existing file."]
~~~

**Interruption** · Export was interrupted or a dependency changed during collection Discard all partial reads. Preserve any existing file. Review the current root, restart at a new cursor and verify the complete copy.

**Proof** · The file verifies against the intended run and independent key with the complete graph and requested output.

**confirmed** · The file verifies against the intended run and independent key with the complete graph and requested output. → Save the approved evidence and verify the delivered copy

**unconfirmed** · Export was interrupted or a dependency changed during collection → Discard all partial reads. Preserve any existing file.

## Decide whether the same work is still accepted · Release reviewer

**revisit** · A previously archived result is proposed for current use

~~~mermaid
flowchart TD
  n0["Poggle · Historical verification"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Work graph"]
  n2 --> n3
  n4["Poggle · Dependency trace"]
  n3 --> n4
  n5["Poggle · Evaluation"]
  n4 --> n5
  n6["Poggle · Decision"]
  n5 --> n6
  n7["Poggle · Signed prerequisite check"]
  n6 --> n7
  n8["Poggle · Live comparison"]
  n7 --> n8
  n8 --> q{"What changed?"}
  q -->|"confirmed"| b0["Decide whether the same work is still accepted"]
  q -->|"unconfirmed"| b1["Keep only the historical finding. Hold any release and resolve the missing requirement."]
~~~

**Interruption** · An input, review, signing key or access path changed, or the host is offline Keep only the historical finding. Hold any release and resolve the missing requirement. Confirm the latest source state and authority, then compare the current accepted run again.

**Proof** · The unexpired signed live chain matches the bounded historical chain at the selected root. Separate release permission is still required.

**confirmed** · The unexpired signed live chain matches the bounded historical chain at the selected root. Separate release permission is still required. → Decide whether the same work is still accepted

**unconfirmed** · An input, review, signing key or access path changed, or the host is offline → Keep only the historical finding. Hold any release and resolve the missing requirement.

## Reproduce the grade and confirm the current decision. · Reviewer or verification agent

**score** · A task has a submitted result and an approved rubric.

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Standard"]
  n2 --> n3
  n4["Poggle · Evidence rubric"]
  n3 --> n4
  n5["Poggle · Evaluation"]
  n4 --> n5
  n6["Poggle · Recompute the score"]
  n5 --> n6
  n7["Poggle · Decision"]
  n6 --> n7
  n7 --> q{"What changed?"}
  q -->|"confirmed"| b0["Reproduce the grade and confirm the current decision."]
  q -->|"unconfirmed"| b1["Keep dependent work on hold. Keep full text on the verification host."]
~~~

**Interruption** · An input changed, a required check failed, a judgment is unresolved or the decision is pending. Keep dependent work on hold. Keep full text on the verification host. Read the current task. Resolve the failed criterion or missing evidence, then verify the new run with approved pins.

**Proof** · The whole standard digest, pinned sources, grade, citations and current signed decision agree. Require acceptance before use.

**confirmed** · The whole standard digest, pinned sources, grade, citations and current signed decision agree. Require acceptance before use. → Reproduce the grade and confirm the current decision.

**unconfirmed** · An input changed, a required check failed, a judgment is unresolved or the decision is pending. → Keep dependent work on hold. Keep full text on the verification host.

**Admetos** · an approved workspace and project with a read-only review grant → the selected task and signed verification record. Hold the review until project access and the independent key pin are confirmed.

## Use reviewed citations and a current signed decision in downstream work. · Project lead and independent reviewer

**selectevidence** · A project needs direct quotations supporting a fixed question.

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Preferences"]
  n1 --> n2
  n3["Poggle · Project"]
  n2 --> n3
  n4["Poggle · Standard"]
  n3 --> n4
  n5["Poggle · Workflow approval"]
  n4 --> n5
  n6["Poggle · Approve hosted reading"]
  n5 --> n6
  n7["Poggle · Workflow run"]
  n6 --> n7
  n8["Poggle · Dispatch"]
  n7 --> n8
  n9["Poggle · Shared target"]
  n8 --> n9
  n10["Poggle · Select supporting lines"]
  n9 --> n10
  n11["Poggle · Evaluation"]
  n10 --> n11
  n12["Poggle · Check quotations in context"]
  n11 --> n12
  n13["Poggle · Decision"]
  n12 --> n13
  n13 --> q{"What changed?"}
  q -->|"confirmed"| b0["Use reviewed citations and a current signed decision in downstream work."]
  q -->|"unconfirmed"| b1["Hold downstream work. Settle the reservation and inspect the source context and monitoring window."]
~~~

**Interruption** · The model selected nothing, a source changed, approval ended, the provider did not finish, or a reviewer rejected the answer. Hold downstream work. Settle the reservation and inspect the source context and monitoring window. Review the question, sources and costs. Authorize another attempt only for unchanged, approved inputs. Publish and approve a new revision for any changes.

**Proof** · The host confirms the approved revision, input hashes, output digest, quoted lines and current independent acceptance.

**confirmed** · The host confirms the approved revision, input hashes, output digest, quoted lines and current independent acceptance. → Use reviewed citations and a current signed decision in downstream work.

**unconfirmed** · The model selected nothing, a source changed, approval ended, the provider did not finish, or a reviewer rejected the answer. → Hold downstream work. Settle the reservation and inspect the source context and monitoring window.

**Admetos** · a signed-in project owner or administrator and a different authorized reviewer → the selected project and workflow. Keep hosted reading disabled without verified access.

## Check the staffing assumptions, use them for a manual launch and verify the saved schedule. · Project lead or authorized planning host

**capacity** · A team needs to know whether an approved run can finish before a deadline.

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Workflow approval"]
  n2 --> n3
  n4["Poggle · Check the first pass"]
  n3 --> n4
  n5["Poggle · Start against the checked schedule"]
  n4 --> n5
  n6["Poggle · Workflow run"]
  n5 --> n6
  n7["Poggle · Verify the launch record"]
  n6 --> n7
  n7 --> q{"What changed?"}
  q -->|"confirmed"| b0["Check the staffing assumptions, use them for a manual launch and verify the saved schedule."]
  q -->|"unconfirmed"| b1["Keep the launch on hold. Do not drop the check or count a plan as completed work."]
~~~

**Interruption** · A reviewer is unavailable, the snapshot expires, policy changes or the schedule cannot be verified. Keep the launch on hold. Do not drop the check or count a plan as completed work. Reconcile any prior occurrence. Inspect current limits and check a revised scenario. Confirm availability and independent sponsors.

**Proof** · The pinned workflow, historical check and workspace signature agree with an independently validated placement.

**confirmed** · The pinned workflow, historical check and workspace signature agree with an independently validated placement. → Check the staffing assumptions, use them for a manual launch and verify the saved schedule.

**unconfirmed** · A reviewer is unavailable, the snapshot expires, policy changes or the schedule cannot be verified. → Keep the launch on hold. Do not drop the check or count a plan as completed work.

**Admetos** · a signed-in workspace member or an authorized project host → the selected project and workflow revision. Keep the launch on hold until the required authorization is confirmed.

## Confirm the intended identity and route before a limited assignment. · Workspace administrator and runner operator

**confirmrunner** · An authorized project needs a new runner on one deployed connection.

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Preferences"]
  n1 --> n2
  n3["Poggle · Service access"]
  n2 --> n3
  n4["Poggle · Project"]
  n3 --> n4
  n5["Poggle · Product handoff"]
  n4 --> n5
  n6["Poggle · Runner connection"]
  n5 --> n6
  n7["Poggle · Prepare a connection check"]
  n6 --> n7
  n8["Poggle · Check the deployed runner"]
  n7 --> n8
  n9["Poggle · Review the signed observation"]
  n8 --> n9
  n9 --> q{"What changed?"}
  q -->|"confirmed"| b0["Confirm the intended identity and route before a limited assignment."]
  q -->|"unconfirmed"| b1["Keep work on hold. Never forward a token, switch routes or count the receipt as approval."]
~~~

**Interruption** · The grant changes, the deployment moves, the proof is altered or the challenge expires. Keep work on hold. Never forward a token, switch routes or count the receipt as approval. Review the active authority, project, key and release with the operator. Restart the check on the selected route.

**Proof** · The configured runner and administrator independently verify one fresh, scoped read and the administrator rechecks the grant.

**confirmed** · The configured runner and administrator independently verify one fresh, scoped read and the administrator rechecks the grant. → Confirm the intended identity and route before a limited assignment.

**unconfirmed** · The grant changes, the deployment moves, the proof is altered or the challenge expires. → Keep work on hold. Never forward a token, switch routes or count the receipt as approval.

**Admetos** · the signed-in manager and assigned project host → the original request in Service access. Require a fresh authorization and stop dispatch on uncertainty.

## Confirm agreement for the observed minutes and record the coverage limits. · Workspace administrator and evidence reviewer

**reconcile** · An incident or cost review depends on stored Admetos telemetry.

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Preferences"]
  n1 --> n2
  n3["Poggle · Activity"]
  n2 --> n3
  n4["Poggle · Monitoring"]
  n3 --> n4
  n5["Poggle · Check a closed period"]
  n4 --> n5
  n6["Poggle · Save the checked report"]
  n5 --> n6
  n7["Poggle · Verify the period offline"]
  n6 --> n7
  n7 --> q{"What changed?"}
  q -->|"confirmed"| b0["Confirm agreement for the observed minutes and record the coverage limits."]
  q -->|"unconfirmed"| b1["Withhold the decision. Preserve the original period and records privately."]
~~~

**Interruption** · A delivery is outstanding, history is incomplete, the stores disagree or the key or time differs. Withhold the decision. Preserve the original period and records privately. Read the queue and refresh. Check persistent differences with the Admetos operator, then verify a new report against approved inputs.

**Proof** · A signed comparison matches the trusted key and selected period. All observed minutes match. The reviewer checks unobserved time independently.

**confirmed** · A signed comparison matches the trusted key and selected period. All observed minutes match. The reviewer checks unobserved time independently. → Confirm agreement for the observed minutes and record the coverage limits.

**unconfirmed** · A delivery is outstanding, history is incomplete, the stores disagree or the key or time differs. → Withhold the decision. Preserve the original period and records privately.

**Admetos** · current workspace and manager membership → the authorized Monitoring view. Require a fresh sign-in before loading any history.

## Report whether the approved observations agree with current records. · Supervisor and authorized runner

**reviewplan** · A project relies on several product records.

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Admetos object"]
  n2 --> n3
  n4["Poggle · Reviewed source plan"]
  n3 --> n4
  n5["Poggle · Check the approved file"]
  n4 --> n5
  n6["Poggle · Runner connection"]
  n5 --> n6
  n7["Poggle · Check all installed definitions"]
  n6 --> n7
  n8["Poggle · Product and graph comparison"]
  n7 --> n8
  n9["Poggle · Report the comparisons"]
  n8 --> n9
  n9 --> q{"What changed?"}
  q -->|"confirmed"| b0["Report whether the approved observations agree with current records."]
  q -->|"unconfirmed"| b1["Keep the dependent work on hold. Do not change the expected values or increase the limit."]
~~~

**Interruption** · The read cap is too low, a definition changed, a page was interrupted or a field differs. Keep the dependent work on hold. Do not change the expected values or increase the limit. Review changed inputs, wait out limits and run the reviewed plan again. Use separate signed evidence where required.

**Proof** · The fingerprints match, the active project and definitions are confirmed and each expected field matches.

**confirmed** · The fingerprints match, the active project and definitions are confirmed and each expected field matches. → Report whether the approved observations agree with current records.

**unconfirmed** · The read cap is too low, a definition changed, a page was interrupted or a field differs. → Keep the dependent work on hold. Do not change the expected values or increase the limit.

**Admetos** · authorized workspace and team principal → the approved record plan. Stop before any product read.

## Confirm the approved profile and current matches before dispatch. · Supervisor and assigned runner

**mixfleet** · The next batch requires more than one skill.

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Runner connection"]
  n2 --> n3
  n4["Poggle · Preferences"]
  n3 --> n4
  n5["Poggle · Standard"]
  n4 --> n5
  n6["Poggle · Dispatch"]
  n5 --> n6
  n7["Poggle · Bounded fleet profile"]
  n6 --> n7
  n8["Poggle · Test the skill mix"]
  n7 --> n8
  n9["Poggle · Verify the approved profile"]
  n8 --> n9
  n10["Poggle · Check the first batch"]
  n9 --> n10
  n10 --> q{"What changed?"}
  q -->|"confirmed"| b0["Confirm the approved profile and current matches before dispatch."]
  q -->|"unconfirmed"| b1["Preserve live leases. Do not treat a preview as a reservation."]
~~~

**Interruption** · A shared backup cannot cover every job, an approval changed or too few slots match. Preserve live leases. Do not treat a preview as a reservation. Review any new profile independently and repeat both checks on the authorized host.

**Proof** · The profile fingerprint, grant and standard agree. The required skills fit and the preview matches the planned first batch.

**confirmed** · The profile fingerprint, grant and standard agree. The required skills fit and the preview matches the planned first batch. → Confirm the approved profile and current matches before dispatch.

**unconfirmed** · A shared backup cannot cover every job, an approval changed or too few slots match. → Preserve live leases. Do not treat a preview as a reservation.

**Admetos** · project grant, team and signed-in supervisor → the assigned host and approved profile. Hold during any change in access or consent.

## Establish the approved service and confirm the workspace choice before assigning a runner. · Workspace manager and Admetos operator

**registration** · A shared service is missing or its declaration changed.

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Preferences"]
  n1 --> n2
  n3["Poggle · Service access"]
  n2 --> n3
  n4["Poggle · Check the service declaration"]
  n3 --> n4
  n5["Admetos · Review Poggle in Accounts"]
  n4 --> n5
  n6["Poggle · Project"]
  n5 --> n6
  n7["Poggle · Check the selected workspace"]
  n6 --> n7
  n7 --> q{"What changed?"}
  q -->|"confirmed"| b0["Establish the approved service and confirm the workspace choice before assigning a runner."]
  q -->|"unconfirmed"| b1["Keep browser sign-in intact. Do not send work to an unconfirmed gateway."]
~~~

**Interruption** · The operator, deployment, registration, installation or tool approval is unavailable or changed. Keep browser sign-in intact. Do not send work to an unconfirmed gateway. Compare a fresh release, finish operator review and open Service access in the exact workspace again.

**Proof** · The declaration matches, the service is current and the selected workspace separately approves the tools it needs.

**confirmed** · The declaration matches, the service is current and the selected workspace separately approves the tools it needs. → Establish the approved service and confirm the workspace choice before assigning a runner.

**unconfirmed** · The operator, deployment, registration, installation or tool approval is unavailable or changed. → Keep browser sign-in intact. Do not send work to an unconfirmed gateway.

**Admetos** · signed-in manager and selected organization → the workspace Service access page. Require fresh membership.

**Admetos** · the public product and reviewed declaration fingerprint → the current registration and installation status in Poggle. Stop for a platform operator. No direct access is granted.

## Check each commitment against the original assignment before advancing work. · Supervisor and project runner

**submitchecked** · A project fleet needs verified submissions with fewer network trips.

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Runner connection"]
  n2 --> n3
  n4["Poggle · Preferences"]
  n3 --> n4
  n5["Poggle · Standard"]
  n4 --> n5
  n6["Poggle · Dispatch"]
  n5 --> n6
  n7["Poggle · Bounded fleet profile"]
  n6 --> n7
  n8["Poggle · Review how evidence returns"]
  n7 --> n8
  n9["Poggle · Session"]
  n8 --> n9
  n10["Poggle · Team approval status"]
  n9 --> n10
  n11["Poggle · Scoped read batch"]
  n10 --> n11
  n12["Poggle · Durable assignment journal"]
  n11 --> n12
  n13["Poggle · Observe committed reports"]
  n12 --> n13
  n14["Poggle · Evaluation"]
  n13 --> n14
  n15["Poggle · Decision"]
  n14 --> n15
  n16["Poggle · Verify the complete result"]
  n15 --> n16
  n17["Poggle · Recovered evidence"]
  n16 --> n17
  n17 --> q{"What changed?"}
  q -->|"confirmed"| b0["Check each commitment against the original assignment before advancing work."]
  q -->|"unconfirmed"| b1["Keep the original receipt and journal. Release no dependent work on a pending result."]
~~~

**Interruption** · A response is lost, a key changes or the signed result needs review. Keep the original receipt and journal. Release no dependent work on a pending result. Reconcile by the original key and use a fresh signed read. Request independent review when needed.

**Proof** · The local artifact, approved inputs and pinned signing key match a current, accepted decision.

**confirmed** · The local artifact, approved inputs and pinned signing key match a current, accepted decision. → Check each commitment against the original assignment before advancing work.

**unconfirmed** · A response is lost, a key changes or the signed result needs review. → Keep the original receipt and journal. Release no dependent work on a pending result.

**Admetos** · approved project identity, host permissions and workspace → the project runner with its pinned evidence choice and original journal. Hold on a change of identity or grant. Never switch transport during recovery.

## Check every required result and report a bounded decision for the approved selection. · Project reviewer or approved runner

**deliveries** · Several accepted deliverables share prerequisites and require a single decision.

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Poggle · Project"]
  n1 --> n2
  n3["Poggle · Confirm the selection"]
  n2 --> n3
  n4["Poggle · Standard"]
  n3 --> n4
  n5["Poggle · Evaluation"]
  n4 --> n5
  n6["Poggle · Decision"]
  n5 --> n6
  n7["Poggle · Verify shared prerequisites"]
  n6 --> n7
  n8["Poggle · Compare a saved selection"]
  n7 --> n8
  n8 --> q{"What changed?"}
  q -->|"confirmed"| b0["Check every required result and report a bounded decision for the approved selection."]
  q -->|"unconfirmed"| b1["Keep the work on hold. Never narrow the list or change a rule to obtain a pass."]
~~~

**Interruption** · A signature, task, version, digest or page differs. Required evidence is missing or live access has ended. Keep the work on hold. Never narrow the list or change a rule to obtain a pass. Confirm the original selection, current permissions and missing evidence. Rerun from the first page and compare with saved history.

**Proof** · One project revision covers all selected results and prerequisites, every rule is satisfied and the live decision has not expired.

**confirmed** · One project revision covers all selected results and prerequisites, every rule is satisfied and the live decision has not expired. → Check every required result and report a bounded decision for the approved selection.

**unconfirmed** · A signature, task, version, digest or page differs. Required evidence is missing or live access has ended. → Keep the work on hold. Never narrow the list or change a rule to obtain a pass.

**Admetos** · selected organization, project and approved read access → the reviewer comparing one approved selection with current signed decisions. Keep the local history private. Require fresh authorization before comparing live.

## Decide which current activity and estimates can inform the workspace review. · Workspace owner or administrator

**workspacehealth** · An administrator needs recent Poggle outcomes in the Admetos product dashboard.

~~~mermaid
flowchart TD
  n0["Admetos · Admetos account"]
  n1["Poggle · Access control"]
  n0 --> n1
  n2["Admetos · Choose the workspace and period"]
  n1 --> n2
  n3["Poggle · Activity"]
  n2 --> n3
  n4["Poggle · Monitoring"]
  n3 --> n4
  n5["Poggle · Check a closed period"]
  n4 --> n5
  n6["Poggle · Check both receipt histories"]
  n5 --> n6
  n7["Poggle · Review the workspace totals"]
  n6 --> n7
  n7 --> q{"What changed?"}
  q -->|"confirmed"| b0["Decide which current activity and estimates can inform the workspace review."]
  q -->|"unconfirmed"| b1["Withhold totals. Never infer zero work, availability, billing or result quality from missing minutes."]
~~~

**Interruption** · The manager changed, the report expired or an observation is waiting, incomplete or inconsistent. Withhold totals. Never infer zero work, availability, billing or result quality from missing minutes. Refresh after a minute closes. Inspect Receipt comparison, preserve the affected period and confirm both services before using new totals.

**Proof** · A current manager sees the correct workspace and duration. Only totals for matched minutes appear. The end and coverage are checked before handoff.

**confirmed** · A current manager sees the correct workspace and duration. Only totals for matched minutes appear. The end and coverage are checked before handoff. → Decide which current activity and estimates can inform the workspace review.

**unconfirmed** · The manager changed, the report expired or an observation is waiting, incomplete or inconsistent. → Withhold totals. Never infer zero work, availability, billing or result quality from missing minutes.

**Admetos** · selected workspace and active manager membership → Admetos Products for the selected Poggle workspace and duration. Require fresh sign-in and manager authority.

**Admetos** · workspace selection and allowed duration only → Poggle Monitoring with the selected range and a new closed end. Keep missing figures unavailable. Verify the workspace before comparing again.

## A new team or client joins · Workspace owner

**identity** · govern, exit · 35 entries

Maintain correct identity, permissions, lifecycle and account services

~~~mermaid
flowchart TD
  a["A new team or client joins"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Fresh read shows the intended scope"]
  b -->|"Interrupted"| d["A former admin returns"]
  d --> e["Return to Accounts"]
  e --> b
~~~

## Delivery request · Coordinator

**delivery** · delegate, respond · 56 entries

Run authorized tools and inspect asynchronous execution

~~~mermaid
flowchart TD
  a["Delivery request"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Independent confirmation on this output"]
  b -->|"Interrupted"| d["Executor disappeared"]
  d --> e["Resume from the last committed observation"]
  e --> b
~~~

## Build or replay report · Product client

**proof** · grade, review, protect · 34 entries

Make conclusions repeatable and conditional on evidence

~~~mermaid
flowchart TD
  a["Build or replay report"] --> b{"Poggle"}
  b -->|"Confirmed"| c["The run points to the requested subject"]
  b -->|"Interrupted"| d["The service did not answer"]
  d --> e["Inspect the original revision and repeat its checks"]
  e --> b
~~~

## Delivery request · Coordinator

**relay** · delegate, resume, respond · 26 entries

Keep the exact working set through a transfer

~~~mermaid
flowchart TD
  a["Delivery request"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Independent confirmation on this output"]
  b -->|"Interrupted"| d["Executor disappeared"]
  d --> e["Request a new lease and read the brief"]
  e --> b
~~~

## New information · Writer

**context** · write, resume, exit · 64 entries

Keep, locate, share and recover authorized material

~~~mermaid
flowchart TD
  a["New information"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Read back the exact revision"]
  b -->|"Interrupted"| d["Another writer saved"]
  d --> e["Reopen the current source, then compare revisions"]
  e --> b
~~~

## A project needs multiple independent outputs · Coordinator

**product.work** · delegate, respond, witness, supervise, repeat, calculate, fleet, mixfleet, submitchecked, selectevidence, capacity · 14 entries

Locate projects and sessions by capability ID and inspect the current delivery boundary.

~~~mermaid
flowchart TD
  a["A project needs multiple independent outputs"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Current lease, exact input editions, passing checks and separate approval"]
  b -->|"Interrupted"| d["The old executor returns after a handoff"]
  d --> e["Compare the current lease and receipt, then continue only the affected branch"]
  e --> b
~~~

## New information · Writer

**product.sources** · write, resume, exit, retrieve, restore, dictate, trace, projected, compare · 12 entries

Locate notes and context by capability ID and inspect the current delivery boundary.

~~~mermaid
flowchart TD
  a["New information"] --> b{"Poggle"}
  b -->|"Confirmed"| c["A second identity sees the shared excerpt only"]
  b -->|"Interrupted"| d["A link is opened by a different person"]
  d --> e["Ask the owner for a scoped copy of the needed passage"]
  e --> b
~~~

## Proposed note changes · Note reviewer

**product.changes** · publish · 5 entries

Locate change review by capability ID and inspect the current delivery boundary.

~~~mermaid
flowchart TD
  a["Proposed note changes"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Quorum and checks apply to exact revisions"]
  b -->|"Interrupted"| d["Another writer changed one note"]
  d --> e["Compare all current revisions and re-propose"]
  e --> b
~~~

## A task has a submitted result and an approved rubric. · Reviewer or verification agent

**product.assurance** · score, review, witness, grade, submitchecked, operate, join, attest, replay, trace, projected, compare, capture, revisit, deliveries, selectevidence · 18 entries

Locate evidence and decisions by capability ID and inspect the current delivery boundary.

~~~mermaid
flowchart TD
  a["A task has a submitted result and an approved rubric."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The whole standard digest, pinned sources, grade, citations and current signed decision agree. Require acceptance before use."]
  b -->|"Interrupted"| d["An input changed, a required check failed, a judgment is unresolved or the decision is pending."]
  d --> e["Read the current task. Resolve the failed criterion or missing evidence, then verify the new run with approved pins."]
  e --> b
~~~

## A project needs multiple independent outputs · Coordinator

**product.agents** · delegate, discover, govern, supervise, repeat, join, notify, attest, calculate, replay, gateway, fleet, mixfleet, submitchecked, deliveries, compare, reviewplan, oneread, enroll · 18 entries

Locate agents and integrations by capability ID and inspect the current delivery boundary.

~~~mermaid
flowchart TD
  a["A project needs multiple independent outputs"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Current lease, exact input editions, passing checks and separate approval"]
  b -->|"Interrupted"| d["The old executor returns after a handoff"]
  d --> e["Compare the current lease and receipt, then continue only the affected branch"]
  e --> b
~~~

## A new team or client joins · Workspace owner

**product.access** · govern, registration, respond, notify, gateway, triage, reconcile, workspacehealth, enroll, confirmrunner, checkscope, discover · 15 entries

Locate access and operations by capability ID and inspect the current delivery boundary.

~~~mermaid
flowchart TD
  a["A new team or client joins"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Fresh read shows the intended scope"]
  b -->|"Interrupted"| d["A former admin returns"]
  d --> e["Ask the current owner"]
  e --> b
~~~

## A new team or client joins · Workspace owner

**edge.route** · govern, discover, respond, notify, triage, reconcile, workspacehealth, enroll, checkscope · 36 entries

Public, session and agent routes check different forms of authority.

~~~mermaid
flowchart TD
  a["A new team or client joins"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Fresh read shows the intended scope"]
  b -->|"Interrupted"| d["A former admin returns"]
  d --> e["Ask the current owner"]
  e --> b
~~~

## A project needs multiple independent outputs · Coordinator

**edge.command** · delegate, publish, grade, respond, witness, repeat, notify, attest, calculate, triage · 42 entries

Mutations share one transactional idempotency and authority boundary.

~~~mermaid
flowchart TD
  a["A project needs multiple independent outputs"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Current lease, exact input editions, passing checks and separate approval"]
  b -->|"Interrupted"| d["The old executor returns after a handoff"]
  d --> e["Compare the current lease and receipt, then continue only the affected branch"]
  e --> b
~~~

## Submitted result · Reviewer

**edge.view** · review, respond, delegate, discover, join, notify, attest, replay, fleet, trace, projected, triage, reconcile, workspacehealth, enroll, checkscope, capture, revisit, deliveries, capacity · 64 entries

Read bounded records and current evidence. Witness grants are isolated.

~~~mermaid
flowchart TD
  a["Submitted result"] --> b{"Poggle"}
  b -->|"Confirmed"| c["All required cases and a separate review agree"]
  b -->|"Interrupted"| d["The governing input changed"]
  d --> e["Inspect the source and recheck that output"]
  e --> b
~~~

## An unfamiliar operation · Agent host

**edge.tool** · discover, delegate, grade, publish, witness, repeat, replay · 14 entries

MCP tools require the matching capability and project scope. Installed gateway approval is separate.

~~~mermaid
flowchart TD
  a["An unfamiliar operation"] --> b{"Poggle"}
  b -->|"Confirmed"| c["A permitted project view resolves the original object"]
  b -->|"Interrupted"| d["Only the Personal archive is connected"]
  d --> e["Request a scoped project connection"]
  e --> b
~~~

## A new team or client joins · Workspace owner

**edge.page** · govern, delegate, write, publish, review, repeat, notify, attest, triage, reconcile, workspacehealth, enroll, checkscope, capture, revisit, deliveries · 38 entries

Workspace links open the current record after identity checks.

~~~mermaid
flowchart TD
  a["A new team or client joins"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Fresh read shows the intended scope"]
  b -->|"Interrupted"| d["A former admin returns"]
  d --> e["Ask the current owner"]
  e --> b
~~~

## A periodic close requires a checked ledger without a connected runner · Project owner

**edge.processor** · calculate, replay · 8 entries

Fixed operations cannot accept caller code or external destinations. Review and delivery remain separate.

~~~mermaid
flowchart TD
  a["A periodic close requires a checked ledger without a connected runner"] --> b{"Poggle"}
  b -->|"Confirmed"| c["An authorized run binds each accepted result to its sources, daily allowance and actual check"]
  b -->|"Interrupted"| d["An invalid row or an unavailable resource prevents the operation"]
  d --> e["Resume after a reservation clears or use a fresh approved revision for corrected data"]
  e --> b
~~~

## A runner must work on an installed project under team policy · Team operator

**edge.runner** · gateway, delegate, replay, fleet, trace, compare, capture, revisit, deliveries, score, selectevidence, reconcile, reviewplan, mixfleet, registration · 39 entries

Command-line clients expose explicit transports and keep receipts and held decisions independent.

~~~mermaid
flowchart TD
  a["A runner must work on an installed project under team policy"] --> b{"Poggle"}
  b -->|"Confirmed"| c["One authorized subject matches the project. Each report has a corresponding key and decision. An approved call remains held until explicitly executed."]
  b -->|"Interrupted"| d["Approval is pending, the project changed, or a submitted report lacks an answer"]
  d --> e["Read approval state without running the call and reconcile the receipt with the original team principal before allowing continuation."]
  e --> b
~~~

## A project needs bounded parallel work across a restart · Fleet operator

**edge.host** · fleet, mixfleet · 9 entries

Fleet operations accept only reviewed host configuration. Record a held request without repeating work.

~~~mermaid
flowchart TD
  a["A project needs bounded parallel work across a restart"] --> b{"Poggle"}
  b -->|"Confirmed"| c["One durable request maps to each assignment. Each submission has a verified result and its own current decision."]
  b -->|"Interrupted"| d["A lease expires, a claim or report loses its reply, or the executor exits with incomplete work"]
  d --> e["Read the original receipt. Check the live assignment before running. Require an authorized checkpoint handler or a reviewed end to an unresolved request."]
  e --> b
~~~

## A source revision or accepted delivery needs a fresh check · Delivery reviewer

**edge.walk** · trace · 2 entries

Load only the needed graph. Recover the chain from authenticated input records and the expected run.

~~~mermaid
flowchart TD
  a["A source revision or accepted delivery needs a fresh check"] --> b{"Poggle"}
  b -->|"Confirmed"| c["Signed decisions connect the expected result to all prerequisites at the checked project cursor."]
  b -->|"Interrupted"| d["A source changes, a frontier is cut short or a required record cannot be confirmed"]
  d --> e["Reopen the current graph and repeat the check with the latest authorized grant and the expected delivery."]
  e --> b
~~~

## A project projection is needed for structural analysis · Graph operator

**edge.projection** · projected · 4 entries

Use project metadata in a separate controlled store. Reconcile it before analysis.

~~~mermaid
flowchart TD
  a["A project projection is needed for structural analysis"] --> b{"Poggle"}
  b -->|"Confirmed"| c["All active graph facts match a live authorized snapshot. The analysis lists its scope and any truncation."]
  b -->|"Interrupted"| d["The graph source changes or the readback fails"]
  d --> e["Refresh the source and verify the projection after the database operator reconciles it."]
  e --> b
~~~

## A handoff depends on a record held by another product · Verification host

**edge.sources** · compare, oneread, reviewplan · 13 entries

Review exact scope and field contracts. A host check is separate from a signed condition.

~~~mermaid
flowchart TD
  a["A handoff depends on a record held by another product"] --> b{"Poggle"}
  b -->|"Confirmed"| c["The selected checks agree and the approved Poggle rule produces an unexpired signed observation for this assignment."]
  b -->|"Interrupted"| d["The record is stale, access changes, the gateway declines a read or the graph disagrees with the product"]
  d --> e["Recheck the original authority, tool declaration and source age. Start a fresh comparison within budget."]
  e --> b
~~~

## A handoff depends on a record held by another product · Verification host

**edge.readers** · compare, oneread · 9 entries

Named product reads require a matching installation, live conditional reads and current team permission.

~~~mermaid
flowchart TD
  a["A handoff depends on a record held by another product"] --> b{"Poggle"}
  b -->|"Confirmed"| c["The selected checks agree and the approved Poggle rule produces an unexpired signed observation for this assignment."]
  b -->|"Interrupted"| d["The record is stale, access changes, the gateway declines a read or the graph disagrees with the product"]
  d --> e["Recheck the original authority, tool declaration and source age. Start a fresh comparison within budget."]
  e --> b
~~~

## A service objective or quality condition needs a responsible person · Workspace administrator

**edge.alert** · triage · 17 entries

Operational objectives are advisory. They never replace the work decision.

~~~mermaid
flowchart TD
  a["A service objective or quality condition needs a responsible person"] --> b{"Poggle"}
  b -->|"Confirmed"| c["The timeline identifies the rule and terminal evidence. Admetos acknowledges numeric transitions without a project payload."]
  b -->|"Interrupted"| d["Too few eligible samples, a late receipt or an incident updated by someone else"]
  d --> e["Check the authorized timeline again. Compare current measurements, confirm the work or wait for consecutive healthy minutes."]
  e --> b
~~~

## A project needs a new human or autonomous executor · Workspace administrator

**edge.accessPath** · enroll, checkscope, registration · 5 entries

Only current workspace managers can inspect these paths. Confirmation is specific to one identity or one scope.

~~~mermaid
flowchart TD
  a["A project needs a new human or autonomous executor"] --> b{"Poggle"}
  b -->|"Confirmed"| c["A current report identifies the relevant permissions. The host then matches the project, intended identity, expiry, work permission and key fingerprint."]
  b -->|"Interrupted"| d["Missing work permission, changed approvals or stale team metadata"]
  d --> e["Refresh Service access and run doctor under the intended identity before a limited first assignment."]
  e --> b
~~~

## A receiving team needs a private handoff for one accepted task · Project reviewer

**edge.results** · capture, revisit, deliveries · 4 entries

Keep signatures and optional outputs on the host. A file can verify historical decisions without proving current acceptance.

~~~mermaid
flowchart TD
  a["A receiving team needs a private handoff for one accepted task"] --> b{"Poggle"}
  b -->|"Confirmed"| c["The file verifies against the intended run and independent key with the complete graph and requested output."]
  b -->|"Interrupted"| d["Export was interrupted or a dependency changed during collection"]
  d --> e["Review the current root, restart at a new cursor and verify the complete copy."]
  e --> b
~~~

## An unfamiliar operation · Agent host

**edge.path** · discover · 45 entries

Find the role and required evidence for one operating path. All grants and actual outcomes are checked independently.

~~~mermaid
flowchart TD
  a["An unfamiliar operation"] --> b{"Poggle"}
  b -->|"Confirmed"| c["A permitted project view resolves the original object"]
  b -->|"Interrupted"| d["Only the Personal archive is connected"]
  d --> e["Request a scoped project connection"]
  e --> b
~~~

## A task has a submitted result and an approved rubric. · Reviewer or verification agent

**edge.rubrics** · score · 2 entries

Require independently approved inputs and key pin. Carry verified outcomes forward separately for each task.

~~~mermaid
flowchart TD
  a["A task has a submitted result and an approved rubric."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The whole standard digest, pinned sources, grade, citations and current signed decision agree. Require acceptance before use."]
  b -->|"Interrupted"| d["An input changed, a required check failed, a judgment is unresolved or the decision is pending."]
  d --> e["Read the current task. Resolve the failed criterion or missing evidence, then verify the new run with approved pins."]
  e --> b
~~~

## A project needs direct quotations supporting a fixed question. · Project lead and independent reviewer

**edge.citations** · selectevidence · 1 entries

Check the current signature and all pinned quotations on the host. A person judges relevance.

~~~mermaid
flowchart TD
  a["A project needs direct quotations supporting a fixed question."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The host confirms the approved revision, input hashes, output digest, quoted lines and current independent acceptance."]
  b -->|"Interrupted"| d["The model selected nothing, a source changed, approval ended, the provider did not finish, or a reviewer rejected the answer."]
  d --> e["Review the question, sources and costs. Authorize another attempt only for unchanged, approved inputs. Publish and approve a new revision for any changes."]
  e --> b
~~~

## A project needs direct quotations supporting a fixed question. · Project lead and independent reviewer

**edge.reading** · selectevidence · 5 entries

Handle each reservation once. Retain the original decision after edits and require a new attempt to be authorized explicitly.

~~~mermaid
flowchart TD
  a["A project needs direct quotations supporting a fixed question."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The host confirms the approved revision, input hashes, output digest, quoted lines and current independent acceptance."]
  b -->|"Interrupted"| d["The model selected nothing, a source changed, approval ended, the provider did not finish, or a reviewer rejected the answer."]
  d --> e["Review the question, sources and costs. Authorize another attempt only for unchanged, approved inputs. Publish and approve a new revision for any changes."]
  e --> b
~~~

## A team needs to know whether an approved run can finish before a deadline. · Project lead or authorized planning host

**edge.capacity** · capacity · 2 entries

Match authority, schedule assumptions and the approved revision before acting. Verify the historical start separately from acceptance.

~~~mermaid
flowchart TD
  a["A team needs to know whether an approved run can finish before a deadline."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The pinned workflow, historical check and workspace signature agree with an independently validated placement."]
  b -->|"Interrupted"| d["A reviewer is unavailable, the snapshot expires, policy changes or the schedule cannot be verified."]
  d --> e["Reconcile any prior occurrence. Inspect current limits and check a revised scenario. Confirm availability and independent sponsors."]
  e --> b
~~~

## An authorized project needs a new runner on one deployed connection. · Workspace administrator and runner operator

**edge.connection** · confirmrunner · 2 entries

Both devices check the intended authority independently. Keep credentials, work and identifying inputs off the transfer.

~~~mermaid
flowchart TD
  a["An authorized project needs a new runner on one deployed connection."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The configured runner and administrator independently verify one fresh, scoped read and the administrator rechecks the grant."]
  b -->|"Interrupted"| d["The grant changes, the deployment moves, the proof is altered or the challenge expires."]
  d --> e["Review the active authority, project, key and release with the operator. Restart the check on the selected route."]
  e --> b
~~~

## An authorized project needs a new runner on one deployed connection. · Workspace administrator and runner operator

**edge.runnercheck** · confirmrunner · 1 entries

Check only the selected runner and current build. Never transfer tokens or use a receipt to authorize a task.

~~~mermaid
flowchart TD
  a["An authorized project needs a new runner on one deployed connection."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The configured runner and administrator independently verify one fresh, scoped read and the administrator rechecks the grant."]
  b -->|"Interrupted"| d["The grant changes, the deployment moves, the proof is altered or the challenge expires."]
  d --> e["Review the active authority, project, key and release with the operator. Restart the check on the selected route."]
  e --> b
~~~

## An incident or cost review depends on stored Admetos telemetry. · Workspace administrator and evidence reviewer

**edge.reconciliation** · reconcile, workspacehealth · 1 entries

Compare independent readings without exposing per-window digests.

~~~mermaid
flowchart TD
  a["An incident or cost review depends on stored Admetos telemetry."] --> b{"Poggle"}
  b -->|"Confirmed"| c["A signed comparison matches the trusted key and selected period. All observed minutes match. The reviewer checks unobserved time independently."]
  b -->|"Interrupted"| d["A delivery is outstanding, history is incomplete, the stores disagree or the key or time differs."]
  d --> e["Read the queue and refresh. Check persistent differences with the Admetos operator, then verify a new report against approved inputs."]
  e --> b
~~~

## An incident or cost review depends on stored Admetos telemetry. · Workspace administrator and evidence reviewer

**edge.report** · reconcile · 1 entries

Bind the signed historical report to the expected period and workspace key.

~~~mermaid
flowchart TD
  a["An incident or cost review depends on stored Admetos telemetry."] --> b{"Poggle"}
  b -->|"Confirmed"| c["A signed comparison matches the trusted key and selected period. All observed minutes match. The reviewer checks unobserved time independently."]
  b -->|"Interrupted"| d["A delivery is outstanding, history is incomplete, the stores disagree or the key or time differs."]
  d --> e["Read the queue and refresh. Check persistent differences with the Admetos operator, then verify a new report against approved inputs."]
  e --> b
~~~

## A project relies on several product records. · Supervisor and authorized runner

**edge.sourcePlan** · reviewplan · 2 entries

Verify scope, plan details and the selected product adapters independently of a credential.

~~~mermaid
flowchart TD
  a["A project relies on several product records."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The fingerprints match, the active project and definitions are confirmed and each expected field matches."]
  b -->|"Interrupted"| d["The read cap is too low, a definition changed, a page was interrupted or a field differs."]
  d --> e["Review changed inputs, wait out limits and run the reviewed plan again. Use separate signed evidence where required."]
  e --> b
~~~

## The next batch requires more than one skill. · Supervisor and assigned runner

**edge.groups** · mixfleet · 3 entries

An operator reviews an inert profile and sends the approved fingerprint separately.

~~~mermaid
flowchart TD
  a["The next batch requires more than one skill."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The profile fingerprint, grant and standard agree. The required skills fit and the preview matches the planned first batch."]
  b -->|"Interrupted"| d["A shared backup cannot cover every job, an approval changed or too few slots match."]
  d --> e["Review any new profile independently and repeat both checks on the authorized host."]
  e --> b
~~~

## The next batch requires more than one skill. · Supervisor and assigned runner

**edge.coverage** · mixfleet · 1 entries

Measure qualification only. A local result cannot promise capacity.

~~~mermaid
flowchart TD
  a["The next batch requires more than one skill."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The profile fingerprint, grant and standard agree. The required skills fit and the preview matches the planned first batch."]
  b -->|"Interrupted"| d["A shared backup cannot cover every job, an approval changed or too few slots match."]
  d --> e["Review any new profile independently and repeat both checks on the authorized host."]
  e --> b
~~~

## A shared service is missing or its declaration changed. · Workspace manager and Admetos operator

**edge.registration** · registration · 1 entries

A bounded public check compares the release. Only the verified platform operator can approve a service.

~~~mermaid
flowchart TD
  a["A shared service is missing or its declaration changed."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The declaration matches, the service is current and the selected workspace separately approves the tools it needs."]
  b -->|"Interrupted"| d["The operator, deployment, registration, installation or tool approval is unavailable or changed."]
  d --> e["Compare a fresh release, finish operator review and open Service access in the exact workspace again."]
  e --> b
~~~

## A shared service is missing or its declaration changed. · Workspace manager and Admetos operator

**edge.handoff** · registration · 1 entries

A review link binds the public origin and fingerprint. It carries no client or workspace authority.

~~~mermaid
flowchart TD
  a["A shared service is missing or its declaration changed."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The declaration matches, the service is current and the selected workspace separately approves the tools it needs."]
  b -->|"Interrupted"| d["The operator, deployment, registration, installation or tool approval is unavailable or changed."]
  d --> e["Compare a fresh release, finish operator review and open Service access in the exact workspace again."]
  e --> b
~~~

## A project fleet needs verified submissions with fewer network trips. · Supervisor and project runner

**edge.submission** · submitchecked · 3 entries

Restrict the route, preserve individual write keys and read committed evidence.

~~~mermaid
flowchart TD
  a["A project fleet needs verified submissions with fewer network trips."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The local artifact, approved inputs and pinned signing key match a current, accepted decision."]
  b -->|"Interrupted"| d["A response is lost, a key changes or the signed result needs review."]
  d --> e["Reconcile by the original key and use a fresh signed read. Request independent review when needed."]
  e --> b
~~~

## A project fleet needs verified submissions with fewer network trips. · Supervisor and project runner

**edge.observation** · submitchecked · 2 entries

Verify each signed decision against the exact local artifact and original expectations.

~~~mermaid
flowchart TD
  a["A project fleet needs verified submissions with fewer network trips."] --> b{"Poggle"}
  b -->|"Confirmed"| c["The local artifact, approved inputs and pinned signing key match a current, accepted decision."]
  b -->|"Interrupted"| d["A response is lost, a key changes or the signed result needs review."]
  d --> e["Reconcile by the original key and use a fresh signed read. Request independent review when needed."]
  e --> b
~~~

## Several accepted deliverables share prerequisites and require a single decision. · Project reviewer or approved runner

**edge.deliveries** · deliveries · 5 entries

Verify each required signed result and the scope of the decision before returning a short summary.

~~~mermaid
flowchart TD
  a["Several accepted deliverables share prerequisites and require a single decision."] --> b{"Poggle"}
  b -->|"Confirmed"| c["One project revision covers all selected results and prerequisites, every rule is satisfied and the live decision has not expired."]
  b -->|"Interrupted"| d["A signature, task, version, digest or page differs. Required evidence is missing or live access has ended."]
  d --> e["Confirm the original selection, current permissions and missing evidence. Rerun from the first page and compare with saved history."]
  e --> b
~~~

## Several accepted deliverables share prerequisites and require a single decision. · Project reviewer or approved runner

**edge.selection** · deliveries · 3 entries

Separate local selection approval and signed history from an online comparison.

~~~mermaid
flowchart TD
  a["Several accepted deliverables share prerequisites and require a single decision."] --> b{"Poggle"}
  b -->|"Confirmed"| c["One project revision covers all selected results and prerequisites, every rule is satisfied and the live decision has not expired."]
  b -->|"Interrupted"| d["A signature, task, version, digest or page differs. Required evidence is missing or live access has ended."]
  d --> e["Confirm the original selection, current permissions and missing evidence. Rerun from the first page and compare with saved history."]
  e --> b
~~~

## An administrator needs recent Poggle outcomes in the Admetos product dashboard. · Workspace owner or administrator

**edge.meters** · workspacehealth · 1 entries

Allow the private meter to compare local receipts without exposing the workspace history.

~~~mermaid
flowchart TD
  a["An administrator needs recent Poggle outcomes in the Admetos product dashboard."] --> b{"Poggle"}
  b -->|"Confirmed"| c["A current manager sees the correct workspace and duration. Only totals for matched minutes appear. The end and coverage are checked before handoff."]
  b -->|"Interrupted"| d["The manager changed, the report expired or an observation is waiting, incomplete or inconsistent."]
  d --> e["Refresh after a minute closes. Inspect Receipt comparison, preserve the affected period and confirm both services before using new totals."]
  e --> b
~~~

## An administrator needs recent Poggle outcomes in the Admetos product dashboard. · Workspace owner or administrator

**edge.receiptwindow** · workspacehealth · 1 entries

Read only local acknowledgements for the selected duration and closed end.

~~~mermaid
flowchart TD
  a["An administrator needs recent Poggle outcomes in the Admetos product dashboard."] --> b{"Poggle"}
  b -->|"Confirmed"| c["A current manager sees the correct workspace and duration. Only totals for matched minutes appear. The end and coverage are checked before handoff."]
  b -->|"Interrupted"| d["The manager changed, the report expired or an observation is waiting, incomplete or inconsistent."]
  d --> e["Refresh after a minute closes. Inspect Receipt comparison, preserve the affected period and confirm both services before using new totals."]
  e --> b
~~~
