import { sourceIcon } from './source-text'
import { useState, type ReactNode } from 'react'
import {
  ChevronRight,
  Folder,
  LockKeyhole,
  ScrollText,
  ShieldCheck,
  Terminal,
  UserRound,
} from 'lucide-react'
import { useApp, destination, eventTitle } from './use'
import { Copy, Identifier, Priority, Status, When } from './parts'
import { initials, money, number, short, type Feed, type Row } from './types'

export type Column = {
  name: string
  show: (r: Row) => ReactNode
  width?: string
  hide?: 'desktop' | 'tablet' | 'hide-small'
  right?: boolean
}
export function Records({
  items,
  columns,
  open,
  id,
  subject,
  summary,
  icon,
  heading = 'Name',
  className = '',
}: {
  items: Row[]
  columns: Column[]
  open: (r: Row) => void
  id?: (r: Row) => string
  subject: (r: Row) => string
  summary?: (r: Row) => ReactNode
  icon?: (r: Row) => ReactNode
  heading?: string
  className?: string
}) {
  const colClass = (c: Column) => [c.hide, c.right ? 'right' : ''].filter(Boolean).join(' ')
  return (
    <div className="table-frame">
      <table className={'list-table records ' + className}>
        <thead>
          <tr>
            <th>{heading}</th>
            {columns.map((c) => (
              <th key={c.name} className={colClass(c)} style={{ width: c.width }}>
                {c.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((r) => (
            <tr data-record={id ? id(r) : r.id} key={id ? id(r) : r.id} onClick={() => open(r)}>
              <td className="subject">
                <div className="subject-line">
                  {icon?.(r)}
                  <button className="table-link" type="button" title={subject(r)}>
                    {subject(r)}
                  </button>
                </div>
                {summary && <span className="mobile-only">{summary(r)}</span>}
              </td>
              {columns.map((c) => (
                <td className={colClass(c)} key={c.name}>
                  {c.show(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
export const lastChange = (name = 'Updated', key = 'updated'): Column => ({
  name,
  width: '10%',
  hide: 'tablet',
  right: true,
  show: (r) => <When at={r[key]} />,
})
export const projectColumn = (catalog: (p: string) => string): Column => ({
  name: 'Project',
  width: '20%',
  hide: 'hide-small',
  show: (r) => catalog(r.project),
})
export const stateColumn: Column = {
  name: 'State',
  width: '120px',
  show: (r) => <Status state={r.state} />,
}
export const workerName = (s: string) =>
  s.startsWith('agent:') ? 'Agent ' + short(s) : 'Member ' + short(s.split(':')[1])
export function ProjectTable({ items }: { items: Row[] }) {
  const { go } = useApp()
  return (
    <Records
      items={items}
      open={(p) => go('project', p.id, { project: p.id })}
      heading="Project"
      subject={(p) => p.name}
      icon={() => <Folder size={14} />}
      summary={(p) => p.accepted + ' of ' + p.tasks + ' accepted'}
      columns={[
        {
          name: 'Progress',
          width: '21%',
          hide: 'hide-small',
          show: (p) => (
            <div className="project-progress">
              <progress aria-label="Accepted work" value={p.accepted} max={p.tasks || 1} />
              <span>
                {number(p.accepted)} / {number(p.tasks)}
              </span>
            </div>
          ),
        },
        { name: 'Active', width: '11%', hide: 'tablet', show: (p) => p.active + ' / ' + p.max_active },
        {
          name: 'Spend',
          width: '14%',
          hide: 'desktop',
          show: (p) => money(p.spent) + (p.budget ? ' / ' + money(p.budget) : ''),
        },
        { ...stateColumn, show: (p) => <Status state={p.status} /> },
        lastChange(),
      ]}
    />
  )
}
export function WorkTable({
  items,
  narrow = false,
  review = false,
}: {
  items: Row[]
  narrow?: boolean
  review?: boolean
}) {
  const { go, catalog } = useApp()
  const state = (r: Row) => (r.state === 'queued' ? (r.ready ? 'ready' : 'waiting') : r.state)
  const columns: Column[] = []
  if (!narrow) columns.push(projectColumn(catalog))
  if (!narrow)
    columns.push({
      name: review ? 'Standard' : 'Skill',
      width: '14%',
      hide: 'desktop',
      show: (r) => (review ? r.suite || 'Human' : r.skill || 'Any'),
    })
  if (!narrow)
    columns.push({
      name: 'Due',
      width: '12%',
      hide: 'tablet',
      show: (r) =>
        r.deadline ? (
          <span
            className={
              r.deadline < Date.now() && !['accepted', 'cancelled'].includes(r.state) ? 'error' : ''
            }
          >
            <When at={r.deadline} />
          </span>
        ) : (
          '—'
        ),
    })
  columns.push(
    {
      ...stateColumn,
      show: (r) =>
        r.reproduction === 'pending' ? (
          <Status state="waiting" label="Witness" />
        ) : (
          <Status state={state(r)} />
        ),
    },
    lastChange(),
  )
  return (
    <Records
      className="work-records"
      heading="Task"
      items={items}
      subject={(r) => r.title}
      icon={(r) => <Priority value={r.priority} />}
      open={(r) => go('task', r.id, { project: r.project })}
      summary={(r) => [catalog(r.project), r.skill].filter(Boolean).join(' · ')}
      columns={columns}
    />
  )
}
export function NoteTable({ items }: { items: Row[] }) {
  const { go, catalog } = useApp()
  return (
    <Records
      items={items}
      open={(n) => go('note', n.id, { project: n.project || '' })}
      heading="Note"
      icon={(n) => {
        const Icon = n.project ? sourceIcon(n.kind) : LockKeyhole
        return <Icon size={14} />
      }}
      subject={(n) => n.title}
      summary={(n) => catalog(n.project)}
      columns={[
        {
          name: 'Preview',
          width: '28%',
          hide: 'tablet',
          show: (n) => (n.filename ? n.filename + ' · ' + n.format : n.preview),
        },
        { ...projectColumn(catalog), name: 'Audience' },
        { name: 'Revision', width: '84px', show: (n) => 'v' + n.version },
        lastChange('Updated', 'created'),
      ]}
    />
  )
}
export function SuiteTable({ items }: { items: Row[] }) {
  const { go, catalog } = useApp()
  return (
    <Records
      items={items}
      open={(s) => go('suite', s.slug, { project: s.project })}
      heading="Standard"
      subject={(s) => s.name}
      icon={() => <ShieldCheck size={14} />}
      summary={(s) => catalog(s.project)}
      columns={[
        { ...projectColumn(catalog), width: '23%' },
        { name: 'Key', width: '18%', hide: 'tablet', show: (s) => <code>{s.slug}</code> },
        { name: 'Revision', width: '84px', show: (s) => 'v' + s.version },
        lastChange('Published', 'created'),
      ]}
    />
  )
}
export function RunTable({ items }: { items: Row[] }) {
  const { go, catalog } = useApp()
  return (
    <Records
      items={items}
      open={(r) => go('run', r.id, { project: r.project })}
      heading="Source"
      subject={(r) => r.subject}
      icon={() => <ScrollText size={14} />}
      summary={(r) => (r.suite ? r.suite + ' · v' + r.suite_version : 'Human review')}
      columns={[
        projectColumn(catalog),
        {
          name: 'Standard',
          width: '16%',
          hide: 'tablet',
          show: (r) => (r.suite ? r.suite + ' · v' + r.suite_version : 'Human review'),
        },
        { name: 'Verdict', width: '100px', show: (r) => <Status state={r.verdict} /> },
        lastChange('Checked', 'created'),
      ]}
    />
  )
}
export function AgentTable({ items }: { items: Row[] }) {
  const { go, project } = useApp()
  return (
    <Records
      items={items}
      open={(r) => go('sessions', undefined, { project: project?.id, actor: r.actor, worker: r.name })}
      heading="Worker"
      subject={(r) => r.name || workerName(r.actor)}
      id={(r) => r.actor}
      icon={(r) => (r.actor.startsWith('agent:') ? <Terminal size={14} /> : <UserRound size={14} />)}
      summary={(r) => number(r.sessions) + ' sessions · ' + money(r.cents)}
      columns={[
        {
          name: 'Identity',
          width: '17%',
          hide: 'desktop',
          show: (r) => (
            <code title={r.actor}>
              {r.actor.startsWith('agent:') ? 'Agent' : 'Person'} · {short(r.actor.split(':').at(-1))}
            </code>
          ),
        },
        { name: 'Sessions', width: '11%', hide: 'hide-small', show: (r) => number(r.sessions) },
        {
          name: 'Active',
          width: '76px',
          show: (r) => <span className={r.active ? 'accent' : ''}>{number(r.active)}</span>,
        },
        { name: 'Tokens', width: '13%', hide: 'tablet', show: (r) => number(r.tokens) },
        { name: 'Cost', width: '12%', hide: 'hide-small', show: (r) => money(r.cents) },
        lastChange('Last active'),
      ]}
    />
  )
}
export function EventFeed({ items, brief = false }: { items: Feed[]; brief?: boolean }) {
  const { catalog, go, ws } = useApp()
  const [selected, set] = useState(0)
  return (
    <div className={'event-feed' + (brief ? ' brief' : '')}>
      {items.map((e, i) => {
        const day = (entry: Feed) =>
          new Date(entry.created).toLocaleDateString('en-US', {
            timeZone: ws.preferences.timezone,
            month: 'long',
            day: 'numeric',
            year: 'numeric',
          })
        const fresh = e.seq > ws.read && ws.actor.actor !== e.actor
        const title = eventTitle(e)
        const related = e.detail.name ?? e.detail.title ?? e.detail.reason ?? e.detail.slug
        return (
          <div key={e.seq}>
            {!brief && (!i || day(items[i - 1]!) !== day(e)) && (
              <div className="day-separator">{day(e)}</div>
            )}
            <div className={'event-line' + (fresh ? ' fresh' : '')}>
              <button onClick={() => destination(e, go)} type="button" className="event-body">
                <i className="avatar">{initials(e.name)}</i>
                <span className="event-copy">
                  <span>
                    <b>{title}</b>
                    {related && <> · {String(related).slice(0, 160)}</>}
                  </span>
                  <small>
                    {e.name}
                    {e.project ? ' · ' + catalog(e.project) : ''}
                    {!brief && e.ref.includes('_') ? ' · ' + short(e.ref) : ''}
                  </small>
                </span>
                <When at={e.created} />
              </button>
              {!brief && (
                <button
                  className="icon-button"
                  type="button"
                  aria-label={'Details for event ' + e.seq}
                  aria-expanded={e.seq === selected}
                  onClick={() => set(e.seq === selected ? 0 : e.seq)}
                >
                  <ChevronRight size={15} />
                </button>
              )}
            </div>
            {!brief && e.seq === selected && (
              <div className="event-info">
                <div className="inline wrap">
                  <b>Event {e.seq}</b>
                  <code>{e.kind}</code>
                  <When full at={e.created} />
                </div>
                <div className="inline wrap">
                  Request <Identifier id={e.request} />
                </div>
                <div className="inline wrap">
                  Actor <Identifier id={e.actor} />
                </div>
                <div className="inline wrap">
                  Object <Identifier id={e.ref} />
                </div>
                {!!Object.keys(e.detail).length && <pre>{JSON.stringify(e.detail, null, 2)}</pre>}
                <Copy label="Copy event JSON" value={JSON.stringify(e, null, 2)} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
