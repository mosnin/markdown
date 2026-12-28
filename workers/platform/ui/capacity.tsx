import { useState } from 'react'
import { alternatives, type Alternative } from '../shared/alternatives'
import {
  Check,
  ChevronRight,
  Clock3,
  Download,
  Play,
  RotateCw,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import { defaults, type Scenario } from '../shared/capacity'
import type { Calendar, Conflict, Stage } from '../shared/calendar'
import { api, useApp, useRead, useRemote, useNow } from './use'
import { Editor } from './capacity-editor'
import { BackTo, Button, Load, PageTitle, Subhead, When } from './parts'
import { downloadJson } from './lists'
import { type Row, date, money, number } from './types'
import './capacity.css'

const statuses: Record<string, string> = {
  workflow_stale: 'Save the current inputs in a new revision.',
  workflow_inactive: 'Activate this revision with remaining starts.',
  workflow_busy: 'Wait for a parallel run to finish.',
  workflow_forbidden: 'This account cannot launch this revision.',
  automatic_trigger: 'The approved trigger controls starts. Use this estimate for one run.',
  project_inactive: 'Resume the project before starting.',
  dispatch_paused: 'Workspace dispatch is paused.',
  agents_paused: 'Agent access is off.',
  token_budget: 'The token allowance cannot cover the configured attempts.',
  spend_budget: 'Current project or workspace funds cannot cover the configured attempts.',
  sessions_busy: 'Other assignments are using slots needed at the peak.',
  target_busy: 'A shared target is in use.',
  calculation_allowance: 'Check today’s built-in calculation allowance.',
  reader_allowance: 'Check reader approval, reproduction policy and today’s reader allowance.',
  readers_busy: 'Wait for current evidence readings to settle.',
}
const stageName: Record<Stage, string> = {
  work: 'Work',
  read: 'Reading',
  calculate: 'Calculation',
  witness: 'Reproduction',
  review: 'Review',
}
const poolName = (id: string) =>
  id === 'witnesses'
    ? 'Reproducers'
    : id === 'sessions'
      ? 'All leases'
      : id === 'calculations'
        ? 'Calculations'
        : id === 'workers'
          ? 'General workers'
          : id === 'reviewers'
            ? 'Reviewers'
            : id === 'readers'
              ? 'Evidence readers'
              : id.startsWith('target:')
                ? id.slice(7)
                : id
const resultName: Record<string, string> = {
  fits: 'Fits the target',
  impossible: 'Cannot meet the target',
  unresolved: 'Timing unresolved',
}
const label = (report: Row) =>
  report.finish == null ? 'No available slot' : number(report.finish) + ' min'
function reason(model: Calendar, c?: Conflict) {
  if (!c) return 'One successful pass fits every step deadline and modeled availability period.'
  if (c.kind === 'pool') {
    const p = model.pools[c.pool]
    return (
      poolName(p.id) +
      ' need ' +
      number(c.demand) +
      ' minutes of capacity between minutes ' +
      number(c.from) +
      ' and ' +
      number(c.until) +
      '. Only ' +
      number(c.available) +
      ' are available.'
    )
  }
  if (c.kind === 'chain')
    return (
      model.phases[c.phase].ref +
      ' cannot finish before minute ' +
      number(c.finish) +
      '. It is due by minute ' +
      number(c.due) +
      '.'
    )
  if (c.kind === 'gap')
    return (
      poolName(model.pools[c.pool].id) +
      ' have no continuous opening long enough for ' +
      model.phases[c.phase].ref +
      '.'
    )
  return c.kind === 'exhausted'
    ? 'No order of these steps fits the available windows. Change the timing or add capacity.'
    : 'The bounded search found no on-time order. Another order may fit. Allow more time or adjust the team.'
}

function Schedule({ report, r }: { report: Row; r: Row }) {
  const { model, example } = report.detail as {
    model: Calendar
    example?: { starts: number[]; timing: { late: number[]; peaks: number[] } }
  }
  const [pool, choose] = useState(''),
    [expanded, expand] = useState(false)
  if (!example) return null
  const { starts, timing } = example
  const max = Math.max(report.finish, model.withinMinutes)
  const percent = (n: number) => (100 * n) / max + '%'
  const roles = [...new Set(model.phases.map((p) => p.stage))]
  const groups = model.pools.filter((_, j) => timing.peaks[j] > 0)
  const order = r.definition.steps as Row[]
  const phaseRows = model.phases.map((p, i) => ({
    ...p,
    index: i,
    start: starts[i],
    end: starts[i] + p.duration,
  }))
  const rows = order
    .map((step) => ({ step, phases: phaseRows.filter((p) => p.ref === step.ref) }))
    .filter((line) => !pool || line.phases.some((p) => p.needs.some((j) => model.pools[j].id === pool)))
  return (
    <section className="cp-table" aria-label="Estimated schedule">
      <div className="cp-table-heading">
        <Subhead
          title={report.status === 'fits' ? 'Estimated schedule' : 'Example with delays'}
          count={rows.length}
        />
        <div className="cp-table-actions">
          {groups.length > 1 && (
            <select
              aria-label="Filter schedule by group"
              value={pool}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">All groups</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.id.startsWith('target:') ? 'Target · ' : ''}
                  {poolName(g.id)}
                </option>
              ))}
            </select>
          )}
          <Button variant="ghost" small onClick={() => expand(!expanded)}>
            {expanded ? 'Collapse all' : 'Expand all'}
          </Button>
        </div>
      </div>
      <div className="cp-legend">
        {roles.map((stage) => (
          <span key={stage}>
            <i className={'cp-' + stage} />
            {stageName[stage]}
          </span>
        ))}
      </div>
      <div className="cp-timing cp-ruler">
        <span>Step</span>
        <div>
          <span>0</span>
          {max >= 6 && <span>{Math.round(max / 2)} min</span>}
          <span>{number(max)} min</span>
        </div>
        <span>Finish</span>
      </div>
      {rows.map(({ step, phases }) => {
        const late = phases.some((p) => timing.late.includes(p.index))
        const end = phases.at(-1)!.end
        const due = phases[0].due
        return (
          <details className="cp-line" key={step.ref + expanded} open={expanded}>
            <summary className="cp-timing">
              <span title={step.title}>
                <ChevronRight aria-hidden size={13} />
                <b>{step.ref}</b>
              </span>
              <span className="cp-track" aria-hidden>
                {phases.map((p) => (
                  <i
                    key={p.index}
                    title={stageName[p.stage] + ' · ' + p.start + '–' + p.end + ' min'}
                    style={{ left: percent(p.start), width: percent(p.duration) }}
                    className={'cp-' + p.stage}
                  />
                ))}
                {due < max && <em title={'Due at ' + due + ' min'} style={{ left: percent(due) }} />}
              </span>
              <span className={late ? 'cp-miss' : ''}>
                {late && 'Late · '}
                {number(end)}m
              </span>
            </summary>
            <div className="cp-task">
              <strong>{step.title}</strong>
              <p>
                Due at minute {number(due)}
                {step.requires.length ? ' · After ' + step.requires.join(', ') : ''}
                {step.skill ? ' · ' + step.skill : ''}
              </p>
              {phases.map((p) => (
                <div key={p.index}>
                  <span>{stageName[p.stage]}</span>
                  <span>
                    {p.needs
                      .filter((j) => model.pools[j].id !== 'sessions')
                      .map((j) => poolName(model.pools[j].id))
                      .join(', ')}
                  </span>
                  <span>
                    {number(p.start)}–{number(p.end)} min
                  </span>
                </div>
              ))}
            </div>
          </details>
        )
      })}
      <p className="muted">
        Minutes from launch, including required checks. Expand a row for exact times and deadlines. The
        schedule does not direct dispatch.
      </p>
      <details className="cp-fold">
        <summary>Peak use by group</summary>
        {model.pools.map(
          (g, j) =>
            timing.peaks[j] > 0 && (
              <div key={g.id} className="cp-pool">
                <span>
                  {g.id.startsWith('target:') ? 'Target · ' : ''}
                  {poolName(g.id)}
                </span>
                <span>
                  {number(timing.peaks[j])} / {number(g.limit)} slots
                </span>
              </div>
            ),
        )}
        <p className="muted">
          The denominator is normal capacity. The schedule also respects each temporary reduction.
        </p>
      </details>
    </section>
  )
}
function Estimate({
  r,
  report,
  prior,
  dirty,
  tryOption,
}: {
  r: Row
  report: Row
  prior?: Row
  dirty?: boolean
  tryOption?: (opt: Alternative) => void
}) {
  const { detail, first, attempts } = report
  const fit = report.status === 'fits'
  const before = prior?.detail.scenario as Scenario | undefined
  const now = detail.scenario as Scenario
  const changes = before
    ? Object.entries(now).filter(
        ([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof Scenario]),
      )
    : []
  const suggestions = useRemote(
    async () =>
      fit || report.historical
        ? []
        : alternatives(r.definition.steps, detail.policy, now, { ...detail, status: report.status }),
    String(report.at),
    false,
  )
  const changed =
    changes.length === 1 && !Array.isArray(changes[0][1])
      ? (changes[0][0] as keyof typeof defaults)
      : undefined
  return (
    <div className="sections cp-results">
      <div className={'cp-verdict ' + (fit ? 'cp-fit' : 'cp-stop')} aria-live="polite">
        <h2>
          {fit ? <Check size={16} /> : <TriangleAlert size={16} />} {resultName[report.status]}{' '}
          <span>
            {label(report)} · {number(now.withinMinutes)} min target
          </span>
        </h2>
        <p>{reason(detail.model, detail.conflict)}</p>
        {prior && changes.length > 0 && (
          <p className="cp-change">
            Previous check · {label(prior)}
            {changed && before
              ? ' · ' +
                changed.replace(/[A-Z]/g, (m) => ' ' + m.toLowerCase()) +
                ' ' +
                before[changed] +
                ' → ' +
                now[changed]
              : ''}
          </p>
        )}
        {tryOption && !dirty && !!suggestions.data?.length && (
          <div className="cp-options">
            {suggestions.data.map((option) => (
              <Button key={option.field} small onClick={() => tryOption(option)}>
                {option.field === 'withinMinutes'
                  ? 'Try a ' + number(option.value) + ' min target'
                  : 'Try ' +
                    number(option.value) +
                    ' ' +
                    (option.field === 'witnesses' ? 'reproducers' : option.field) +
                    ' · ' +
                    number(option.finish) +
                    ' min'}
              </Button>
            ))}
          </div>
        )}
        {dirty && <p className="cp-warning">Inputs changed. Check again to update these results.</p>}
      </div>
      {report.holds.length > 0 && (
        <section className="cp-holds">
          <h3>Before starting</h3>
          {report.holds.map((id: string) => (
            <p key={id}>{statuses[id] ?? id}</p>
          ))}
        </section>
      )}
      <Schedule r={r} report={report} />
      <section className="cp-cost">
        <Subhead title="Allowance for one run" />
        <table>
          <thead>
            <tr>
              <th>Usage</th>
              <th>First pass</th>
              <th>All attempts</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th>Tokens</th>
              <td>{number(first.tokens)}</td>
              <td>{number(attempts.tokens)}</td>
            </tr>
            <tr>
              <th>Spend</th>
              <td>{money(first.cents)}</td>
              <td>{money(attempts.cents)}</td>
            </tr>
            {!!first.readers && (
              <tr>
                <th>Reader calls</th>
                <td>{first.readers}</td>
                <td>{attempts.readers}</td>
              </tr>
            )}
            {!!first.calculations && (
              <tr>
                <th>Calculations</th>
                <td>{first.calculations}</td>
                <td>{attempts.calculations}</td>
              </tr>
            )}
          </tbody>
        </table>
        <p className="muted">
          The check compares all configured attempts to current funds and daily limits. It includes one
          reproduction per attempt when required. Extra checks and retries may cost more. Daily limits reset
          at midnight UTC.
        </p>
      </section>
    </div>
  )
}

function Historical({ id, run }: { id: string; run: string }) {
  const { ws, catalog, go } = useApp()
  const snapshot = useRemote(
    async () => {
      const [history, launch, keys, { verifyCapacity }] = await Promise.all([
        api.read('workflow.capacity', { run, detail: true }),
        api.read('workflow.run', { id: run, limit: 1 }),
        api.read('proof.key'),
        import('../shared/capacity-replay'),
      ])
      if (id !== launch.workflow || history.id !== id)
        throw Error('This check belongs to a different workflow.')
      const r = await api.read('workflow', { id, revision: launch.revision, full: true, limit: 1 })
      const pin = keys.keys[0].kid
      const checked = await verifyCapacity(history, r, {
        org: ws.actor.org,
        project: r.project,
        run,
        stamp: launch.capacity,
        digest: launch.digest,
        pin,
      })
      if (
        checked.number !== launch.number ||
        checked.started !== launch.started ||
        launch.revision !== history.revision
      )
        throw Error('The recorded launch has changed.')
      return { history, r, launch, pin }
    },
    JSON.stringify([ws.actor.org, id, run]),
    false,
  )
  return (
    <div className="document cp-page">
      <Load data={snapshot}>
        {({ history, r, launch, pin }) => (
          <>
            <PageTitle
              title="Launch check"
              crumb={<BackTo fallback="instance" id={run} project={r.project} />}
              meta={
                <>
                  <span>{catalog(r.project)}</span>
                  <span>{r.name}</span>
                  <span>
                    Run {launch.number} · Revision {launch.revision}
                  </span>
                </>
              }
            >
              <Button
                icon={Download}
                onClick={() =>
                  downloadJson(
                    { receipt: history, workflow: { definition: r.definition, pins: r.pins } },
                    'poggle-capacity-' + run,
                  )
                }
              >
                Export check
              </Button>
              <Button onClick={() => go('instance', run, { project: r.project })}>Open run</Button>
            </PageTitle>
            <div className="cp-layout">
              <div className="cp-side">
                <Subhead title="At launch" />
                <p className="cp-signed">
                  <ShieldCheck size={15} /> Verified with the workspace key
                </p>
                <p>
                  Started <When at={launch.started} full />
                </p>
                <p className="muted">
                  This signature covers the schedule used for this start. Check the run for actual outcomes.
                </p>
                <div className="cp-pool">
                  <span>Workers</span>
                  <span>{history.detail.scenario.workers}</span>
                </div>
                <div className="cp-pool">
                  <span>Reproducers</span>
                  <span>{history.detail.scenario.witnesses}</span>
                </div>
                <div className="cp-pool">
                  <span>Reviewers</span>
                  <span>{history.detail.scenario.reviewers}</span>
                </div>
                <details className="cp-fold">
                  <summary>Recorded assumptions</summary>
                  <pre>{JSON.stringify(history.detail.scenario, null, 2)}</pre>
                </details>
                <details className="cp-fold">
                  <summary>Verification details</summary>
                  <p>Workspace key</p>
                  <code>{pin}</code>
                  <p>Check</p>
                  <code>{history.stamp}</code>
                  <p className="muted">
                    Export includes the project workflow definition. Keep it with the authorized project.
                  </p>
                </details>
              </div>
              <Estimate r={r} report={history} />
            </div>
          </>
        )}
      </Load>
    </div>
  )
}
function Planner({ r }: { r: Row }) {
  const { ws, catalog, open } = useApp()
  const [{ scenario, serial, prior }, request] = useState<{
    scenario: Scenario
    serial: number
    prior?: Row
  }>(() => {
    const withReview =
      r.definition.steps.some((t: Row) => t.review) || r.pins.policy.humanReview || ws.policy.humanReview
    const withWitness =
      r.definition.steps.some((t: Row) => t.reproduce) ||
      r.pins.policy.reproduction ||
      ws.policy.reproduction
    return {
      serial: 0,
      scenario: {
        ...defaults,
        witnesses: withWitness ? 1 : 0,
        reviewers: withReview ? 1 : 0,
        workers: r.definition.steps.some((s: Row) => !s.builtin && !s.reader) ? 2 : 0,
        steps: [],
        specialists: [],
        shifts: [],
      },
    }
  })
  const [editing, set] = useState(scenario)
  const view = useRemote(
    () => api.read('workflow.capacity', { id: r.id, revision: r.revision, scenario, detail: true }),
    JSON.stringify([r.id, r.revision, serial]),
    false,
  )
  const report = view.data
  const now = useNow(10000)
  const changed = JSON.stringify(editing) !== JSON.stringify(scenario)
  const expired = !!report?.stamp && now >= report.validUntil
  const drift =
    report &&
    (report.detail.generation.workflow !== r.version ||
      report.detail.generation.number !== r.started + 1 ||
      report.detail.generation.running !== r.running ||
      report.detail.generation.policy !== ws.policyVersion ||
      r.stale)
  const good = report?.stamp && !expired && !changed && !drift && r.can.start
  const policy = {
    humanReview: r.pins.policy.humanReview || ws.policy.humanReview,
    reproduction: r.pins.policy.reproduction || ws.policy.reproduction,
  }
  const check = () => request({ scenario: editing, serial: serial + 1, prior: report ?? prior })
  return (
    <div className="document cp-page">
      <PageTitle
        title="Workflow capacity"
        crumb={<BackTo fallback="workflow" id={r.id} project={r.project} />}
        meta={
          <>
            <span>{catalog(r.project)}</span>
            <span>{r.name}</span>
            <span>Revision {r.revision}</span>
          </>
        }
      >
        <Button
          icon={Download}
          disabled={!report || changed}
          onClick={() => downloadJson(report, 'poggle-estimate-' + r.id)}
        >
          Export estimate
        </Button>
        {r.can.start && (
          <Button
            variant="primary"
            icon={Play}
            disabled={!good}
            onClick={() => open('flowAction', { action: 'start', r, report })}
          >
            Start with check
          </Button>
        )}
      </PageTitle>
      <div className="cp-layout">
        {report && (
          <div className="cp-mobile" aria-live="polite">
            <div>
              <strong>{changed ? 'Check updated inputs' : resultName[report.status]}</strong>
              {!changed && (
                <p>
                  {label(report)} ·{' '}
                  {report.holds.length
                    ? 'Start on hold'
                    : number(report.detail.scenario.withinMinutes) + ' min target'}
                </p>
              )}
            </div>
            {changed ? (
              <Button form="cp-edit" type="submit" small>
                Check again
              </Button>
            ) : (
              <Button
                small
                onClick={() => document.getElementById('cp-results')?.scrollIntoView({ block: 'start' })}
              >
                View results
              </Button>
            )}
          </div>
        )}
        <form
          id="cp-edit"
          className="cp-side"
          onInvalid={(e) => {
            const section = (e.target as HTMLElement).closest('details')
            if (section) section.open = true
          }}
          onSubmit={(e) => {
            e.preventDefault()
            check()
          }}
        >
          <Editor r={r} settings={editing} set={set} limit={ws.policy.maxPerActor} policy={policy} />
          <div className="cp-buttons">
            <Button
              type="submit"
              icon={RotateCw}
              disabled={view.loading}
              variant={changed || expired ? 'primary' : ''}
            >
              {view.loading ? 'Checking…' : 'Check again'}
            </Button>
            {changed && (
              <Button variant="ghost" onClick={() => set(scenario)}>
                Undo edits
              </Button>
            )}
          </div>
          <p className="muted">An estimate creates no tasks and reserves no people, money or slots.</p>
        </form>
        <div id="cp-results" className="cp-main">
          {report && (
            <div className="cp-last">
              <Clock3 size={14} />
              {expired
                ? 'Check expired. Check again before starting.'
                : drift
                  ? 'The workflow or policy changed. Check again.'
                  : report.stamp
                    ? 'Start check valid until ' + date(report.validUntil)
                    : 'Checked ' + date(report.at)}
            </div>
          )}
          <Load data={view}>
            {(report) => (
              <Estimate
                r={r}
                report={report}
                prior={prior}
                dirty={changed}
                tryOption={({ field, value }) => {
                  const next = { ...scenario, [field]: value }
                  set(next)
                  request({ scenario: next, serial: serial + 1, prior: report })
                }}
              />
            )}
          </Load>
        </div>
      </div>
    </div>
  )
}
function Current({ id }: { id: string }) {
  const data = useRead('workflow', { id, full: true, limit: 1 })
  return <Load data={data}>{(r) => <Planner r={r} key={r.digest} />}</Load>
}
export default function Capacity({ id, run }: { id: string; run?: string }) {
  return run ? <Historical id={id} run={run} /> : <Current id={id} />
}
