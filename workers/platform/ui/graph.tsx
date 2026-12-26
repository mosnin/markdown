import { Trace } from './trace'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  Download,
  FileText,
  GitBranch,
  ListPlus,
  LocateFixed,
  Minus,
  Network,
  Plus,
  ShieldCheck,
  Waypoints,
  X,
} from 'lucide-react'
import { useApp, useRead } from './use'
import { short, type Row } from './types'
import {
  Button,
  Empty,
  Failure,
  IconButton,
  Identifier,
  Load,
  PageTitle,
  Pager,
  Priority,
  SearchBox,
  Segments,
  Select,
  Status,
} from './parts'
import { downloadJson } from './lists'

type Node = { x: number; y: number; level: number; id: string; task: Row }
type Edge = { task: string; requires: string }
const w = 218,
  h = 74,
  dy = h + 18,
  dx = w + 63,
  left = 17,
  top = 19
// Tasks may only depend on previously created work. Page boundaries are
// explicit. A parent on another page is labelled in the inspector.
export function arrange(items: Row[], edges: Edge[]) {
  const incoming = new Map<string, string[]>(),
    outgoing = new Map<string, string[]>()
  for (const e of edges) {
    if (!incoming.has(e.task)) incoming.set(e.task, [])
    if (!outgoing.has(e.requires)) outgoing.set(e.requires, [])
    incoming.get(e.task)!.push(e.requires)
    outgoing.get(e.requires)!.push(e.task)
  }
  const columns: Node[][] = []
  const nodes = new Map<string, Node>()
  for (const t of items) {
    const earlier = (incoming.get(t.id) || []).map((key) => nodes.get(key)).filter((x): x is Node => !!x)
    const level = earlier.length ? Math.max(...earlier.map((v) => v.level)) + 1 : 0
    const node: Node = { id: t.id, x: left + level * dx, level, y: 0, task: t }
    nodes.set(t.id, node)
    ;(columns[level] ??= []).push(node)
  }
  let max = 0
  for (const column of columns) {
    const preferred = (n: Node) => {
      const parents = (incoming.get(n.id) || []).map((x) => nodes.get(x)).filter((v): v is Node => !!v)
      if (!parents.length) return (outgoing.get(n.id)?.length ?? 0) ? 0 : 100000
      return parents.reduce((sum, p) => sum + p.y, 0) / parents.length
    }
    column.sort((a, b) => preferred(a) - preferred(b))
    let y = top
    for (const node of column) {
      const aim = preferred(node)
      node.y = Math.max(y, aim >= 100000 ? top : aim)
      max = Math.max(max, node.y + h)
      y = node.y + dy
    }
  }
  return {
    nodes,
    columns,
    incoming,
    outgoing,
    width: Math.max(0, (columns.length - 1) * dx + w + left * 2),
    height: max + top,
  }
}
type Layout = ReturnType<typeof arrange>
type Selection = {
  layout: Layout
  focus: string
  select: (task: string) => void
  items: Row[]
  edges: Edge[]
  term: string
}
function Diagram({ layout, focus, select, edges, term }: Selection) {
  const [zoom, scale] = useState(1)
  const area = useRef<HTMLDivElement>(null)
  const center = (id: string) => {
    const n = layout.nodes.get(id),
      a = area.current
    if (a && n)
      a.scrollTo({
        left: (n.x + w / 2) * zoom - a.clientWidth / 2,
        top: (n.y + h / 2) * zoom - a.clientHeight / 2,
        behavior: 'instant',
      })
  }
  useEffect(() => {
    center(focus)
  }, [focus, zoom])

  return (
    <div className="diagram-wrap">
      <div className="diagram-toolbar">
        <span>Prerequisite</span>
        <ArrowRight size={13} />
        <span>Dependent</span>
        <span className="grow" />
        <IconButton
          label="Zoom out"
          size={15}
          icon={Minus}
          disabled={zoom <= 0.6}
          onClick={() => scale((x) => Math.max(0.6, x - 0.2))}
        />
        <button type="button" title="Reset zoom" onClick={() => scale(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <IconButton
          label="Zoom in"
          size={15}
          icon={Plus}
          disabled={zoom >= 1.4}
          onClick={() => scale((x) => Math.min(1.4, x + 0.2))}
        />
        <IconButton
          icon={LocateFixed}
          label="Center selected task"
          size={15}
          onClick={() => center(focus)}
        />
      </div>
      <div ref={area} className="diagram-area" role="region" aria-label="Task dependencies" tabIndex={0}>
        <div
          style={{
            width: layout.width * zoom,
            height: layout.height * zoom,
            position: 'relative',
            margin: '0 auto',
          }}
        >
          <div
            className="diagram-zoom"
            style={{ width: layout.width, height: layout.height, transform: 'scale(' + zoom + ')' }}
          >
            <svg width={layout.width} height={layout.height} aria-hidden="true">
              {edges.map((e) => {
                const from = layout.nodes.get(e.requires),
                  to = layout.nodes.get(e.task)
                if (!from || !to) return null
                const x = from.x + w,
                  y = from.y + h / 2,
                  b = to.x,
                  c = to.y + h / 2
                const active = e.task === focus || e.requires === focus
                return (
                  <g key={e.task + e.requires} className={active ? 'edge selected' : 'edge'}>
                    <path d={`M${x} ${y} C${x + 37} ${y} ${b - 37} ${c} ${b - 4} ${c}`} />
                    <path d={`M${b - 8} ${c - 4} l4 4 -4 4`} />
                  </g>
                )
              })}
            </svg>
            {Array.from(layout.nodes.values()).map((n) => {
              const t = n.task,
                selected = focus === n.id
              const matched = !term || t.title.toLowerCase().includes(term) || t.id.includes(term)
              return (
                <button
                  className={'diagram-node' + (!matched ? ' dim' : '')}
                  type="button"
                  key={n.id}
                  aria-pressed={selected}
                  data-record={n.id}
                  style={{ left: n.x, top: n.y, width: w, height: h }}
                  onClick={() => select(n.id)}
                  title={t.title}
                >
                  <div className="subject-line">
                    <Priority value={t.priority} />
                    <b className="truncate">{t.title}</b>
                  </div>
                  <div className="flex between">
                    <Status state={displayState(t)} />
                    <small>v{t.version}</small>
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
function displayState(t: Row) {
  return t.state === 'queued' && t.unmet ? 'waiting' : t.state
}
function GraphList({ items, focus, select, term, layout }: Selection) {
  const found = items.filter((t) => t.title.toLowerCase().includes(term) || t.id.includes(term))
  return (
    <div className="graph-list">
      {found.map((t) => (
        <button
          key={t.id}
          className="graph-item"
          type="button"
          data-record={t.id}
          onClick={() => select(t.id)}
          aria-pressed={focus === t.id}
        >
          <div>
            <div className="subject-line">
              <Priority value={t.priority} />
              <b>{t.title}</b>
            </div>
            <small>
              {layout.incoming.get(t.id)?.length || 0} prerequisites · {t.unmet} unresolved · v{t.version}
            </small>
          </div>
          <Status state={displayState(t)} />
        </button>
      ))}
      {!found.length && <Empty compact title="No matching tasks on this page" />}
    </div>
  )
}
function Inspector({
  layout,
  focus,
  select,
  data,
  scope,
}: {
  layout: Layout
  focus: string
  select: (id: string) => void
  data: Row
  scope: (id: string) => void
}) {
  const { go, open, ws } = useApp()
  const t = layout.nodes.get(focus)?.task
  const project = data.project
  const proof = data.proofs.find((x: Row) => x.task === focus)
  const inputs = data.inputs.filter((x: Row) => x.task === focus)
  if (!t) return <Empty compact title="Select work" />
  const related = (id: string) => (
    <button
      type="button"
      key={id}
      className="graph-related"
      onClick={() => (layout.nodes.has(id) ? select(id) : go('task', id, { project }))}
    >
      <span>{layout.nodes.get(id)?.task.title || 'Task ' + short(id)}</span>
      {layout.nodes.has(id) ? <ChevronRight size={13} /> : <ArrowUpRight size={13} />}
    </button>
  )
  const parents = layout.incoming.get(t.id) || []
  const downstream = layout.outgoing.get(t.id) || []
  return (
    <aside className="inspector">
      <div className="flex wrap between">
        <Status state={displayState(t)} />
        <Identifier id={t.id} />
      </div>
      <h2>{t.title}</h2>
      <div className="flex wrap">
        <Button variant="primary" icon={ArrowUpRight} small onClick={() => go('task', t.id, { project })}>
          Open task
        </Button>
        <Button small icon={GitBranch} onClick={() => scope(t.id)}>
          Impact
        </Button>
        <Button
          small
          icon={Waypoints}
          onClick={() => go('graph', undefined, { project, trace: 'task', item: t.id })}
        >
          Trace
        </Button>
      </div>
      <div className="graph-group">
        <h3>
          Prerequisites <span>{parents.length}</span>
        </h3>
        {parents.length ? parents.map(related) : <small>None</small>}
      </div>
      <div className="graph-group">
        <h3>
          Dependents on page <span>{downstream.length}</span>
        </h3>
        {downstream.length ? downstream.map(related) : <small>None on this page</small>}
      </div>
      {inputs.length > 0 && (
        <div className="graph-group">
          <h3>Linked notes</h3>
          {inputs.map((x: Row) => (
            <button
              type="button"
              key={x.note}
              className="graph-related"
              onClick={() => go('note', x.note, { project, version: String(x.version) })}
            >
              <FileText size={14} />
              <span>
                Note {short(x.note)} · v{x.version}
              </span>
              <ArrowUpRight size={13} />
            </button>
          ))}
        </div>
      )}
      {(t.suite || proof) && (
        <div className="graph-group">
          <h3>Evidence</h3>
          {t.suite && (
            <button
              type="button"
              className="graph-related"
              onClick={() => go('suite', t.suite, { project })}
            >
              <ShieldCheck size={14} />
              <span>{t.suite}</span>
              <ArrowUpRight size={13} />
            </button>
          )}
          {proof && (
            <button
              className="graph-related"
              type="button"
              onClick={() => go('run', proof.id, { project })}
            >
              <Status state={proof.verdict} label={t.suite ? undefined : 'Manual review'} />
              <span>{short(proof.id)}</span>
              <ArrowUpRight size={13} />
            </button>
          )}
        </div>
      )}
      {t.state !== 'cancelled' && ws.projects.find((p) => p.id === project)?.status === 'active' && (
        <Button
          variant="ghost"
          small
          icon={Plus}
          onClick={() => open('task', { project, requires: [{ id: t.id, title: t.title }] })}
        >
          Add dependent task
        </Button>
      )}
    </aside>
  )
}
export default function Graph() {
  const { ws, project, open, route } = useApp()
  const selected = project || ws.projects.find((p) => p.status === 'active') || ws.projects[0]
  if (!selected)
    return (
      <>
        <PageTitle title="Work graph" />
        <Empty
          icon={Waypoints}
          title="Create your first project"
          description="The graph connects prerequisites, notes and verification results."
        >
          <Button variant="primary" onClick={() => open('project')}>
            New project
          </Button>
        </Empty>
      </>
    )
  const { trace, item, direction } = route.params
  if (trace && item && ['note', 'suite', 'task', 'run'].includes(trace))
    return (
      <Trace
        key={[selected.id, trace, item, direction].join('/')}
        project={selected.id}
        kind={trace}
        id={item}
      />
    )
  return <GraphPage key={selected.id} id={selected.id} />
}
function GraphPage({ id }: { id: string }) {
  const { ws, go, route, open, catalog } = useApp()
  const root = route.params.root || undefined
  const offset = Math.max(0, parseInt(route.params.offset || '0', 10) || 0)
  const at = offset ? Number(route.params.at) || undefined : undefined
  const source = useRead('graph', { project: id, root, offset, limit: 100, at })
  const [selection, select] = useState('')
  const [q, set] = useState('')
  const [mode, modeSet] = useState(() =>
    route.params.layout === 'list' || matchMedia('(max-width:720px)').matches ? 'list' : 'map',
  )
  const active = ws.projects.find((p) => p.id === id)?.status === 'active'
  const reset = (nextId = id, r?: string, skip = 0, at?: number) =>
    go('graph', undefined, {
      project: nextId,
      root: r,
      offset: skip ? String(skip) : undefined,
      at: skip && at ? String(at) : undefined,
      layout: mode,
    })
  const layout = useMemo(() => arrange(source.data?.items || [], source.data?.edges || []), [source.data])
  const term = q.toLowerCase().trim()
  const matched = source.data?.items.find(
    (t: Row) => t.title.toLowerCase().includes(term) || t.id.includes(term),
  )
  const focus =
    (term ? matched?.id : undefined) ||
    (layout.nodes.has(selection)
      ? selection
      : layout.nodes.has(root || '')
        ? root!
        : layout.columns[0]?.[0]?.id || '')
  const choose = (id: string) => {
    select(id)
    set('')
  }
  return (
    <>
      <PageTitle
        title="Work graph"
        meta={
          <>
            <span>{catalog(id)}</span>
            {source.data && (
              <>
                <span>/</span>
                {source.data.items.length}
                {source.data.next ? '+' : ''} tasks on page<span>/</span>
                {source.data.edges.length} dependencies
              </>
            )}
          </>
        }
      >
        <Button
          icon={Download}
          onClick={() => downloadJson(source.data, 'poggle-graph-' + short(id) + '-' + offset)}
          disabled={!source.data}
        >
          Export page
        </Button>
        {active && (
          <Button icon={ListPlus} variant="primary" onClick={() => open('batch', { project: id })}>
            Plan tasks
          </Button>
        )}
      </PageTitle>
      <div className="toolbar">
        <SearchBox value={q} set={set} placeholder="Find on this page" />
        <Select
          label="Graph project"
          options={ws.projects.map((p) => [p.id, p.name])}
          value={id}
          change={(p) => reset(p)}
        />
        <Segments
          label="Graph layout"
          value={mode}
          change={modeSet}
          options={[
            ['map', 'Map'],
            ['list', 'List'],
          ]}
        />
      </div>
      {root && (
        <div className="banner flex between wrap">
          <span>
            Downstream impact of{' '}
            <b className="inline">
              {source.data?.items.find((x: Row) => x.id === root)?.title || short(root)}
            </b>
          </span>
          <Button small icon={X} onClick={() => reset()}>
            Clear focus
          </Button>
        </div>
      )}
      {source.error ? (
        <Failure
          message={source.error}
          reload={() => {
            reset()
            source.reload()
          }}
        />
      ) : (
        <Load data={source}>
          {(data) => {
            if (!data.items.length)
              return (
                <Empty
                  icon={Network}
                  title="No work in this graph"
                  description="Plan work with prerequisites to see which changes affect other tasks."
                >
                  {active && <Button onClick={() => open('task', { project: id })}>New task</Button>}
                </Empty>
              )
            const props = { layout, focus, select: choose, term, items: data.items, edges: data.edges }
            return (
              <>
                <div className="graph-layout">
                  <div className="graph-stage">
                    {mode === 'map' ? <Diagram {...props} /> : <GraphList {...props} />}
                    <div className="graph-foot flex between wrap">
                      <small>
                        {term && !matched
                          ? 'No matches on this page'
                          : 'Snapshot ' +
                            data.cursor +
                            ' · ' +
                            data.inputs.length +
                            ' note links · ' +
                            data.proofs.length +
                            ' results'}
                      </small>
                      <Pager
                        offset={offset}
                        next={data.next}
                        count={data.items.length}
                        limit={100}
                        change={(n) => reset(id, root, n, data.cursor)}
                      />
                    </div>
                  </div>
                  <Inspector
                    layout={layout}
                    focus={focus}
                    data={data}
                    select={choose}
                    scope={(r) => {
                      set('')
                      reset(id, r)
                    }}
                  />
                </div>
              </>
            )
          }}
        </Load>
      )}
    </>
  )
}
