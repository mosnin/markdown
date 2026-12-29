import { ObjectiveDialog, IncidentDialog } from './objectives'
import { SourcePlan } from './source-plan'
import { WorkflowDialog } from './workflow-dialog'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  BookOpen,
  CheckCheck,
  ChevronRight,
  CircleCheck,
  FileText,
  Folder,
  ListChecks,
  ListPlus,
  Plus,
  Settings2,
  ShieldCheck,
  Terminal,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import { api, useApp, useDebounce, useRemote, interested } from './use'
import { admins, managed, sections, type View, type Row, type Modal } from './types'
import { Button, Empty, Failure, ModalFrame, SearchBox, Segments, Wait } from './parts'
import { HistoryPolicy, RecallDialog, EntryDialog, EraseDialog } from './memory-dialogs'
import { TransferDialog } from './transfer'
import { FolderDialog, LinkDialog, NewSource, RelationDialog } from './library-dialogs'
import { EffectDialog } from './effect-dialog'
import { SubscriptionDialog } from './connections'
import { MeaningSettings } from './search-settings'
import { ToolDialog, SteerDialog } from './controls'
import { OpenRollout, RolloutAction } from './rollout-dialogs'
import { ProposalDialog, RulesDialog, VoteDialog } from './change-dialogs'
import { LibraryCheckpoint } from './spaces'
import { EventFeed } from './records'
import {
  BatchDialog,
  DecisionDialog,
  EditProject,
  NoteDialog,
  RevisionDialog,
  StepDialog,
  TaskForm,
} from './planners'
import { ConnectionDialog } from './connection-dialog'
import { DeliveryDialog } from './delivery-dialog'
import { ResultsDialog } from './results-dialog'
import { AccessDialog, CheckDialog, RevokeDialog, SuiteDialog } from './assurance'

export default function Dialogs() {
  const { popup } = useApp()
  const d = popup.data || {}
  switch (popup.type) {
    case 'verifyRunner':
      return <ConnectionDialog data={d} />
    case 'deliveries':
      return <DeliveryDialog data={d} />
    case 'resultsFile':
      return <ResultsDialog data={d} />
    case 'flowAction':
      return <WorkflowDialog data={d} />
    case 'libraryTransfer':
      return <TransferDialog d={d} />
    case 'relation':
      return <RelationDialog d={d} />
    case 'folder':
      return <FolderDialog d={d} />
    case 'sourceNew':
      return <NewSource d={d} />
    case 'sourceLink':
      return <LinkDialog d={d} />
    case 'objective':
      return <ObjectiveDialog data={d} />
    case 'incident':
      return <IncidentDialog data={d} />
    case 'sourcePlan':
      return <SourcePlan data={d} />
    case 'effectAction':
      return <EffectDialog data={d} />
    case 'streamSettings':
      return <SubscriptionDialog data={d} />
    case 'meaningSettings':
      return <MeaningSettings current={d.r} />
    case 'historyPolicy':
      return <HistoryPolicy project={d.project} />
    case 'recall':
      return <RecallDialog current={d} />
    case 'record':
      return <EntryDialog r={d.r} />
    case 'eraseHistory':
      return <EraseDialog r={d.r} />
    case 'steer':
      return <SteerDialog r={d.r} kind={d.kind} />
    case 'toolDecision':
      return <ToolDialog r={d.r} kind={d.kind} />
    case 'startRollout':
      return <OpenRollout task={d.task} />
    case 'rolloutAction':
      return <RolloutAction current={d.current} action={d.action} />
    case 'proposal':
      return <ProposalDialog data={d} />
    case 'rules':
      return <RulesDialog current={d} />
    case 'vote':
      return <VoteDialog current={d.change} action={d.action} />
    case 'libraryCheckpoint':
      return <LibraryCheckpoint page={d.page} saved={d.saved} />
    case 'new':
      return <Create />
    case 'search':
      return <Finder />
    case 'shortcuts':
      return <Shortcuts />
    case 'alerts':
      return <Alerts />
    case 'project':
      return <EditProject />
    case 'editProject':
      return <EditProject p={d.project} />
    case 'note':
    case 'share':
      return <NoteDialog note={d.note} share={popup.type === 'share'} projectId={d.project} />
    case 'task':
      return <TaskForm data={d} />
    case 'batch':
      return <BatchDialog data={d} />
    case 'revise':
      return d.action === 'revise' ? (
        <TaskForm data={d} />
      ) : (
        <RevisionDialog task={d.task} action={d.action} />
      )
    case 'step':
      return <StepDialog task={d.task} action={d.action} />
    case 'decision':
      return <DecisionDialog task={d.task} decision={d.decision} />
    case 'suite':
      return <SuiteDialog data={d} />
    case 'check':
      return <CheckDialog data={d} />
    case 'access':
      return <AccessDialog data={d} />
    case 'revoke':
      return <RevokeDialog grant={d.grant} />
    default:
      return null
  }
}
function Create() {
  const { ws, open } = useApp()
  const active = ws.projects.filter((p) => p.status === 'active')
  const choices: [Modal, LucideIcon, string, string][] = [
    ['project', Folder, 'Project', 'Define the outcome and a budget.'],
    ['task', ListChecks, 'Task', 'Give a worker a brief and acceptance criteria.'],
    ['batch', ListPlus, 'Task plan', 'Create linked tasks in one operation.'],
    ['note', FileText, 'Note', 'Save private context or write for a project.'],
    ['suite', ShieldCheck, 'Standard', 'Publish a set of tests and a passing score.'],
    ['check', CircleCheck, 'Verification', 'Check an output against a standard.'],
    ['access', Terminal, 'Agent access', 'Give a runner scoped access to a project.'],
  ]
  const show = (mode: Modal) => {
    if (mode === 'note' || mode === 'project') return true
    if (!active.length) return false
    if (mode === 'suite') return active.some((p) => managed(p, ws.actor))
    if (mode === 'access') return admins(ws.actor)
    return true
  }
  return (
    <ModalFrame title="Create">
      <div className="command-stack">
        {choices
          .filter(([k]) => show(k))
          .map(([k, Icon, title, description]) => (
            <button key={k} type="button" className="menu-row" onClick={() => open(k)}>
              <Icon size={17} />
              <span>
                <b>{title}</b>
                <small>{description}</small>
              </span>
              <ChevronRight size={15} />
            </button>
          ))}
        {!active.length && (
          <p className="muted notice-note">Create a project to plan work and run checks.</p>
        )}
      </div>
    </ModalFrame>
  )
}
type Choice = { id: string; title: string; info: string; icon: LucideIcon; action: () => void }
function Finder() {
  const { catalog, go, open, ws, queryDraft } = useApp()
  const [text, set] = useState(''),
    [active, setActive] = useState(0)
  const q = useDebounce(text.trim(), 150)
  const ref = useRef<HTMLDivElement>(null)
  const remote = useRemote(
    async () => {
      if (!q) return [] as Choice[]
      const specs: [string, View, LucideIcon][] = [
        ['work', 'task', ListChecks],
        ['workflows', 'workflow', Workflow],
        ['projects', 'project', Folder],
        ['notes', 'note', FileText],
        ['suites', 'suite', ShieldCheck],
        ['runs', 'run', CircleCheck],
        ['sessions', 'sessions', Terminal],
      ]
      const rows = await Promise.all(specs.map(([op]) => api.read(op, { q, limit: 5 })))
      return specs.flatMap(([op, view, icon], i) =>
        rows[i]!.items.map((row: Row): Choice => ({
          id: op + row.id,
          title: row.title || row.name || row.subject,
          icon,
          info:
            sections[view] +
            (op === 'projects' ? '' : ' · ' + (op === 'sessions' ? row.agent_name : catalog(row.project))),
          action: () =>
            go(
              op === 'sessions' ? 'task' : view,
              op === 'suites' ? row.slug : op === 'sessions' ? row.task : row.id,
              { project: op === 'projects' ? row.id : row.project || '' },
            ),
        })),
      )
    },
    'find:' + q,
    false,
  )
  const lower = text.toLowerCase()
  const routes: View[] = [
    'overview',
    'projects',
    'work',
    'notes',
    'graph',
    'review',
    'sessions',
    'handoffs',
    'agents',
    'standards',
    'runs',
    'tools',
    'rollouts',
    'workflows',
    'activity',
    'analytics',
    'changes',
    'map',
    'settings',
  ]
  if (ws.actor.personal) routes.push('spaces')
  if (admins(ws.actor)) routes.push('monitor')
  const choices: Choice[] = [
    ...(q && q === text.trim() ? remote.data || [] : []),
    { id: 'new', title: 'Create', icon: Plus, info: 'C', action: () => open('new') },
    ...(ws.projects.length
      ? [
          {
            id: 'find',
            title: 'Project search',
            icon: ArrowRight,
            info: text.trim() ? 'Search in project' : 'Go to',
            action: () => {
              queryDraft.current = text.trim()
              go('find')
            },
          },
        ]
      : []),
    ...routes
      .filter((v) => sections[v].toLowerCase().includes(lower))
      .map((v) => ({ id: v, title: sections[v], icon: ArrowRight, info: 'Go to', action: () => go(v) })),
  ].filter((r) => r.id !== 'new' || r.title.toLowerCase().includes(lower))
  useEffect(() => {
    setActive(0)
  }, [q, text, remote.data])
  useEffect(() => {
    ref.current?.querySelector('[data-active=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return (
    <ModalFrame title="Search workspace" wide>
      <div
        className="finder"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setActive((n) =>
              !choices.length
                ? 0
                : (n + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length,
            )
          }
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
            e.preventDefault()
            choices[active]?.action()
          }
        }}
      >
        <SearchBox
          value={text}
          set={(v) => set(v.slice(0, 128))}
          placeholder="Find work, projects, notes, sessions or checks"
        />
        <div className="find-list" ref={ref}>
          {remote.error && <Failure message={remote.error} reload={remote.reload} />}
          {remote.loading && q && <Wait />}
          {choices.map((r, i) => (
            <button
              data-active={active === i}
              type="button"
              onFocus={() => setActive(i)}
              className="menu-row"
              key={r.id}
              onClick={r.action}
            >
              <r.icon size={15} />
              <span className="truncate">{r.title}</span>
              <small className="truncate">{r.info}</small>
            </button>
          ))}
          {!choices.length && !remote.loading && (
            <Empty compact title="No matching results" description="Try a page name or another keyword." />
          )}
        </div>
        <div className="shortcut-line">
          <small>↑ ↓ Navigate</small>
          <small>Enter to open</small>
          <small>Esc to close</small>
        </div>
      </div>
    </ModalFrame>
  )
}
function Alerts() {
  const { unread, feed, ws, seen, go } = useApp()
  const [mode, set] = useState(unread.length ? 'new' : 'recent')
  const items = mode === 'new' ? unread : feed.filter((e) => interested(ws, e))
  return (
    <ModalFrame title="Notifications" wide>
      <div className="alerts">
        <div className="flex between wrap">
          <Segments
            options={[
              ['new', 'Unread · ' + unread.length],
              ['recent', 'Recent'],
            ]}
            value={mode}
            change={set}
            label="View notifications"
          />
          <Button small variant="ghost" icon={CheckCheck} disabled={!unread.length} onClick={seen}>
            Mark all read
          </Button>
        </div>
        <div className="alert-list">
          {items.length ? (
            <EventFeed brief items={items} />
          ) : (
            <Empty
              icon={Bell}
              title="All caught up"
              description="Updates from other people and agents will appear here."
            />
          )}
        </div>
      </div>
      <div className="dialog-footer between">
        <Button icon={Settings2} variant="ghost" onClick={() => go('settings', 'notifications')}>
          Preferences
        </Button>
        <Button onClick={() => go('activity', undefined, { project: '' })}>All activity</Button>
      </div>
    </ModalFrame>
  )
}
function Shortcuts() {
  const { go } = useApp()
  return (
    <ModalFrame title="Help & shortcuts">
      <div className="key-list">
        {[
          [navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K', 'Search the workspace'],
          ['/', 'Open search'],
          ['C', 'Create'],
          ['[', 'Toggle sidebar'],
          ['?', 'Help and shortcuts'],
          [navigator.platform.includes('Mac') ? '⌘ Enter' : 'Ctrl Enter', 'Submit a form'],
          ['Esc', 'Close dialog'],
        ].map(([key, action]) => (
          <div className="flex between" key={key}>
            <span>{action}</span>
            <kbd>{key}</kbd>
          </div>
        ))}
      </div>
      <div className="dialog-footer between">
        <a className="inline" href="https://docs.admetos.si/poggle" target="_blank" rel="noreferrer">
          <BookOpen size={14} />
          Poggle docs
          <ArrowUpRight size={13} />
        </a>
        <Button onClick={() => go('map')}>Product map</Button>
        <Button onClick={() => go('settings', 'agents')} icon={Terminal}>
          Agent setup
        </Button>
      </div>
    </ModalFrame>
  )
}
