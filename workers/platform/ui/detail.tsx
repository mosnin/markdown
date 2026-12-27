import { ReadingTask } from './reading'
import { SourceReference } from './product-reference'
import { SessionControl } from './controls'
import { ManagedTask, Replay } from './processor'
import { lazy, useEffect, useMemo, useState } from 'react'
import {
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  FileText,
  GitBranch,
  ListPlus,
  LockKeyhole,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Timer,
  Waypoints,
  X,
} from 'lucide-react'
import { api, useApp, useNow, useRead } from './use'
import {
  Button,
  BackTo,
  Block,
  Copy,
  Empty,
  Facts,
  Failure,
  Identifier,
  Load,
  PageTitle,
  Priority,
  Status,
  Subhead,
  When,
} from './parts'
import {
  admins,
  capitalize,
  managed,
  money,
  number,
  sections,
  short,
  type Project,
  type Row,
  type View,
} from './types'
import { EventFeed, NoteTable, SuiteTable, WorkTable } from './records'
import { Grading, Output, Reproduction } from './verify'
import { SessionTable } from './overview'
const Note = lazy(() => import('./note'))
export default function Detail() {
  const { route } = useApp()
  if (route.view === 'note') return <Note />
  if (route.view === 'project') return <ProjectView />
  return <Task />
}
function ProjectView() {
  const { route } = useApp()
  const data = useRead('projects', { project: route.id, limit: 1 })
  return (
    <Load data={data}>
      {(r) =>
        r.items.length ? <ProjectDetails project={r.items[0]} /> : <Empty title="Project unavailable" />
      }
    </Load>
  )
}
function ProjectDetails({ project: p }: { project: Project & Row }) {
  const { ws, go, open, route } = useApp()
  const available = p.status === 'active'
  const manager = managed(p, ws.actor)
  const project = p.id
  const tab = (
    ['work', 'sessions', 'notes', 'standards', 'activity'].includes(route.params.tab)
      ? route.params.tab
      : 'work'
  ) as View
  const filters = tab === 'work' ? { sort: ws.preferences.sort } : {}
  const work = useRead(tab === 'activity' ? 'events' : tab === 'standards' ? 'suites' : tab, {
    project,
    limit: 12,
    ...filters,
  })
  const overview = useRead('workspace', { project })
  const see = (view: View, state?: string) => go(view, undefined, { project, state })
  const change = (key: string) => go('project', project, { project, tab: key }, true)
  return (
    <div className="document">
      <PageTitle
        title={p.name}
        crumb={<BackTo fallback="projects" project="" />}
        meta={
          <>
            <Status state={p.status} />
            <Identifier id={project} />
            <span>v{p.version}</span>
          </>
        }
      >
        {manager && (
          <Button icon={Pencil} variant="ghost" onClick={() => open('editProject', { project: p })}>
            Edit
          </Button>
        )}
        <Button icon={Waypoints} onClick={() => see('graph')}>
          Work graph
        </Button>
        {available && (
          <Button icon={Plus} variant="primary" onClick={() => open('task', { project })}>
            New task
          </Button>
        )}
      </PageTitle>
      {!available && (
        <p className="banner">This project is {p.status}. Resume it to add or continue work.</p>
      )}
      <p className="goal prose">{p.goal}</p>
      {p.source && (
        <div className="inline wrap muted">
          Source <SourceReference urn={p.source} project={p.id} />
        </div>
      )}
      <Load data={overview}>
        {(r) => (
          <div className="stat-line project-stats">
            <div>
              <span>Accepted work</span>
              <button type="button" onClick={() => see('work', 'accepted')}>
                <strong>
                  {number(p.accepted)} <i>/ {number(p.tasks)}</i>
                </strong>
              </button>
            </div>
            <div>
              <span>Active sessions</span>
              <button type="button" onClick={() => see('sessions', 'active')}>
                <strong>
                  {number(r.activity.active)} <i>/ {number(p.max_active)}</i>
                </strong>
              </button>
            </div>
            <div>
              <span>Needs review</span>
              <button type="button" onClick={() => see('review')}>
                <strong>{number(r.counts.review)}</strong>
              </button>
            </div>
            <div>
              <span>Reported spend</span>
              <button type="button" onClick={() => see('analytics')}>
                <strong>
                  {money(p.spent)}
                  {p.budget ? <i> / {money(p.budget)}</i> : null}
                </strong>
              </button>
            </div>
          </div>
        )}
      </Load>
      <div className="subnav flex between wrap">
        <div className="tabs">
          {(['work', 'sessions', 'notes', 'standards', 'activity'] as View[]).map((v) => (
            <button
              key={v}
              type="button"
              aria-current={tab === v ? 'page' : undefined}
              onClick={() => change(v)}
            >
              {sections[v]}
            </button>
          ))}
        </div>
        <div className="actions">
          {available && tab === 'work' && (
            <Button variant="ghost" icon={ListPlus} small onClick={() => open('batch', { project })}>
              Plan tasks
            </Button>
          )}
          {available && tab === 'notes' && (
            <Button variant="ghost" small icon={Plus} onClick={() => open('note', { project })}>
              New project note
            </Button>
          )}
          {tab === 'sessions' && (
            <Button small variant="ghost" onClick={() => open('recall', { project })}>
              Find by file
            </Button>
          )}
          {tab === 'sessions' && manager && (
            <Button small variant="ghost" onClick={() => open('historyPolicy', { project })}>
              History settings
            </Button>
          )}
          {available && tab === 'sessions' && admins(ws.actor) && (
            <Button variant="ghost" small icon={Plus} onClick={() => open('access', { project })}>
              Connect agent
            </Button>
          )}
          {available && tab === 'standards' && manager && (
            <Button variant="ghost" small icon={Plus} onClick={() => open('suite', { project })}>
              New standard
            </Button>
          )}
          <Button variant="ghost" icon={ArrowUpRight} small onClick={() => see(tab)}>
            View all
          </Button>
        </div>
      </div>
      <Load data={work}>
        {({ items }) =>
          !items.length ? (
            <Empty
              title={'No ' + sections[tab].toLowerCase() + ' yet'}
              description={
                tab === 'work' && available ? 'Add a task or plan a series of dependent tasks.' : undefined
              }
            >
              {tab === 'work' && available && (
                <Button onClick={() => open('task', { project })} icon={Plus}>
                  Create first task
                </Button>
              )}
            </Empty>
          ) : tab === 'work' ? (
            <WorkTable narrow items={items} />
          ) : tab === 'sessions' ? (
            <SessionTable items={items} />
          ) : tab === 'notes' ? (
            <NoteTable items={items} />
          ) : tab === 'standards' ? (
            <SuiteTable items={items} />
          ) : (
            <EventFeed items={items} />
          )
        }
      </Load>
    </div>
  )
}
function Task() {
  const { route } = useApp()
  const task = useRead('task', { id: route.id })
  return <Load data={task}>{(r) => <TaskView t={r} />}</Load>
}

export function TimeLeft({ session: s, task, mine }: { session: Row; task: string; mine: boolean }) {
  const { refresh, run } = useApp()
  const [pending, busy] = useState(false)
  const now = useNow()
  const left = Math.max(0, Math.ceil((s.expires - now) / 1000))
  const expired = left === 0
  useEffect(() => {
    if (expired) refresh()
  }, [expired, refresh])
  const extend = async () => {
    if (pending) return
    busy(true)
    await run(
      () => api.write('work.step', { task, session: s.id, action: 'heartbeat' }),
      'Assignment extended',
      'confirmation',
    )
    busy(false)
  }
  return (
    <div className="lease-line flex wrap">
      <span
        className={'inline ' + (left <= 45 ? 'warning' : 'muted')}
        title={new Date(s.expires).toLocaleString()}
      >
        <Timer size={14} />
        {expired
          ? 'Assignment ended'
          : Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') + ' remaining'}
      </span>
      {mine && (
        <Button small icon={RefreshCw} variant="ghost" onClick={extend} disabled={expired || pending}>
          Extend
        </Button>
      )}
    </div>
  )
}
function TaskView({ t }: { t: Row }) {
  const { ws, route, go, catalog, open, run, refresh } = useApp()
  const [busy, toggle] = useState(false)
  const p = ws.projects.find((x) => x.id === t.project)
  const edit = !t.workflow && (managed(p, ws.actor) || t.author === ws.actor.actor)
  const active = p?.status === 'active'
  const mine = t.state === 'active' && t.assignee === ws.actor.actor
  const s = t.sessions.find((x: Row) => x.id === t.session)
  const selectedSession = t.sessions.find((x: Row) => x.id === route.params.session)
  const canClaim =
    !t.reader &&
    !t.builtin &&
    active &&
    t.state === 'queued' &&
    !t.tool &&
    t.dependenciesReady &&
    !t.waiting?.length &&
    !ws.policy.pause &&
    t.attempts < t.max_attempts
  const claim = async () => {
    if (busy) return
    if (
      t.skill &&
      !confirm('This task requires the skill “' + t.skill + '”. Confirm you can perform it and start?')
    )
      return
    toggle(true)
    await run(
      async () => {
        const resp = await api.write('work.claim', {
          project: t.project,
          task: t.id,
          slots: [{ skills: t.skill ? [t.skill] : [] }],
        })
        if (!resp.leases.length)
          throw new Error(
            resp.reason === 'capacity'
              ? 'The workspace, project or worker is at capacity.'
              : resp.reason === 'resource_busy'
                ? 'An active assignment holds a required resource.'
                : resp.reason === 'budget'
                  ? 'This assignment exceeds the remaining budget.'
                  : 'This task is no longer ready. Try another assignment.',
          )
      },
      'Assignment started',
      'confirmation',
    )
    toggle(false)
    refresh()
  }
  const step = (action: string) => open('step', { task: t, action })
  const revise = (action: string) => open('revise', { task: t, action })
  const graph = () => go('graph', undefined, { project: t.project, root: t.id })
  const manager = managed(p, ws.actor)
  const status =
    t.state === 'queued'
      ? t.reader || t.builtin || !active || !t.dependenciesReady || t.waiting?.length || ws.policy.pause
        ? 'waiting'
        : 'ready'
      : t.state
  const input = t.inputs
  const latest = t.checkpoints[0]
  return (
    <div className="document">
      <PageTitle
        title={t.title}
        crumb={<BackTo fallback="work" project={t.project} />}
        meta={
          <>
            <Status state={status} />
            <button
              className="inline-link"
              onClick={() => go('project', t.project, { project: t.project })}
            >
              {catalog(t.project)}
            </button>
            <Identifier id={t.id} />
            <span>v{t.version}</span>
          </>
        }
      >
        <Copy label="Copy link" value={location.href} />
        {active && manager && t.state === 'accepted' && t.suite && t.result && (
          <Button onClick={() => open('startRollout', { task: t })}>New rollout</Button>
        )}
        {active && edit && (manager || !!t.needs_review) && t.state !== 'cancelled' && (
          <Button variant="ghost" icon={Pencil} onClick={() => revise('revise')}>
            Revise
          </Button>
        )}
        {canClaim && (
          <Button variant="primary" icon={Play} disabled={busy} onClick={claim}>
            Start task
          </Button>
        )}
        {active &&
          ((edit && ['blocked', 'cancelled'].includes(t.state)) ||
            (t.workflow && manager && t.state === 'blocked')) && (
            <Button icon={RotateCcw} variant="primary" onClick={() => revise('reopen')}>
              Reopen
            </Button>
          )}
      </PageTitle>
      {t.workflow && (
        <p className="workflow-origin">
          <GitBranch size={14} />
          <button
            className="inline-link"
            onClick={() => go('instance', t.workflow.instance, { project: t.project })}
          >
            {t.workflow.name} · Revision {t.workflow.revision} · Run {t.workflow.number}
          </button>
          <code>{t.workflow.step}</code>
        </p>
      )}
      {t.tool?.state === 'unknown' && (
        <div className="banner warning">
          Check the outstanding tool result before continuing.{' '}
          <button className="inline-link" onClick={() => go('tool', t.tool.id, { project: t.project })}>
            Review outcome
          </button>
        </div>
      )}
      {!active && <p className="banner">Resume the project to continue this work.</p>}
      {t.builtin && <ManagedTask t={t} />}
      {t.reader && <ReadingTask t={t} />}
      {ws.policy.pause && t.state === 'queued' && (
        <p className="banner">Workspace administrators have paused new assignments.</p>
      )}
      {t.state === 'queued' && !t.dependenciesReady && (
        <p className="banner">Waiting for prerequisite work to be accepted.</p>
      )}
      {!!t.waiting?.length && (
        <div className="banner">
          <b>Waiting for exclusive resources</b>
          {t.waiting.map((w: Row) => (
            <p key={w.resource} className="prose">
              <code>{w.resource}</code>
              {' · '}
              <button
                type="button"
                className="inline-link"
                onClick={() => go('task', w.task, { project: t.project })}
              >
                View active task
              </button>
            </p>
          ))}
        </div>
      )}
      {t.reason && !['accepted', 'review'].includes(t.state) && (
        <div className="banner">
          <b>{t.state === 'blocked' ? 'Blocker' : 'Last change'}</b>
          <p className="prose">{t.reason}</p>
        </div>
      )}
      {s && (
        <div className="assignment">
          <div className="flex between wrap">
            <b>{mine ? 'Assigned to you' : s.agent_name + ' is working'}</b>
            <TimeLeft session={s} task={t.id} mine={mine} />
          </div>
          {mine && (
            <div className="flex wrap">
              <Button small icon={Check} onClick={() => step('checkpoint')}>
                Checkpoint
              </Button>
              <Button small icon={ArrowLeftRight} onClick={() => step('handoff')}>
                Hand off
              </Button>
              <Button small variant="ghost" icon={CircleAlert} onClick={() => step('block')}>
                Blocked
              </Button>
              <Button small variant="primary" icon={Send} onClick={() => step('submit')}>
                Submit output
              </Button>
            </div>
          )}
        </div>
      )}
      {s && !s.witness && <SessionControl key={s.id} session={s.id} />}
      <div className="split-detail">
        <div className="sections">
          {t.brief && (
            <Block title="Brief">
              <p className="prose">{t.brief}</p>
            </Block>
          )}
          <Block title="Acceptance criteria">
            <p className="prose">{t.acceptance}</p>
          </Block>
          {t.result && <CurrentEvidence key={t.result} t={t} active={active} />}
          {latest && (
            <Block title={latest.kind === 'submit' ? 'Submission summary' : 'Latest checkpoint'}>
              <Checkpoint cp={latest} sessions={t.sessions} />
            </Block>
          )}
          {!!(input.prerequisites.length || input.notes.length || t.dependents.length) && (
            <section className="section-block">
              <Subhead title="Linked work">
                <Button small variant="ghost" icon={Waypoints} onClick={graph}>
                  Show impact
                </Button>
              </Subhead>
              {input.prerequisites.map((x: Row) => (
                <button
                  className="relation"
                  type="button"
                  key={x.id}
                  onClick={() => go('task', x.id, { project: t.project })}
                >
                  <GitBranch size={14} />
                  <small>Requires</small>
                  <span className="grow">{t.labels.tasks[x.id]}</span>
                  <Status state={x.state} />
                </button>
              ))}
              {input.notes.map((x: Row) => (
                <button
                  className="relation"
                  type="button"
                  key={x.id}
                  onClick={() => go('note', x.id, { project: t.project, version: String(x.version) })}
                >
                  <FileText size={14} />
                  <small>Uses</small>
                  <span className="grow">{t.labels.notes[x.id]}</span>
                  <span>v{x.version}</span>
                </button>
              ))}
              {t.dependents.map((x: Row) => (
                <button
                  className="relation"
                  key={x.id}
                  type="button"
                  onClick={() => go('task', x.id, { project: t.project })}
                >
                  <ArrowDownRight size={14} />
                  <small>Enables</small>
                  <span className="grow">{x.title}</span>
                  <Status state={x.state} />
                </button>
              ))}
            </section>
          )}
          <TaskHistory t={t} selected={selectedSession} />
        </div>
        <aside className="context-rail">
          <Subhead title="Details" />
          <Facts
            items={[
              [
                'Priority',
                <span className="inline">
                  <Priority value={t.priority} />
                  {['None', 'Low', 'Normal', 'High', 'Urgent'][t.priority]}
                </span>,
              ],
              ['Due', t.deadline ? <When at={t.deadline} full /> : 'No date'],
              [
                t.reader || t.builtin ? 'Executor' : 'Skill',
                t.reader ? 'Evidence reader' : t.builtin ? 'Poggle' : t.skill || 'Any',
              ],
              ['Attempts', t.attempts + ' of ' + t.max_attempts],
              ['Usage limit', number(t.tokens) + ' tokens · ' + money(t.cents)],
              [
                'Standard',
                input.standard ? (
                  <button
                    className="inline-link"
                    onClick={() =>
                      go('suite', t.suite, { project: t.project, version: String(input.standard.version) })
                    }
                  >
                    {t.suite} · v{input.standard.version}
                  </button>
                ) : (
                  'Manual'
                ),
              ],
              [
                'Review',
                t.needs_review || ws.policy.humanReview || !t.suite ? 'Independent' : 'Automatic on pass',
              ],
              [
                'Reproduction',
                t.reproduction || t.reproduce || ws.policy.reproduction ? 'Required' : 'Optional',
              ],
              ['Updated', <When at={t.updated} />],
              ['Creator', <Identifier id={t.author} />],
            ]}
          />
          {!!t.resources?.length && (
            <div className="rail-facts">
              <Subhead title="Exclusive resources" />
              {t.resources.map((x: string) => (
                <p key={x} className="prose">
                  <code>{x}</code>
                </p>
              ))}
            </div>
          )}
          {t.source && (
            <div className="rail-facts">
              <div>
                <small>Source</small>
                <SourceReference urn={t.source} project={t.project} />
              </div>
            </div>
          )}
          <div className="rail-buttons">
            <Button
              variant="ghost"
              small
              icon={GitBranch}
              onClick={() => go('graph', undefined, { project: t.project, trace: 'task', item: t.id })}
            >
              Trace dependencies
            </Button>
            <Button variant="ghost" small icon={Waypoints} onClick={graph}>
              Work graph
            </Button>
            {active && t.state !== 'cancelled' && (
              <Button
                variant="ghost"
                small
                icon={Plus}
                onClick={() =>
                  open('task', { project: t.project, requires: [{ id: t.id, title: t.title }] })
                }
              >
                Add dependent task
              </Button>
            )}
            {active && edit && ['accepted', 'review', 'active'].includes(t.state) && (
              <Button variant="ghost" icon={RotateCcw} small onClick={() => revise('reopen')}>
                Reopen task
              </Button>
            )}
            {active && edit && t.state !== 'cancelled' && (
              <Button variant="ghost" icon={X} small onClick={() => revise('cancel')}>
                Cancel task
              </Button>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}

function Checkpoint({ cp, sessions }: { cp: Row; sessions: Row[] }) {
  const s = sessions.find((x) => x.id === cp.session)
  return (
    <div className="checkpoint">
      <p className="prose">{cp.progress}</p>
      {cp.next_step && (
        <div>
          <small>Next step</small>
          <p className="prose">{cp.next_step}</p>
        </div>
      )}
      <div className="inline wrap muted">
        <span>{s?.agent_name || short(cp.session)}</span> · <When full at={cp.created} />
      </div>
    </div>
  )
}
function CurrentEvidence({ t, active }: { t: Row; active: boolean }) {
  const { open, refresh } = useApp()
  const data = useRead('run', { id: t.result })
  return (
    <Load data={data}>
      {(r) => (
        <>
          <Grading record={r} />
          <Reproduction record={r} />
          {r.artifact &&
            (r.requirement?.reading ? (
              <details className="reader-data">
                <summary>Raw selection</summary>
                <Output artifact={r.artifact} />
              </details>
            ) : (
              <Output artifact={r.artifact} />
            ))}
          <Replay key={r.record_digest} record={r} />
          {t.state === 'review' && (
            <div className="review-block">
              <div>
                <h3>Independent decision</h3>
                <p className="muted">
                  Review the output against the criteria above. Decisions apply to this submission only.
                </p>
              </div>
              {!r.current ? (
                <Failure message="The submission changed. Reload the task." reload={refresh} />
              ) : !t.canReview ? (
                <p className="muted inline">
                  <LockKeyhole size={15} />A different person must review work you performed or delegated.
                </p>
              ) : (
                <div className="flex wrap">
                  <Button
                    variant="primary"
                    icon={Check}
                    disabled={!active || !t.canAccept}
                    onClick={() => open('decision', { task: t, decision: 'accept' })}
                  >
                    Accept work
                  </Button>
                  <Button
                    disabled={!active}
                    onClick={() => open('decision', { task: t, decision: 'return' })}
                  >
                    Request changes
                  </Button>
                </div>
              )}
            </div>
          )}
          {r.review && (
            <Block title="Review decision">
              <p className="prose">{r.review.reason}</p>
              <small>
                {r.review.actor} · <When at={r.review.created} full />
              </small>
            </Block>
          )}
        </>
      )}
    </Load>
  )
}
function TaskHistory({ t, selected }: { t: Row; selected?: Row }) {
  const { go } = useApp()
  const [tab, set] = useState(selected ? 'sessions' : 'history')
  const all = useMemo(
    () =>
      [
        ...t.checkpoints.map((x: Row) => ({ ...x, event: 'progress' })),
        ...t.proofs.map((x: Row) => ({ ...x, event: 'grade' })),
        ...t.reviews.map((x: Row) => ({ ...x, event: 'decision' })),
      ].sort(
        (a, b) =>
          b.created - a.created ||
          ['decision', 'grade', 'progress'].indexOf(a.event) -
            ['decision', 'grade', 'progress'].indexOf(b.event),
      ),
    [t],
  )
  const [focus, select] = useState(selected?.id || '')
  const expand = (key: string) => select(focus === key ? '' : key)
  const show = tab === 'sessions' ? t.sessions : all
  return (
    <section className="task-history section-block">
      <div className="tabs">
        <button
          type="button"
          aria-current={tab === 'history' ? 'page' : undefined}
          onClick={() => set('history')}
        >
          History
        </button>
        <button
          type="button"
          aria-current={tab === 'sessions' ? 'page' : undefined}
          onClick={() => set('sessions')}
        >
          Sessions
        </button>
      </div>
      {!show.length && (
        <div className="muted">No {tab === 'history' ? 'checkpoints or decisions' : 'sessions'} yet.</div>
      )}
      {show.map((x: Row) => {
        const active = x.id === focus
        const session = !x.event
        if (x.event === 'grade')
          return (
            <button
              className="history-line"
              type="button"
              key={x.id}
              onClick={() => go('run', x.id, { project: t.project })}
            >
              <ArrowUpRight size={13} />
              <span>{x.suite ? x.suite + ' · v' + x.suite_version : 'Manual submission'}</span>
              {x.suite ? <Status state={x.verdict} /> : <small>Review</small>}
              <When at={x.created} />
            </button>
          )
        return (
          <div key={x.id}>
            <button
              className="history-line"
              type="button"
              aria-expanded={active}
              onClick={() => expand(x.id)}
            >
              <ChevronRight size={13} />
              <span>
                {session
                  ? x.agent_name
                  : x.event === 'decision'
                    ? x.decision === 'accept'
                      ? 'Accepted by reviewer'
                      : 'Changes requested'
                    : capitalize(x.kind)}
              </span>
              {session ? <Status state={x.state} /> : <small>{short(x.session || x.actor)}</small>}
              <When at={x.updated || x.created} />
            </button>
            {active && (
              <div className="history-content">
                {session ? (
                  <>
                    <Facts
                      items={[
                        ['Session', <Identifier id={x.id} />],
                        ['Worker', <Identifier id={x.actor} />],
                        ['Usage', number(x.tokens) + ' tokens · ' + money(x.cents)],
                        ['Last active', <When at={x.updated} full />],
                      ]}
                    />
                    {!x.witness && (
                      <Button
                        small
                        icon={ArrowUpRight}
                        onClick={() => go('transcript', x.id, { project: t.project })}
                      >
                        Session history
                      </Button>
                    )}
                    {t.checkpoints
                      .filter((cp: Row) => cp.session === x.id)
                      .map((cp: Row) => (
                        <Checkpoint key={cp.id} cp={cp} sessions={t.sessions} />
                      ))}
                  </>
                ) : x.event === 'decision' ? (
                  <>
                    <p className="prose">{x.reason}</p>
                    <small>{x.actor}</small>
                    <Button variant="ghost" small onClick={() => go('run', x.run, { project: t.project })}>
                      View submission
                    </Button>
                  </>
                ) : (
                  <Checkpoint cp={x} sessions={t.sessions} />
                )}
              </div>
            )}
          </div>
        )
      })}
    </section>
  )
}
