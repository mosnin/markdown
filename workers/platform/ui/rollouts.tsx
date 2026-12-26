import { useState } from 'react'
import { Check, Circle, ListStart, Plus, Clock, ArrowRight } from 'lucide-react'
import { useApp, useRead, useNow } from './use'
import {
  Button,
  BackTo,
  Empty,
  PageTitle,
  Pager,
  Status,
  When,
  Load,
  Select,
  Copy,
  Subhead,
  Facts,
  Block,
  Identifier,
} from './parts'
import { Records } from './records'
import { type Row, managed, money, date, number, capitalize, short } from './types'
import { commandTitle } from './rollout-dialogs'

export default function Rollouts() {
  const { route } = useApp()
  return route.view === 'rollout' && route.id ? <Inspection key={route.id} id={route.id} /> : <Queue />
}
function Queue() {
  const { ws, route, go, open, catalog, project } = useApp()
  const offset = Math.max(0, parseInt(route.params.at || '0') || 0)
  const filter = route.params.tab || ''
  const list = useRead('rollouts', { project: project?.id, state: filter || undefined, offset })
  const page = (at: number, tab = filter) =>
    go('rollouts', undefined, { project: project?.id, tab, at: String(at) }, true)
  const manager = ws.projects.some((p) => managed(p, ws.actor) && p.status === 'active')
  return (
    <>
      <PageTitle
        title="Rollouts"
        meta="Track a build from an accepted task through independent review and a limited canary."
      >
        {manager && (
          <Button icon={Plus} variant="primary" onClick={() => open('startRollout')}>
            New rollout
          </Button>
        )}
      </PageTitle>
      <div className="toolbar">
        <Select
          label="Rollout stage"
          value={filter}
          change={(v) => page(0, v)}
          options={[['', 'All stages'], 'running', 'review', 'approved', 'canary', 'complete', 'halted']}
        />
      </div>
      <Load data={list}>
        {({ items, next }) => (
          <>
            {items.length ? (
              <Records
                items={items}
                heading="Rollout"
                open={(r) => go('rollout', r.id, { project: r.project })}
                subject={(r) => r.title}
                summary={(r) => r.build}
                icon={() => <ListStart size={15} />}
                columns={[
                  {
                    name: 'Build',
                    width: '16%',
                    hide: 'desktop',
                    show: (r) => <span className="mono">{r.build}</span>,
                  },
                  { name: 'Project', width: '20%', hide: 'tablet', show: (r) => catalog(r.project) },
                  {
                    name: 'Stage',
                    width: '118px',
                    show: (r) => <Status state={r.pendingCheck ? 'hold' : r.stage} />,
                  },
                  {
                    name: 'Updated',
                    width: '102px',
                    hide: 'hide-small',
                    right: true,
                    show: (r) => <When at={r.updated} />,
                  },
                ]}
              />
            ) : (
              <Empty
                icon={ListStart}
                title={filter ? 'No matching rollouts' : 'No rollouts yet'}
                description="An accepted task with a passing standard can start a rollout. Project owners and administrators set the procedure and the limits."
              >
                <Button onClick={() => go('work')}>Open work</Button>
              </Empty>
            )}
            <Pager offset={offset} count={items.length} next={next} change={page} />
          </>
        )}
      </Load>
    </>
  )
}
function Inspection({ id }: { id: string }) {
  const [prior, pages] = useState<number[]>([])
  const result = useRead('rollout', { id, before: prior.at(-1), limit: 12 })
  return (
    <Load data={result}>
      {(r) => (
        <Review
          r={r}
          earlier={r.next ? () => pages([...prior, r.next]) : undefined}
          later={prior.length ? () => pages(prior.slice(0, -1)) : undefined}
        />
      )}
    </Load>
  )
}
const label: Record<string, string> = {
  open: 'Rollout opened',
  step: 'Step recorded',
  submit: 'Review requested',
  approve: 'Approved',
  reject: 'Rejected',
  canary: 'Canary started',
  resume: 'Procedure restarted',
  sample: 'Reading reported',
  complete: 'Checks complete',
  stop: 'Stopped',
  hold: 'Automatic stop',
}
const percent = (bps: number) => +(bps / 100).toFixed(2) + '%'
const message = (r: Row) =>
  r.reason ||
  r.hold ||
  (
    {
      running:
        r.step < r.contract.steps.length
          ? 'Record evidence for the next step.'
          : 'All steps recorded. Request independent review.',
      review: 'A person who did not contribute must review this build.',
      approved: 'The project owner or an administrator can start the measurement window.',
      canary:
        r.sample && r.sample.samples >= r.contract.minSamples && r.sample.exposureBps > 0
          ? 'The latest interval meets all limits. A project lead can record completion.'
          : 'A fresh interval with enough samples and positive exposure is required.',
      complete:
        'Checks completed. Confirm any actual deployment or external effect in the receiving product.',
    } as Row
  )[r.stage]

function Review({ r, earlier, later }: { r: Row; earlier?: () => void; later?: () => void }) {
  const { go, open, catalog, ws } = useApp()
  const now = useNow()
  const p = r.contract,
    s = r.sample
  const remaining = r.due ? Math.max(0, Math.ceil((r.due - now) / 1000)) : null
  const timeValid = remaining === null || remaining > 0
  const held = r.stage === 'halted' || !r.current || !timeValid
  const controls = [
    'step',
    'submit',
    'approve',
    'canary',
    'sample',
    'complete',
    'resume',
    'reject',
    'stop',
  ].filter((action) => r.can[action] && (timeValid || action === 'stop'))
  const command = (operation: string) => open('rolloutAction', { current: r, action: operation })
  const measures: [string, string, string, boolean][] = [
    ['Samples', s ? number(s.samples) : '—', '≥ ' + number(p.minSamples), s && s.samples >= p.minSamples],
    [
      'Error rate',
      s ? percent((s.errors * 10000) / s.samples) : '—',
      '≤ ' + percent(p.maxErrorBps),
      s && s.errors * 10000 <= p.maxErrorBps * s.samples,
    ],
    [
      'Latency',
      s ? number(s.latencyMs) + ' ms' : '—',
      '≤ ' + number(p.maxLatencyMs) + ' ms',
      s && s.latencyMs <= p.maxLatencyMs,
    ],
    [
      'Exposure',
      s ? percent(s.exposureBps) : '—',
      '0 < x ≤ ' + percent(p.maxExposureBps),
      s && s.exposureBps > 0 && s.exposureBps <= p.maxExposureBps,
    ],
    ['Total spend', money(r.spent), '≤ ' + money(p.budgetCents), r.spent <= p.budgetCents],
  ]
  return (
    <div className="document">
      <PageTitle
        title={p.title}
        crumb={<BackTo fallback="rollouts" project={r.project} />}
        meta={
          <>
            <Status state={held && r.stage !== 'halted' ? 'hold' : r.stage} />
            <span>{catalog(r.project)}</span>
            <span className="mono">{p.build}</span>
            <span>v{r.version}</span>
          </>
        }
      >
        {controls.map((action) => (
          <Button
            key={action}
            variant={
              action === 'stop' || action === 'reject'
                ? 'ghost'
                : action === 'sample' && r.can.complete
                  ? ''
                  : 'primary'
            }
            onClick={() => command(action)}
          >
            {commandTitle(action)}
          </Button>
        ))}
      </PageTitle>
      <div className={held ? 'banner warning' : 'run-guidance'}>
        {!r.current
          ? r.hold ||
            'The accepted result or a monitored input changed. Open a new rollout from current evidence.'
          : !timeValid
            ? 'Reading expired. Waiting for the recorded stop.'
            : message(r)}
      </div>
      <div className="rollout-columns">
        <div className="sections">
          <section>
            <Subhead title="Procedure" count={p.steps.length} />
            <p className="requirement">{p.done}</p>
            <ol className="rollout-steps">
              {p.steps.map((step: string, i: number) => (
                <li key={i}>
                  {i < r.step ? <Check className="met" size={15} /> : <Circle size={13} />}
                  <span>{step}</span>
                  {i === r.step && r.stage === 'running' && <small>Next</small>}
                </li>
              ))}
            </ol>
          </section>
          <section>
            <Subhead title="Canary readings">
              {remaining !== null && (
                <small className="inline">
                  <Clock size={13} />
                  {remaining}s left
                </small>
              )}
            </Subhead>
            <div className="table-frame">
              <table className="list-table measurement-table">
                <thead>
                  <tr>
                    <th>Metric</th>
                    <th>Observed</th>
                    <th>Required</th>
                  </tr>
                </thead>
                <tbody>
                  {measures.map(([name, actual, limit, ok]) => (
                    <tr key={name}>
                      <td>{name}</td>
                      <td className={s && !ok ? 'out-of-range' : ''}>{actual}</td>
                      <td>{limit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="measurement-info">
              {s
                ? 'Reported ' +
                  date(Date.parse(s.at), ws.preferences.timezone) +
                  ' · ' +
                  number(s.errors) +
                  (s.errors === 1 ? ' error in ' : ' errors in ') +
                  number(s.samples) +
                  (s.samples === 1 ? ' sample.' : ' samples.')
                : 'No measurement for this stage.'}{' '}
              Each reading is valid for {number(p.freshnessSeconds)} seconds.
            </p>
          </section>
          <section>
            <Subhead title="Decision history" count={r.version}>
              <div className="flex">
                {later && (
                  <Button small onClick={later}>
                    Newer
                  </Button>
                )}
                {earlier && (
                  <Button small onClick={earlier}>
                    Older
                  </Button>
                )}
              </div>
            </Subhead>
            <ol className="decision-events">
              {r.history.map((e: Row) => (
                <li key={e.version}>
                  <div className="inline wrap">
                    <span className="muted">v{e.version}</span>
                    <b>{label[e.action] || capitalize(e.action)}</b>
                    <span className="muted">{e.name}</span>
                    <When at={e.created} />
                  </div>
                  <p>{e.evidence}</p>
                  {e.measurement && (
                    <small>
                      {number(e.measurement.samples)} {e.measurement.samples === 1 ? 'sample' : 'samples'} ·{' '}
                      {number(e.measurement.errors)} {e.measurement.errors === 1 ? 'error' : 'errors'} ·{' '}
                      {number(e.measurement.latencyMs)} ms · {percent(e.measurement.exposureBps)} ·{' '}
                      {money(e.measurement.spentCents)}
                    </small>
                  )}
                  <div className="inline">
                    <code>{e.digest.slice(0, 14)}</code>
                    <Copy compact label="Copy entry digest" value={e.digest} />
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>
        <aside className="sections">
          <Block title="Evidence">
            <Facts
              items={[
                ['Rollout', <Identifier id={r.id} />],
                [
                  'Task',
                  <button
                    className="inline inline-link"
                    onClick={() => go('task', r.task, { project: r.project })}
                  >
                    {short(r.task)} <ArrowRight size={13} />
                  </button>,
                ],
                [
                  'Result',
                  <button
                    className="inline inline-link"
                    onClick={() => go('run', r.run, { project: r.project })}
                  >
                    Verification <ArrowRight size={13} />
                  </button>,
                ],
                ['Standard', <Identifier id={p.suiteDigest} />],
                ['Output', <Identifier id={p.outputDigest} />],
                ['Procedure', <Identifier id={r.contractDigest} />],
                ['Latest entry', <Identifier id={r.head} />],
                ['Reviewer', r.reviewer ? <Identifier id={r.reviewer} /> : 'Pending'],
                ['Observer', p.observer ? <Identifier id={p.observer} /> : 'Manual report'],
              ]}
            />
            <Copy value={location.href} label="Copy link" />
          </Block>
          <Block title="Monitored records" description="Poggle rechecks each revision before a decision.">
            <ul className="monitored">
              {r.observations.map((x: Row) => (
                <li key={x.pin.urn}>
                  <div className="flex between wrap">
                    <span>
                      {capitalize(x.pin.urn.split(':')[3])} · {short(x.pin.urn.split(':')[4])}
                    </span>
                    <Status
                      state={x.result === 'consistent' ? 'pass' : 'hold'}
                      label={capitalize(x.result)}
                    />
                  </div>
                  <small className="inline">
                    Revision {x.pin.revision}{' '}
                    <Copy compact label="Copy Admetos reference" value={x.pin.urn} />
                  </small>
                  {x.result !== 'consistent' && <p>{x.detail}</p>}
                </li>
              ))}
            </ul>
          </Block>
        </aside>
      </div>
    </div>
  )
}
