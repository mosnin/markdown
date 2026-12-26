import { Fragment, useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  CircleCheck,
  Download,
  FileText,
  GitBranch,
  ShieldCheck,
} from 'lucide-react'
import { api, useApp, useRead } from './use'
import { type Row, short } from './types'
import {
  BackTo,
  Button,
  Copy,
  Empty,
  Identifier,
  Load,
  PageTitle,
  SearchBox,
  Segments,
  Status,
} from './parts'
import { downloadJson } from './lists'

type Props = { project: string; kind: string; id: string }
const display = (t: Row) => (t.state === 'queued' && t.unmet ? 'waiting' : t.state)
const count = (n: number, word: string) => n + ' ' + word + (n === 1 ? '' : 's')

export function Trace({ project, kind, id }: Props) {
  const { route, catalog } = useApp()
  const anchored = kind === 'task' || kind === 'run'
  const direction = anchored && route.params.direction !== 'downstream' ? 'upstream' : 'downstream'
  const [extended, extend] = useState(false)
  const data = useRead('graph.trace', {
    project,
    root: { kind, id },
    direction,
    titles: true,
    limit: extended ? 128 : 32,
    depth: extended ? 32 : 8,
  })
  return (
    <>
      <PageTitle
        title="Dependency trace"
        crumb={<BackTo fallback="graph" project={project} />}
        meta={
          <>
            <span>{catalog(project)}</span>
            {data.data && (
              <>
                <span>/</span>
                <span>Snapshot {data.data.cursor}</span>
                <span>/</span>
                <span>
                  {count(data.data.items.length, 'task')}
                  {data.data.next ? ' shown' : ''}
                </span>
              </>
            )}
          </>
        }
      >
        <Button
          icon={Download}
          disabled={!data.data}
          onClick={() => downloadJson(data.data, 'poggle-trace-' + short(id) + '-' + data.data?.cursor)}
        >
          Export trace
        </Button>
        <Copy label="Copy link" value={location.href} />
      </PageTitle>
      <Load data={data}>
        {(graph) => <TraceResults graph={graph} extended={extended} extend={() => extend(true)} />}
      </Load>
    </>
  )
}

function TraceResults({ graph, extended, extend }: { graph: Row; extended: boolean; extend: () => void }) {
  const { go } = useApp()
  const { project, direction, root } = graph
  const items: Row[] = graph.items
  const [selection, select] = useState('')
  const [q, set] = useState('')
  const [filter, filterBy] = useState('all')
  const list = useRef<HTMLDivElement>(null)
  const up = direction === 'upstream'
  const anchored = !!root.task
  const term = q.trim().toLowerCase()
  const results = items.filter(
    (t) =>
      (filter === 'all' || t.state !== 'accepted') &&
      (!term || t.title.toLowerCase().includes(term) || t.id.includes(term)),
  )
  const selected = results.find((t) => t.id === selection) || results[0]
  const path: Row[] = []
  for (let r = selected; r; r = items[r.via]) path.unshift(r)
  const target = anchored ? items[0] : root
  const title =
    root.kind === 'suite'
      ? 'Standard'
      : root.kind === 'note'
        ? 'Source note'
        : root.kind === 'run'
          ? 'Result'
          : 'Task'
  const Icon = anchored ? GitBranch : root.kind === 'suite' ? ShieldCheck : FileText
  const trace = (id: string, direction: string) =>
    go('graph', undefined, { project, trace: 'task', item: id, direction })
  const follow = () =>
    go(root.kind, root.id, { project, ...(root.version ? { version: String(root.version) } : {}) })
  const partial = graph.stop !== 'complete'
  const open = items.filter((t) => t.state !== 'accepted').length
  const canCheck =
    up && !partial && root.binding !== 'historical' && target.state === 'accepted' && target.run
  return (
    <>
      <div className="trace-origin">
        <button type="button" onClick={follow}>
          <Icon size={16} />
          <span>
            <small>
              {title} · {root.kind === 'suite' ? root.id : short(root.id)}
              {root.version ? ' · v' + root.version : ''}
            </small>
            <strong>{target.title}</strong>
          </span>
          <ArrowUpRight size={13} />
        </button>
        {anchored && (
          <Segments
            label="Direction"
            value={direction}
            change={(direction) =>
              go('graph', undefined, { project, trace: root.kind, item: root.id, direction })
            }
            options={[
              ['upstream', 'Prerequisites'],
              ['downstream', 'Dependents'],
            ]}
          />
        )}
      </div>
      {root.binding === 'historical' && (
        <div className="banner warning">
          This result is historical. The paths below describe the current task.
        </div>
      )}
      {partial && (
        <div className="banner warning flex between wrap">
          <span>
            {graph.stop === 'depth' ? 'More levels exist.' : 'More tasks exist.'}{' '}
            {extended
              ? 'Start a new trace from a task or use the agent kit for a larger graph.'
              : 'This trace covers part of the project.'}
          </span>
          {!extended && (
            <Button small onClick={extend}>
              Show more
            </Button>
          )}
        </div>
      )}
      {canCheck && <ProofLine key={graph.cursor} graph={graph} />}
      {items.length ? (
        <div className="trace-layout">
          <section className="trace-work" aria-label="Connected work">
            <div className="flex between wrap">
              <SearchBox value={q} set={set} placeholder="Find in trace" />
              <Segments
                label="Trace scope"
                options={[
                  ['all', 'All ' + items.length],
                  ['pending', 'Unaccepted ' + open],
                ]}
                change={filterBy}
                value={filter}
              />
            </div>
            {results.length ? (
              <div className="trace-list" ref={list} role="group" aria-label="Trace tasks">
                {results.map((t, i) => (
                  <Fragment key={t.id}>
                    {results[i - 1]?.hop !== t.hop && (
                      <h3>
                        {!t.hop
                          ? 'Starting task'
                          : t.hop === 1
                            ? up
                              ? 'Direct prerequisites'
                              : 'Direct dependents'
                            : count(t.hop, 'step') + ' away'}
                      </h3>
                    )}
                    <button
                      type="button"
                      className="trace-row"
                      aria-pressed={selected === t}
                      tabIndex={selected === t ? 0 : -1}
                      onClick={() => select(t.id)}
                      title={t.title}
                      onKeyDown={(e) => {
                        const k = e.key
                        const index =
                          k === 'ArrowUp'
                            ? Math.max(0, i - 1)
                            : k === 'ArrowDown'
                              ? Math.min(results.length - 1, i + 1)
                              : k === 'Home'
                                ? 0
                                : k === 'End'
                                  ? results.length - 1
                                  : null
                        if (index === null) return
                        e.preventDefault()
                        select(results[index].id)
                        list.current?.querySelectorAll<HTMLButtonElement>('.trace-row')[index]?.focus()
                      }}
                    >
                      <span className="trace-ref">{short(t.id)}</span>
                      <span className="trace-name">{t.title}</span>
                      {t.run ? (
                        <span className="trace-verdict">
                          <Status state={t.grade} label={t.suite ? undefined : 'Manual'} />
                        </span>
                      ) : (
                        <small>{t.unmet ? t.unmet + ' unmet' : ''}</small>
                      )}
                      <Status state={display(t)} />
                      <ChevronRight size={13} />
                    </button>
                  </Fragment>
                ))}
              </div>
            ) : (
              <Empty compact title={term ? 'No matching tasks' : 'All shown tasks are accepted'}>
                <Button
                  onClick={() => {
                    set('')
                    filterBy('all')
                  }}
                >
                  Clear filters
                </Button>
              </Empty>
            )}
          </section>
          {selected && (
            <aside className="inspector trace-inspector" aria-label="Selected path">
              <div className="flex between wrap">
                <Status state={display(selected)} />
                <Identifier id={selected.id} />
              </div>
              <h2>{selected.title}</h2>
              <div className="flex wrap">
                <Button
                  small
                  variant="primary"
                  icon={ArrowUpRight}
                  onClick={() => go('task', selected.id, { project })}
                >
                  Open task
                </Button>
                {selected.run && (
                  <Button small onClick={() => go('run', selected.run, { project })}>
                    View result
                  </Button>
                )}
              </div>
              {selected.hop > 0 && (
                <div className="graph-group">
                  <h3>
                    Shortest path <span>{count(selected.hop, 'step')}</span>
                  </h3>
                  <ol className="trace-path">
                    {!anchored && (
                      <li>
                        <button type="button" onClick={follow}>
                          {root.title}
                        </button>
                        <small>Used by</small>
                      </li>
                    )}
                    {path.map((t) => (
                      <li key={t.id}>
                        <button type="button" onClick={() => go('task', t.id, { project })}>
                          {t.title}
                        </button>
                        {t !== selected && <small>{up ? 'Requires' : 'Required by'}</small>}
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              {selected.suite && (
                <div className="graph-group">
                  <h3>Standard</h3>
                  <button
                    type="button"
                    className="graph-related"
                    onClick={() =>
                      go('suite', selected.suite, {
                        project,
                        version: String(selected.suiteVersion ?? selected.latest),
                      })
                    }
                  >
                    <ShieldCheck size={14} />
                    <span>
                      {selected.suite} · v{selected.suiteVersion ?? selected.latest}
                    </span>
                    <ArrowUpRight size={13} />
                  </button>
                </div>
              )}
              {selected.id !== root.task && (
                <div className="graph-group">
                  <h3>Trace from this task</h3>
                  <button
                    type="button"
                    className="graph-related"
                    onClick={() => trace(selected.id, 'upstream')}
                  >
                    <span>Prerequisites</span>
                    <ChevronRight size={13} />
                  </button>
                  <button
                    type="button"
                    className="graph-related"
                    onClick={() => trace(selected.id, 'downstream')}
                  >
                    <span>Dependents</span>
                    <ChevronRight size={13} />
                  </button>
                </div>
              )}
            </aside>
          )}
        </div>
      ) : (
        <Empty
          icon={GitBranch}
          title="No connected tasks"
          description="No tasks use this source in the current project."
        />
      )}
    </>
  )
}

function ProofLine({ graph }: { graph: Row }) {
  const { ws } = useApp()
  const [busy, pending] = useState(false)
  const [error, failed] = useState('')
  const [proof, save] = useState<Row>()
  const t = graph.items[0],
    project = graph.project
  useEffect(() => {
    if (!proof?.expires) return
    const timer = setTimeout(
      () => {
        save(undefined)
        failed('The check expired. Verify this trace again.')
      },
      Math.max(0, proof.expires - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [proof])
  async function inspect() {
    pending(true)
    save(undefined)
    failed('')
    try {
      const [{ checkChain }, { replayReader }] = await Promise.all([
        import('../shared/chain'),
        import('./processor'),
      ])
      const host = await replayReader(project, ws.actor.org)
      save(
        await checkChain(
          { task: t.id, project, run: t.run, requireChecks: false },
          { ...graph, root: { kind: 'task', id: t.id } },
          (rows) =>
            host.evidenceMany(
              rows.map((row) => ({
                run: row.run,
                expect: { task: row.id, current: true, accepted: true },
              })),
            ),
          (op, input) => api.read(op, input),
        ),
      )
    } catch {
      failed('Could not verify every signed result against this snapshot. Refresh the trace and try again.')
    } finally {
      pending(false)
    }
  }
  return (
    <div className="trace-check">
      <div role="status">
        {proof ? (
          <>
            <span className="inline">
              <CircleCheck size={15} />
              {count(proof.checked, 'signed result')} verified
            </span>
            <small>
              {proof.passed} passed · {proof.manual} manual · {proof.independent} independently reviewed ·{' '}
              {proof.reproduced} reproduced
            </small>
          </>
        ) : error ? (
          <span className="trace-error">{error}</span>
        ) : busy ? (
          'Checking signed inputs and results…'
        ) : (
          'Check the accepted result and all of its prerequisites.'
        )}
      </div>
      {proof ? (
        <Button small icon={Download} onClick={() => downloadJson(proof, 'poggle-chain-' + short(t.id))}>
          Export summary
        </Button>
      ) : (
        <Button small icon={ShieldCheck} disabled={busy} onClick={inspect}>
          Verify chain
        </Button>
      )}
    </div>
  )
}
