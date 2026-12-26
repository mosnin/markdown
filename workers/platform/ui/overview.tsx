import { useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  ClipboardCheck,
  FilePlus,
  FolderPlus,
  Search,
  Terminal,
} from 'lucide-react'
import { useApp, useRead } from './use'
import {
  Button,
  Empty,
  IconButton,
  Load,
  PageTitle,
  SearchBox,
  Select,
  Status,
  Subhead,
  When,
} from './parts'
import { money, number, relative, type Row } from './types'

const series: Record<string, { events: string[]; label: string }> = {
  sessions: { label: 'Sessions', events: ['session.started'] },
  accepted: { label: 'Accepted', events: ['work.accepted', 'review.accept'] },
  blocked: { label: 'Blocked', events: ['work.blocked'] },
  handoffs: { label: 'Handoffs', events: ['work.handoff'] },
  checks: { label: 'Checks', events: ['verification.pass', 'verification.fail', 'verification.hold'] },
}
const dayMs = 86400000
const dayLabel = (iso: string, short = false) =>
  new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(short ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  })
type Point = { day: string; value: number }
const sum = (list: Point[]) => list.reduce((n, d) => n + d.value, 0)
export function Trend({ data, label }: { data: Point[]; label: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const peak = Math.max(1, ...data.map((x) => x.value))
  const step = Math.max(1, Math.ceil(peak / 4))
  const ceiling = 4 * step
  const w = 1000,
    h = 172
  const points = data.map((item, i) => ({
    x: (i * w) / Math.max(data.length - 1, 1),
    y: h - (h * item.value) / ceiling,
  }))
  const path = points
    .map((p, i) => {
      if (!i) return 'M' + p.x + ' ' + p.y
      const prev = points[i - 1]!,
        dx = (p.x - prev.x) * 0.34
      return `C${prev.x + dx} ${prev.y} ${p.x - dx} ${p.y} ${p.x} ${p.y}`
    })
    .join(' ')
  const highlight = hover === null ? null : points[hover]
  const item = hover === null ? null : data[hover]
  return (
    <div className="chart" aria-label={label + ' per day, UTC'} role="group">
      <div
        className="plot"
        onPointerLeave={() => setHover(null)}
        onPointerMove={(e) => {
          const { left, width } = e.currentTarget.getBoundingClientRect()
          setHover(
            Math.max(
              0,
              Math.min(data.length - 1, Math.round(((e.clientX - left) / width) * (data.length - 1))),
            ),
          )
        }}
      >
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="rule" style={{ bottom: i * 25 + '%' }}>
            <b>{number(i * step)}</b>
          </div>
        ))}
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="plot-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart)" stopOpacity=".25" />
              <stop offset="100%" stopColor="var(--chart)" stopOpacity=".01" />
            </linearGradient>
          </defs>
          <path d={path + ' L' + w + ' ' + h + ' L0 ' + h + ' Z'} fill="url(#plot-fill)" />
          <path
            d={path}
            stroke="var(--chart)"
            strokeWidth="1.8"
            fill="none"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
        </svg>
        {points.map((p, i) => (
          <button
            className="plot-target"
            key={i}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
            style={{ left: (p.x / w) * 100 + '%', top: (p.y / h) * 100 + '%' }}
            aria-label={dayLabel(data[i]!.day) + ', ' + data[i]!.value + ' ' + label.toLowerCase()}
            type="button"
            onClick={() => setHover(i)}
          />
        ))}
        {highlight && item && (
          <div className="cross" style={{ left: (highlight.x / w) * 100 + '%' }}>
            <span className="point" style={{ top: (highlight.y / h) * 100 + '%' }} />
            <span className={'tip' + (highlight.x > w * 0.58 ? ' flip-tip' : '')}>
              {dayLabel(item.day, true)}
              <b>
                {number(item.value)} {label.toLowerCase()}
              </b>
            </span>
          </div>
        )}
        <div className="xaxis">
          {Array.from({ length: 7 }, (_, i) => Math.round((i * (data.length - 1)) / 6)).map((idx, i) => (
            <span key={i}>{dayLabel(data[idx]!.day, true)}</span>
          ))}
        </div>
      </div>
    </div>
  )
}
export function SessionTable({ items, handoffs = false }: { items: Row[]; handoffs?: boolean }) {
  const { go, catalog } = useApp()
  return (
    <div className="table-frame">
      <table className="list-table sessions">
        <thead>
          <tr>
            <th>{handoffs ? 'Handoff' : 'Session'}</th>
            <th className="hide-small">Project</th>
            <th className="tablet">Worker</th>
            <th className="desktop">{handoffs ? 'Next step' : 'Checkpoint'}</th>
            <th>State</th>
            <th className="tablet right">Last active</th>
          </tr>
        </thead>
        <tbody>
          {items.map((s) => (
            <tr
              key={s.id}
              data-record={s.id}
              onClick={() => go('task', s.task, { project: s.project, session: s.id })}
            >
              <td className="subject">
                <button type="button" className="table-link" title={s.title}>
                  {s.title}
                </button>
                <span className="mobile-only">
                  {s.agent_name} · {relative(s.updated)}
                </span>
              </td>
              <td className="hide-small">{catalog(s.project)}</td>
              <td className="tablet">
                <span className="worker">
                  <Terminal size={13} />
                  {s.agent_name}
                </span>
              </td>
              <td className="desktop" title={(handoffs ? s.next_step : s.last_note) || ''}>
                {s.has_history && !handoffs ? (
                  <button
                    className="inline-link"
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      go('transcript', s.id, { project: s.project })
                    }}
                  >
                    Session history
                  </button>
                ) : (
                  (handoffs ? s.next_step : s.last_note) || '—'
                )}
              </td>
              <td>
                <Status state={s.state} />
              </td>
              <td className="right tablet">
                <When at={s.updated} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
function ChartSection({
  days,
  setDays,
  analytics,
}: {
  days: number
  setDays: (days: number) => void
  analytics: boolean
}) {
  const { project, go, play } = useApp()
  const [metric, setMetric] = useState('sessions')
  const data = useRead('analytics', { project: project?.id, days: days * 2 })
  return (
    <Load data={data}>
      {(r) => {
        const end = Date.parse(r.until)
        const all = Object.fromEntries(
          Object.entries(series).map(([key, s]) => [
            key,
            Array.from({ length: days * 2 }, (_, i) => {
              const day = new Date(end - (days * 2 - i - 1) * dayMs).toISOString().slice(0, 10)
              const value = r.series
                .filter((row: Row) => row.day === day && s.events.includes(row.event))
                .reduce((n: number, b: Row) => n + b.n, 0)
              return { day, value }
            }),
          ]),
        ) as Record<string, Point[]>
        const selected = all[metric]!
        const now = sum(selected.slice(days)),
          then = sum(selected.slice(0, days))
        const diff = then ? Math.round(((now - then) * 100) / then) : 0
        return (
          <section className="chart-block">
            <div className="metric-row">
              <div className="big-metric">
                <strong>{number(now)}</strong>
                <span>{series[metric]!.label.toLowerCase()}</span>
                {!!then && (
                  <small title={'Previous ' + days + ' days had ' + number(then)}>
                    {diff > 0 ? '+' : ''}
                    {diff}%
                  </small>
                )}
              </div>
              <div className="actions">
                <Select
                  label="Date range"
                  value={String(days)}
                  change={(s) => {
                    setDays(+s)
                    play('radio-select')
                  }}
                  options={[
                    ['7', 'Last 7 days'],
                    ['14', 'Last 14 days'],
                    ['30', 'Last 30 days'],
                  ]}
                />
                {!analytics && (
                  <IconButton
                    icon={ArrowUpRight}
                    size={17}
                    label="View analytics"
                    onClick={() => go('analytics')}
                  />
                )}
              </div>
            </div>
            <div className="chart-legend">
              {Object.entries(series).map(([key, s]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={metric === key}
                  onClick={() => {
                    setMetric(key)
                    play('radio-select')
                  }}
                >
                  {s.label}
                  <span>{number(sum(all[key]!.slice(days)))}</span>
                </button>
              ))}
            </div>
            <Trend data={selected.slice(days)} label={series[metric]!.label} />
          </section>
        )
      }}
    </Load>
  )
}
function Recent() {
  const { go, project } = useApp()
  const [show, setShow] = useState(false),
    [q, setQ] = useState('')
  const data = useRead('sessions', { project: project?.id, limit: 9, q })
  return (
    <section>
      <Subhead title="Sessions">
        <IconButton
          icon={Search}
          size={15}
          label="Search recent sessions"
          onClick={() => {
            setShow(!show)
            setQ('')
          }}
        />
        <Button small variant="ghost" onClick={() => go('sessions')}>
          View all <ArrowUpRight size={14} />
        </Button>
      </Subhead>
      {show && (
        <div className="toolbar">
          <SearchBox focus value={q} set={setQ} placeholder="Session or worker" />
        </div>
      )}
      <Load data={data}>
        {(r) =>
          !r.items.length ? (
            <Empty
              compact
              title={q ? 'No matching sessions' : 'No sessions yet'}
              description={
                q ? 'Try another worker or task.' : 'Start an assignment or give an agent project access.'
              }
            >
              <Button onClick={() => go('work')}>Open work</Button>
            </Empty>
          ) : (
            <SessionTable items={r.items} />
          )
        }
      </Load>
    </section>
  )
}
function AnalyticsDetail({ days }: { days: number }) {
  const { project, go, ws } = useApp()
  const usage = useRead('analytics', { project: project?.id, days })
  return (
    <Load data={usage}>
      {(r) => {
        const count = (event: string) =>
          r.series.filter((b: Row) => b.event === event).reduce((n: number, b: Row) => n + b.n, 0)
        const pass = count('verification.pass'),
          fail = count('verification.fail'),
          hold = count('verification.hold'),
          total = pass + fail + hold
        return (
          <>
            <div className="stat-line">
              <div>
                <span>Reported tokens</span>
                <strong>{number(r.usage.tokens)}</strong>
              </div>
              <div>
                <span>Reported cost</span>
                <strong>{money(r.usage.cents)}</strong>
              </div>
              <div>
                <span>Expired leases</span>
                <strong>{number(count('session.expired'))}</strong>
              </div>
              <div>
                <span>Returned by reviewers</span>
                <strong>{number(count('review.return'))}</strong>
              </div>
            </div>
            <Subhead title="Verification outcomes">
              <Button variant="ghost" small onClick={() => go('runs')}>
                Evidence <ArrowUpRight size={14} />
              </Button>
            </Subhead>
            {total ? (
              <>
                {(['pass', 'hold', 'fail'] as const).map((s, i) => (
                  <div key={s} className="bar-row">
                    <Status state={s} />
                    <progress value={[pass, hold, fail][i]} max={total} />
                    <b>{number([pass, hold, fail][i])}</b>
                  </div>
                ))}
                <p className="muted meta-note">
                  Includes manual submissions with no automated verdict. Totals use UTC days.
                </p>
              </>
            ) : (
              <Empty compact title="No verification runs in this period" />
            )}
            <Subhead title="Current workload" />
            <div className="count-list">
              {['queued', 'active', 'blocked', 'review', 'accepted', 'cancelled'].map((s) => (
                <button
                  type="button"
                  key={s}
                  onClick={() => go('work', undefined, { state: s, project: project?.id })}
                >
                  <Status state={s} />
                  <span>{number(ws.counts[s])}</span>
                </button>
              ))}
            </div>
          </>
        )
      }}
    </Load>
  )
}
export function Overview({ analytics = false }: { analytics?: boolean }) {
  const { ws, prefs, go, open, project } = useApp()
  const [days, setDays] = useState<number>(prefs.digestDays)
  const count = ws.projects.filter((p) => p.status === 'active').length
  const title = analytics
    ? 'Analytics'
    : project
      ? project.name
      : 'Welcome back, ' + (ws.actor.name.split(' ')[0] || 'there')
  const plural = (n: number, s: string) => number(n) + ' ' + s + (n === 1 ? '' : 's')
  const meta = (
    <>
      {' '}
      {project
        ? project.status === 'active'
          ? 'Active project'
          : 'Paused project'
        : plural(count, 'project')}
      <i>/</i>
      {plural(ws.activity.actors, 'worker')}
      <i>/</i>
      {plural(ws.activity.active || 0, 'active session')}
    </>
  )
  if (!analytics && !ws.projects.length)
    return (
      <>
        <PageTitle
          title={'Welcome, ' + (ws.actor.name.split(' ')[0] || 'there')}
          meta="Your workspace is ready."
        />
        <section className="start-list">
          <Subhead title="Start working" />
          <button onClick={() => open('project')} type="button">
            <FolderPlus />
            <span>
              <b>Create a project</b>
              <small>Set a goal, a spending limit and how much work can run at once.</small>
            </span>
            <ArrowRight />
          </button>
          <button onClick={() => open('note')} type="button">
            <FilePlus />
            <span>
              <b>Write a private note</b>
              <small>Keep it to yourself, or share an excerpt when you have a project.</small>
            </span>
            <ArrowRight />
          </button>
          {ws.actor.personal && (
            <button onClick={() => go('spaces')} type="button">
              <FilePlus />
              <span>
                <b>Open Personal Spaces</b>
                <small>Read your archived pages and resume from a checkpoint.</small>
              </span>
              <ArrowRight />
            </button>
          )}
          <button onClick={() => go('settings', 'workspace')} type="button">
            <ClipboardCheck />
            <span>
              <b>Check workspace rules</b>
              <small>See which work needs review and who can assign agents.</small>
            </span>
            <ArrowRight />
          </button>
        </section>
      </>
    )
  return (
    <>
      <PageTitle title={title} meta={meta} />
      <ChartSection days={days} setDays={setDays} analytics={analytics} />
      {analytics ? <AnalyticsDetail days={days} /> : <Recent />}
    </>
  )
}
