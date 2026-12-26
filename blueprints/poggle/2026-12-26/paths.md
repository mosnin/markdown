# poggle · blueprint 3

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
