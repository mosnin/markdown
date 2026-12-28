import { lazy } from 'react'
import { ReadingPreview } from './reading'
import { useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Clock3,
  GitBranch,
  Pause,
  ChartGantt,
  Play,
  Plus,
  ShieldCheck,
  Workflow,
} from 'lucide-react'
import { builtinName, Operation, Preview, replayReader, confirmed } from './processor'
import { api, useApp, useRead, useDebounce, useNow } from './use'
import {
  Button,
  BackTo,
  Block,
  Copy,
  DataBlock,
  Empty,
  Facts,
  Failure,
  Identifier,
  Load,
  PageTitle,
  Pager,
  SearchBox,
  Select,
  Status,
  Subhead,
  When,
} from './parts'
import { Records, lastChange, projectColumn, stateColumn, workerName } from './records'
import { type Row, capitalize, date, managed, money, number } from './types'
import { triggerLabel } from './workflow-dialog'
import { explain } from './client'
import Builder from './builder'

const Capacity = lazy(() => import('./capacity'))
export default function Workflows() {
  const { route } = useApp()
  const { view, id } = route
  if (view === 'capacity' && id)
    return <Capacity key={id + (route.params.run ?? '')} id={id} run={route.params.run} />
  if (view === 'builder') return id ? <Edit key={id} id={id} /> : <Builder key="new" />
  if (view === 'instance' && id) return <Instance key={id} id={id} />
  if (view === 'workflow' && id) return <WorkflowView key={id} id={id} />
  return <Directory />
}
function Edit({ id }: { id: string }) {
  const data = useRead('workflow', { id, full: true }, false)
  return <Load data={data}>{(r) => <Builder current={r} />}</Load>
}
function Directory() {
  const { ws, route, project, go, catalog } = useApp()
  const offset = Math.max(0, Number(route.params.at) || 0),
    state = route.params.tab || ''
  const [text, set] = useState(route.params.q ?? '')
  const q = useDebounce(text.trim().slice(0, 120))
  const from = q === (route.params.q ?? '') ? offset : 0
  const data = useRead('workflows', { q, offset: from, state: state || undefined, project: project?.id })
  const page = (at: number, tab = state) =>
    go('workflows', undefined, { project: project?.id, q, tab, at: String(at) }, true)
  const lead = ws.projects.some(
    (p) => (!project || p.id === project.id) && managed(p, ws.actor) && p.status === 'active',
  )
  return (
    <>
      <PageTitle
        title="Workflows"
        meta="Repeat a reviewed set of steps on request, on a schedule or after a verified result."
      >
        {lead && (
          <Button
            variant="primary"
            icon={Plus}
            onClick={() => go('builder', undefined, { project: project?.id })}
          >
            New workflow
          </Button>
        )}
      </PageTitle>
      <div className="toolbar">
        <SearchBox value={text} set={set} placeholder="Find a workflow" />
        <Select
          label="Workflow state"
          value={state}
          change={(v) => page(0, v)}
          options={[['', 'All states'], 'draft', 'active', 'paused', 'exhausted', 'archived']}
        />
      </div>
      <Load data={data}>
        {({ items, next }) => (
          <>
            {items.length ? (
              <Records
                items={items}
                heading="Workflow"
                icon={() => <Workflow size={15} />}
                subject={(r) => r.name}
                summary={(r) => r.started + ' / ' + r.allowed + ' starts · ' + catalog(r.project)}
                open={(r) => go('workflow', r.id, { project: r.project })}
                columns={[
                  projectColumn(catalog),
                  {
                    name: 'Start',
                    width: '14%',
                    hide: 'desktop',
                    show: (r) => (r.kind === 'accepted' ? 'Acceptance' : capitalize(r.kind)),
                  },
                  {
                    name: 'Starts',
                    width: '95px',
                    hide: 'hide-small',
                    show: (r) => r.started + ' / ' + r.allowed,
                  },
                  {
                    name: 'In progress',
                    width: '112px',
                    hide: 'tablet',
                    show: (r) => r.running + (r.waiting ? ' · ' + r.waiting + ' waiting' : ''),
                  },
                  stateColumn,
                  lastChange(),
                ]}
              />
            ) : (
              <Empty
                icon={Workflow}
                title={state || q ? 'No matching workflows' : 'No workflows yet'}
                description={
                  q || state
                    ? 'Change the state or search for a different name.'
                    : lead
                      ? 'Start from a release checklist, an evidence review or a blank workflow. Save and review a draft before activating it.'
                      : 'Project owners and workspace administrators can create workflows in active projects.'
                }
              />
            )}
            <Pager offset={from} count={items.length} next={next} change={page} />
          </>
        )}
      </Load>
    </>
  )
}
function WorkflowView({ id }: { id: string }) {
  const { route } = useApp()
  const revision = Number(route.params.version) || undefined
  const [offset, set] = useState(0)
  const data = useRead('workflow', { id, revision, full: true, limit: 12, offset })
  return <Load data={data}>{(r) => <Definition r={r} offset={offset} page={set} />}</Load>
}
const runTitle = (r: Row) => 'Run ' + r.number + ' · Revision ' + r.revision
function Definition({ r, offset, page }: { r: Row; offset: number; page: (at: number) => void }) {
  const { go, catalog, open, ws } = useApp()
  const { project, definition: d, pins, trigger: t } = r
  const available = ws.projects.some((p) => p.id === project && p.status === 'active')
  const now = r.revision === r.selected,
    active = r.state === 'active',
    archived = r.state === 'archived'
  const canEdit = now && r.can.edit && !archived
  const chosen = (v: number) =>
    go('workflow', r.id, { project, version: v === r.revision ? undefined : String(v) })
  const act = (action: string) => open('flowAction', { r, action })
  const status = !now
    ? 'Earlier revision. Current starts use revision ' + r.revision + '.'
    : archived
      ? 'Archived. No further starts are allowed.'
      : r.stale
        ? 'A pinned input changed. ' +
          (active
            ? 'Pause this workflow, then save a new revision.'
            : 'Review the inputs and save a new revision.')
        : r.processorsEnabled === false
          ? pins.reader
            ? 'Check the evidence reader allowance, agent access and reproduction policy in workspace settings.'
            : 'Built-in steps are off. Check agent access and the daily limit under Settings → Workspace.'
          : !available || ws.policy.pause
            ? 'Dispatch is paused. Check the project and workspace.'
            : r.state === 'exhausted'
              ? 'The run limit has been reached. Save a new revision to authorize more starts.'
              : r.reason
                ? 'Check the last start. ' + capitalize(r.reason) + '.'
                : r.state === 'paused'
                  ? 'Starts are paused. Existing runs can finish.'
                  : active && r.running >= d.parallel
                    ? 'Every run slot is in use.'
                    : null
  return (
    <div className="document">
      <PageTitle
        title={d.name}
        crumb={<BackTo fallback="workflows" project={project} />}
        meta={
          <>
            {now && <Status state={r.state} />}
            <span>{catalog(project)}</span>
            <span>Revision {r.selected}</span>
            <Identifier id={r.id} />
          </>
        }
      >
        {canEdit && !active && (
          <Button variant="ghost" onClick={() => act('archive')}>
            Archive
          </Button>
        )}
        {canEdit && active && (
          <Button icon={Pause} onClick={() => act('pause')}>
            Pause
          </Button>
        )}
        {canEdit && !active && available && (
          <Button onClick={() => go('builder', r.id, { project })}>Edit draft</Button>
        )}
        {now && !archived && (
          <Button icon={ChartGantt} onClick={() => go('capacity', r.id, { project })}>
            Check capacity
          </Button>
        )}
        {r.can.activate && (
          <Button variant="primary" icon={Play} onClick={() => act('activate')}>
            Activate
          </Button>
        )}
        {r.can.start && (
          <Button variant="primary" icon={Play} onClick={() => act('start')}>
            Start run
          </Button>
        )}
        {!now && <Button onClick={() => chosen(r.revision)}>Latest revision</Button>}
      </PageTitle>
      {status && <p className="banner">{status}</p>}
      <div className="flow-grid">
        <div className="sections">
          {r.description && <p className="goal">{r.description}</p>}
          <section>
            <Subhead title="Run history">{!!r.running && <small>{r.running} running</small>}</Subhead>
            {r.items.length ? (
              <Records
                items={r.items}
                subject={runTitle}
                heading="Run"
                icon={() => <Clock3 size={15} />}
                open={(run) => go('instance', run.id, { project })}
                summary={(run) => run.accepted + ' of ' + run.total + ' accepted'}
                columns={[
                  {
                    name: 'Accepted',
                    width: '94px',
                    hide: 'hide-small',
                    show: (i) => i.accepted + ' / ' + i.total,
                  },
                  stateColumn,
                  lastChange('Started', 'started'),
                ]}
              />
            ) : (
              <p className="muted">
                {!active
                  ? 'No starts recorded for this workflow.'
                  : t.kind === 'manual'
                    ? 'Ready for a manual start.'
                    : t.kind === 'accepted'
                      ? 'Waiting for a qualifying result.'
                      : 'Waiting for the first interval.'}
              </p>
            )}
            <Pager offset={offset} count={r.items.length} next={r.next} change={page} />
          </section>
          <section>
            <Subhead title="Steps" count={r.steps}>
              {r.revision > 1 && (
                <div className="inline">
                  <Button
                    small
                    icon={ArrowLeft}
                    disabled={r.selected <= 1}
                    onClick={() => chosen(r.selected - 1)}
                  >
                    Earlier
                  </Button>
                  <Button
                    small
                    icon={ArrowRight}
                    variant="ghost"
                    disabled={now}
                    onClick={() => chosen(r.selected + 1)}
                  >
                    Later
                  </Button>
                </div>
              )}
            </Subhead>
            <ol className="flow-outline inspect">
              {d.steps.map((s: Row, i: number) => (
                <li key={s.ref}>
                  <details>
                    <summary>
                      <span className="step-marker">{i + 1}</span>
                      <span className="grow">
                        <b>{s.title}</b>
                        <small>
                          {s.requires.length
                            ? 'After ' + s.requires.join(', ')
                            : t.kind === 'accepted'
                              ? 'After trigger result'
                              : 'Independent'}{' '}
                          ·{' '}
                          {s.reader
                            ? 'Evidence reader · '
                            : s.builtin
                              ? builtinName(s.builtin.kind) + ' · '
                              : ''}
                          {s.suite || 'Human review'}
                          {s.suite && (s.review || pins.policy.humanReview || ws.policy.humanReview)
                            ? ' · Human review'
                            : ''}
                          {s.reproduce || pins.policy.reproduction || ws.policy.reproduction
                            ? ' · Reproduction'
                            : ''}
                        </small>
                      </span>
                      <ChevronRight size={15} />
                    </summary>
                    <div className="step-reading">
                      <code>{s.ref}</code>
                      {s.brief && <p>{s.brief}</p>}
                      <b>Acceptance criteria</b>
                      <p>{s.acceptance}</p>
                      {s.reader ? (
                        <ReadingPreview s={s} project={project} pins={pins} />
                      ) : s.builtin ? (
                        <>
                          <Operation rule={s.builtin} />
                          <Preview s={s} project={project} pins={pins} />
                        </>
                      ) : (
                        <small>
                          {s.attempts} {s.attempts === 1 ? 'attempt' : 'attempts'} · {number(s.tokens)}{' '}
                          tokens and {money(s.cents)} per attempt
                        </small>
                      )}
                      {!!s.suite && (
                        <button
                          className="inline-link"
                          onClick={() =>
                            go('suite', s.suite, {
                              project,
                              version: String(pins.suites.find((a: Row) => a.slug === s.suite).version),
                            })
                          }
                        >
                          {s.suite}
                        </button>
                      )}
                      {s.notes.map((id: string) => (
                        <button
                          className="inline-link"
                          key={id}
                          onClick={() =>
                            go('note', id, {
                              project,
                              version: String(pins.notes.find((a: Row) => a.id === id).version),
                            })
                          }
                        >
                          {id}
                        </button>
                      ))}
                    </div>
                  </details>
                </li>
              ))}
            </ol>
          </section>
          <DataBlock title="Workflow definition" value={d} />
        </div>
        <aside className="sections flow-facts">
          <Block title="Start rules">
            <Facts
              items={[
                ['Trigger', triggerLabel(t)],
                ['Input', r.requiresInput ? 'Run text required' : 'Fixed brief'],
                ['Starts', now ? r.started + ' of ' + d.limit : 'Up to ' + d.limit],
                ['Parallel', number(d.parallel)],
                ...(now && r.due ? ([['Due', <When at={r.due} full />]] as [string, any][]) : []),
                ...(now && r.waiting ? ([['Waiting', number(r.waiting)]] as [string, string][]) : []),
                ...(now && r.skipped ? ([['Skipped', number(r.skipped)]] as [string, string][]) : []),
              ]}
            />
            {t.match && <DataBlock title="Output condition" value={t.match} startOpen />}
          </Block>
          <Block
            title="Per run"
            description="All configured attempts. Workspace and project limits still apply."
          >
            <Facts
              items={[
                ['Tokens', number(r.perRun.tokens)],
                ['Cost', money(r.perRun.cents)],
              ]}
            />
          </Block>
          <Block title="Pinned revision">
            <div className="inline">
              <code>{r.digest.slice(0, 16)}…</code>
              <Copy compact label="Copy revision digest" value={r.digest} />
            </div>
            <Facts
              items={[
                ['Sources', number(pins.notes.length)],
                ['Standards', number(pins.suites.length)],
              ]}
            />
            <DataBlock title="Versions and policy" value={pins} />
          </Block>
        </aside>
      </div>
    </div>
  )
}

function Instance({ id }: { id: string }) {
  const data = useRead('workflow.run', { id, limit: 48 })
  return <Load data={data}>{(r) => <Run r={r} />}</Load>
}
function Run({ r }: { r: Row }) {
  const { go, open, catalog, ws } = useApp()
  const member = (a: string) =>
    a === ws.actor.actor
      ? ws.actor.name
      : a === 'system'
        ? 'Poggle scheduler'
        : a && a.includes(':')
          ? workerName(a)
          : a
  const project = r.project
  const inspect = () => go('workflow', r.workflow, { project, version: String(r.revision) })
  return (
    <div className="document">
      <PageTitle
        title={r.name + ' · Run ' + r.number}
        crumb={<BackTo fallback="workflow" id={r.workflow} project={project} />}
        meta={
          <>
            <Status state={r.state} />
            <span>{catalog(project)}</span>
            <button className="inline-link" onClick={inspect}>
              Revision {r.revision}
            </button>
            <Identifier id={r.id} />
          </>
        }
      >
        {r.capacity && (
          <Button icon={ChartGantt} onClick={() => go('capacity', r.workflow, { project, run: r.id })}>
            Launch check
          </Button>
        )}
        <Button icon={GitBranch} onClick={inspect}>
          View workflow
        </Button>
        {r.canStop && (
          <Button onClick={() => open('flowAction', { r, action: 'cancel' })}>Cancel run</Button>
        )}
      </PageTitle>
      {r.reason && <p className="banner">{r.reason}</p>}
      <div className="flow-grid">
        <div className="sections">
          <section>
            <Subhead title="Run progress">
              <span>
                {r.accepted} of {r.total} accepted
              </span>
            </Subhead>
            <div className="step-strip" aria-hidden>
              {r.items.map((s: Row) => (
                <span key={s.id} data-state={s.state} />
              ))}
            </div>
            <ol className="flow-outline timeline">
              {r.items.map((s: Row) => (
                <li key={s.id}>
                  <button type="button" onClick={() => go('task', s.id, { project })}>
                    <span className="step-marker">{s.position + 1}</span>
                    <span className="grow">
                      <b>{s.title}</b>
                      <small>
                        {s.step}
                        {s.unmet
                          ? ' · Waiting on ' + s.unmet
                          : s.requires.length
                            ? ' · After ' + s.requires.join(', ')
                            : ''}
                        {s.assignee ? ' · ' + member(s.assignee) : ''}
                        {s.sessions
                          ? ' · ' +
                            s.attempts +
                            ' of ' +
                            s.max_attempts +
                            (s.max_attempts === 1 ? ' attempt' : ' attempts')
                          : ''}
                      </small>
                    </span>
                    <Status state={s.state} />
                    <ChevronRight size={15} />
                  </button>
                </li>
              ))}
            </ol>
          </section>
          {r.state === 'complete' ? (
            <WorkflowProof r={r} />
          ) : (
            r.state === 'running' && (
              <p className="muted">
                {r.counts.blocked
                  ? 'A blocked step needs attention. Open it to review the last attempt.'
                  : r.counts.review
                    ? 'Open a step in review to check its result.'
                    : 'Open any step for instructions, assignments and evidence. Receipt verification becomes available when every step is accepted.'}
              </p>
            )
          )}
        </div>
        <aside className="sections flow-facts">
          <Block title="Run details">
            <Facts
              items={[
                ['Started', <When at={r.started} full />],
                ...(r.finished ? ([['Finished', <When at={r.finished} full />]] as [string, any][]) : []),
                ['Initiated by', member(r.actor)],
                ['Authorized by', member(r.approver)],
                ['Occurrence', <span className="mono">{r.occurrence}</span>],
                [
                  'Digest',
                  <>
                    <code>{r.digest.slice(0, 12)}…</code>
                    <Copy label="Copy revision digest" value={r.digest} compact />
                  </>,
                ],
              ]}
            />
            {r.origin_task && (
              <button className="inline-link" onClick={() => go('task', r.origin_task, { project })}>
                Original accepted task
              </button>
            )}
            {r.input && <DataBlock title="Run input" value={r.input} />}
          </Block>
          <Block title="Reported usage">
            <Facts
              items={[
                ['Tokens', number(r.usage.tokens)],
                ['Cost', money(r.usage.cents)],
              ]}
            />
          </Block>
        </aside>
      </div>
    </div>
  )
}
function WorkflowProof({ r }: { r: Row }) {
  const { ws, play } = useApp()
  const [pending, busy] = useState(false)
  const [proof, set] = useState<Row>()
  const [error, show] = useState('')
  const now = useNow(5000)
  const check = async () => {
    busy(true)
    set(undefined)
    show('')
    try {
      const [{ checkWorkflowGraph }, { replayVerified, hostedTotals }, host] = await Promise.all([
        import('../shared/attest'),
        import('../shared/replay'),
        replayReader(r.project, ws.actor.org),
      ])
      const result = await checkWorkflowGraph(
        { id: r.id, project: r.project, digest: r.digest },
        () => api.read('workflow.run', { id: r.id, limit: 48 }),
        async (batch) => {
          const all: PromiseSettledResult<Row>[] = []
          for (let i = 0; i < batch.length; i += 8) {
            all.push(
              ...(await host.evidenceMany(
                batch
                  .slice(i, i + 8)
                  .map((t) => ({ run: t.result, expect: { task: t.id, accepted: true, current: true } })),
              )),
            )
          }
          return all
        },
        (run) => api.read('workflow', { id: run.workflow, revision: run.revision, full: true, limit: 1 }),
        undefined,
        async (records, run) => hostedTotals(await replayVerified(host, records, run, confirmed)),
      )
      set(result)
      play('confirmation')
    } catch (e) {
      show('Could not confirm every step. Refresh and check the run. ' + explain(e))
      play('error')
    } finally {
      busy(false)
    }
  }
  return (
    <section className="attestation">
      <Subhead title="Signed evidence">
        <Button small icon={ShieldCheck} onClick={check} disabled={pending}>
          {pending ? 'Checking…' : proof ? 'Check again' : 'Verify all steps'}
        </Button>
      </Subhead>
      {error ? (
        <Failure message={error} />
      ) : !proof ? (
        <p className="muted">
          Check each signed result and its prerequisites. Recalculate built-in steps from the pinned inputs.
        </p>
      ) : proof.expires <= now ? (
        <p className="muted">The receipt window ended. Check again for current evidence.</p>
      ) : (
        <>
          <p role="status">
            Verified {proof.accepted} signed {proof.accepted === 1 ? 'result and its' : 'results and their'}{' '}
            prerequisites.
            {proof.readings > 0 &&
              ' Verified ' +
                number(proof.citations) +
                (proof.citations === 1 ? ' citation' : ' citations') +
                ' across ' +
                number(proof.readings) +
                (proof.readings === 1 ? ' reader step.' : ' reader steps.')}
            {proof.replayed > 0 &&
              ' Recalculated ' +
                proof.replayed +
                (proof.replayed === 1 ? ' built-in result.' : ' built-in results.')}
          </p>
          <Facts
            items={[
              ['Automated checks', proof.checked + ' passed'],
              [
                'Human review',
                proof.independent +
                  (proof.independent === 1 ? ' independent decision' : ' independent decisions'),
              ],
              ['Valid until', date(proof.expires)],
            ]}
          />
          <DataBlock title="Verified receipts" value={proof} />
        </>
      )}
    </section>
  )
}
