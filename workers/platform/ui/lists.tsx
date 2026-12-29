import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  CheckCheck,
  ChevronDown,
  CircleCheck,
  ClipboardCheck,
  Download,
  Folder,
  Globe2,
  ListChecks,
  ListPlus,
  NotebookPen,
  Plus,
  Search,
  ShieldCheck,
  Timer,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useApp, useRead, useDebounce, eventName } from './use'
import { admins, managed, sections, number, type Feed } from './types'
import { Button, Load, Empty, PageTitle, Pager, SearchBox, Select } from './parts'
import { SessionTable } from './overview'
import { AgentTable, EventFeed, NoteTable, ProjectTable, RunTable, SuiteTable, WorkTable } from './records'

type Catalog =
  'work' | 'review' | 'sessions' | 'handoffs' | 'notes' | 'projects' | 'standards' | 'runs' | 'agents'
type Config = {
  op?: string
  filter?: string[]
  icon: LucideIcon
  empty: string
  hand: string
  search: string
  mine?: string
}
const catalog: Record<Catalog, Config> = {
  projects: {
    icon: Folder,
    empty: 'No projects yet',
    hand: 'Start with a goal and set limits for the team.',
    search: 'Find by name or goal',
    filter: ['active', 'paused', 'archived'],
  },
  work: {
    icon: ListChecks,
    empty: 'No work yet',
    hand: 'Define a task with acceptance criteria or plan a sequence of dependent tasks.',
    search: 'Search work',
    filter: ['ready', 'queued', 'active', 'review', 'blocked', 'accepted', 'cancelled'],
    mine: 'My work',
  },
  review: {
    op: 'work',
    icon: ClipboardCheck,
    empty: 'No reviews waiting',
    hand: 'Work that needs an independent decision will appear here.',
    search: 'Search reviews',
  },
  sessions: {
    icon: Timer,
    empty: 'No sessions yet',
    hand: 'Claim a task or give an agent a project to work on.',
    search: 'Search task or worker',
    filter: ['active', 'submitted', 'interrupted', 'expired', 'failed', 'superseded'],
    mine: 'My sessions',
  },
  handoffs: {
    icon: ArrowLeftRight,
    empty: 'No open handoffs',
    hand: 'If work stops, the latest checkpoint and next step will appear here.',
    search: 'Search task or worker',
    filter: ['interrupted', 'expired', 'failed'],
    mine: 'My handoffs',
  },
  notes: {
    icon: NotebookPen,
    empty: 'No notes yet',
    hand: 'Write a private note or share context with a project. Each revision is saved separately.',
    search: 'Search title or content',
    mine: 'Private only',
  },
  standards: {
    op: 'suites',
    icon: ShieldCheck,
    empty: 'No standards yet',
    hand: 'Project owners can publish repeatable tests and set the passing score.',
    search: 'Search standards',
  },
  runs: {
    icon: CircleCheck,
    empty: 'No verifications yet',
    hand: 'Check an output against a published standard, or submit a task for review.',
    search: 'Find source, run or standard',
    filter: ['pass', 'hold', 'fail'],
  },
  agents: {
    icon: Users,
    empty: 'No worker activity yet',
    hand: 'People and agents appear here when they start their first session.',
    search: 'Find a worker',
  },
}
export default function Lists() {
  const { route } = useApp()
  return route.view === 'activity' ? <Activity /> : <Collection view={route.view as Catalog} />
}
function Collection({ view }: { view: Catalog }) {
  const { route, ws, project, go, prefs, open } = useApp()
  const config = catalog[view]
  const params = route.params
  const [text, edit] = useState(params.q || '')
  const q = useDebounce(text.slice(0, 128))
  const state =
    view === 'review' ? 'review' : config.filter?.includes(params.state || '') ? params.state : undefined
  const sort = ['priority', 'due', 'recent'].includes(params.sort || '') ? params.sort : prefs.sort
  const mine = !!(config.mine && params.mine === 'yes')
  const actor = view === 'sessions' ? params.actor : undefined
  const update = (changes: Record<string, string | undefined>, replace = false) => {
    go(view, undefined, { ...params, project: project?.id, offset: undefined, ...changes }, replace)
  }
  const offset = Math.max(0, Math.min(10000000, parseInt(params.offset || '0', 10) || 0))
  const limit = 25
  const list = useRead(config.op || view, {
    project: project?.id,
    offset,
    limit,
    state,
    mine,
    q: params.q?.slice(0, 128),
    actor,
    ...(view === 'work' ? { sort } : {}),
  })
  useEffect(() => {
    edit(params.q || '')
  }, [params.q])
  useEffect(() => {
    if ((params.q || '') !== q && text === q) update({ q }, true)
  }, [q])
  const filter = !!(params.q || mine || actor || params.state || offset)
  const reset = () => {
    edit('')
    go(view, undefined, { project: project?.id })
  }
  const selector = (
    <div className="toolbar">
      <SearchBox value={text} set={(s) => edit(s.slice(0, 128))} placeholder={config.search} />
      {actor && (
        <Button small icon={X} onClick={() => update({ actor: undefined, worker: undefined })}>
          {params.worker || 'Worker'}
        </Button>
      )}
      {config.mine && !(view === 'notes' && project) && (
        <Button
          small
          aria-pressed={mine}
          icon={mine ? Check : undefined}
          onClick={() => update({ mine: mine ? undefined : 'yes' })}
        >
          {config.mine}
        </Button>
      )}
      {config.filter && (
        <Select
          label="Filter by state"
          value={state || ''}
          change={(s) => update({ state: s })}
          options={[['', view === 'runs' ? 'All verdicts' : 'All states'], ...config.filter]}
        />
      )}
      {view === 'work' && (
        <Select
          label="Sort work"
          value={sort!}
          change={(s) => update({ sort: s })}
          options={[
            ['priority', 'Priority'],
            ['recent', 'Last updated'],
            ['due', 'Due date'],
          ]}
        />
      )}
    </div>
  )
  const available = ws.projects.some((p) => p.status === 'active')
  const canPublish = project
    ? managed(project, ws.actor)
    : ws.projects.some((p) => p.status === 'active' && managed(p, ws.actor))
  const main = () => {
    if (view === 'notes')
      return (
        <Button icon={Plus} variant="primary" onClick={() => open('note')}>
          New note
        </Button>
      )
    if (view === 'projects' || !ws.projects.length)
      return (
        <Button icon={Plus} variant="primary" onClick={() => open('project')}>
          New project
        </Button>
      )
    if (view === 'agents' && admins(ws.actor))
      return (
        <Button icon={Plus} variant="primary" onClick={() => open('access')}>
          Connect agent
        </Button>
      )
    if (view === 'agents')
      return (
        <Button icon={ArrowUpRight} onClick={() => go('settings', 'agents')}>
          How to connect
        </Button>
      )
    if (view === 'standards' && canPublish)
      return (
        <Button icon={Plus} variant="primary" onClick={() => open('suite')}>
          New standard
        </Button>
      )
    if (view === 'runs' || view === 'standards')
      return (
        <Button icon={CircleCheck} variant="primary" onClick={() => open('check')}>
          Check output
        </Button>
      )
    if (view === 'work' && available && (!project || project.status === 'active'))
      return (
        <Button icon={Plus} variant="primary" onClick={() => open('task')}>
          New task
        </Button>
      )
    if (view === 'review' || view === 'handoffs' || view === 'sessions')
      return (
        <Button
          icon={ListChecks}
          onClick={() =>
            go('work', undefined, { project: project?.id, state: view === 'review' ? undefined : 'ready' })
          }
        >
          {view === 'review' ? 'All work' : 'Ready work'}
        </Button>
      )
    return <Button onClick={() => go('projects', undefined, { project: '' })}>View projects</Button>
  }
  const n = Object.values(ws.counts).reduce((a, b) => a + b, 0)
  const subtitle: Partial<Record<Catalog, ReactNode>> = {
    work: (
      <>
        {number(n)} total <span>/</span> {number(ws.counts.active)} active <span>/</span>{' '}
        {number(ws.counts.blocked)} blocked
      </>
    ),
    review: <>Review the submitted revision. Contributors and their sponsors cannot approve it.</>,
    sessions: (
      <>
        {number(ws.activity.sessions)} sessions <span>/</span> {number(ws.activity.active)} active
      </>
    ),
    agents: (
      <>
        Usage across {number(ws.activity.actors)} worker{' '}
        {ws.activity.actors === 1 ? 'identity' : 'identities'}. Select a worker to see sessions.
      </>
    ),
    handoffs: 'Interrupted work with no newer session. Open a task to resume from its checkpoint.',
    runs: 'Each result records the output digest, requirements and decision at check time.',
    standards: 'Versioned tests and release thresholds for each project.',
    projects: project
      ? project.name
      : number(ws.projects.length) + ' ' + (ws.projects.length === 1 ? 'project' : 'projects'),
    notes: project
      ? 'Shared with this project.'
      : 'Private notes are visible only to you. Project notes are shared with the project.',
  }
  return (
    <>
      <PageTitle title={sections[view]} meta={subtitle[view]}>
        {view === 'notes' && ws.projects.length > 0 && (
          <Button icon={Search} onClick={() => go('find')}>
            Project search
          </Button>
        )}
        {(view === 'runs' || (view === 'work' && state === 'accepted')) && ws.projects.length > 0 && (
          <Button icon={ShieldCheck} onClick={() => open('deliveries', { project: project?.id })}>
            Review deliverables
          </Button>
        )}
        {view === 'sessions' && ws.projects.length > 0 && (
          <Button icon={Search} onClick={() => open('recall', { project: project?.id })}>
            Find by file
          </Button>
        )}
        {view === 'sessions' && project && managed(project, ws.actor) && (
          <Button onClick={() => open('historyPolicy', { project: project.id })}>History settings</Button>
        )}
        {view === 'work' && available && (!project || project.status === 'active') && (
          <Button icon={ListPlus} onClick={() => open('batch')}>
            Plan tasks
          </Button>
        )}
        {view === 'agents' && admins(ws.actor) && (
          <Button onClick={() => go('settings', 'access')}>Manage access</Button>
        )}
        {main()}
      </PageTitle>
      {selector}
      <Load data={list}>
        {({ items, next }) =>
          !items.length ? (
            <Empty
              title={filter ? 'No matching results' : config.empty}
              icon={filter ? Search : config.icon}
              description={filter ? 'Clear filters or try a different search.' : config.hand}
            >
              {filter ? (
                <Button onClick={reset}>Reset filters</Button>
              ) : view === 'runs' || view === 'standards' ? (
                <Button
                  onClick={() => go('standards', undefined, { project: project?.id })}
                  disabled={view === 'standards' && !canPublish}
                  hidden={view === 'standards'}
                >
                  View standards
                </Button>
              ) : null}
            </Empty>
          ) : (
            <>
              {view === 'projects' ? (
                <ProjectTable items={items} />
              ) : view === 'notes' ? (
                <NoteTable items={items} />
              ) : view === 'work' || view === 'review' ? (
                <WorkTable items={items} review={view === 'review'} />
              ) : view === 'runs' ? (
                <RunTable items={items} />
              ) : view === 'standards' ? (
                <SuiteTable items={items} />
              ) : view === 'agents' ? (
                <AgentTable items={items} />
              ) : (
                <SessionTable items={items} handoffs={view === 'handoffs'} />
              )}
              <Pager
                count={items.length}
                offset={offset}
                next={next}
                limit={limit}
                change={(n) => update({ offset: n ? String(n) : undefined })}
              />
            </>
          )
        }
      </Load>
    </>
  )
}
export function downloadJson(value: unknown, filename: string) {
  downloadJsonText(JSON.stringify(value, null, 2) + '\n', filename)
}
export function downloadJsonText(text: string, filename: string) {
  const blob = new Blob([text], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2500)
}
function Activity() {
  const { route, go, project, unread, seen, ws, channel } = useApp()
  const kind = route.params.kind || undefined
  const before = Number(route.params.before) || undefined
  const events = useRead<{ items: Feed[]; more: boolean; cursor: number }>('events', {
    before,
    kind,
    project: project?.id,
    limit: 40,
  })
  const navigate = (value?: number, key = kind) =>
    go('activity', undefined, {
      kind: key,
      project: project?.id,
      before: value ? String(value) : undefined,
    })
  return (
    <>
      <PageTitle
        title="Activity feed"
        meta={
          <>
            <span className={'channel ' + channel}>{channel === 'live' ? 'Live' : 'Connecting'}</span>{' '}
            {unread.length ? number(unread.length) + ' unread notifications' : 'All caught up'}
          </>
        }
      >
        <Button
          icon={Download}
          disabled={!events.data?.items.length}
          onClick={() =>
            downloadJson(
              { workspace: ws.actor.org, project: project?.id, ...events.data },
              'poggle-events-' + (events.data?.cursor || 0),
            )
          }
        >
          Export page
        </Button>
        <Button icon={CheckCheck} disabled={!unread.length} onClick={seen}>
          Mark all read
        </Button>
      </PageTitle>
      <div className="toolbar">
        <Select
          label="Event type"
          value={kind || ''}
          change={(k) => navigate(undefined, k)}
          options={[
            ['', 'All activity'],
            ...Object.entries(eventName).sort((a, b) => a[1].localeCompare(b[1])),
          ]}
        />
        {before && (
          <Button icon={ArrowLeft} small onClick={() => navigate()}>
            Latest events
          </Button>
        )}
      </div>
      <Load data={events}>
        {(r) => (
          <>
            {!r.items.length ? (
              <Empty
                icon={Globe2}
                title="No activity here"
                description="Workspace changes will appear as they happen."
              />
            ) : (
              <EventFeed items={r.items} />
            )}
            {r.more && (
              <div className="pager">
                <Button icon={ChevronDown} onClick={() => navigate(r.cursor)}>
                  Older events
                </Button>
              </div>
            )}
          </>
        )}
      </Load>
    </>
  )
}
