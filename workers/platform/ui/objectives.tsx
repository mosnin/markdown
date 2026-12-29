import { useState } from 'react'
import {
  channels,
  defaults,
  objectives,
  kinds,
  thresholds,
  incidentActions,
  interval,
  replayRule,
  type Rule,
  type Objective,
  type MonitorRule,
  type Incident,
  type Reading,
} from '../shared/objectives'
import { api, useApp, useRemote } from './use'
import { Field, Facts, ModalForm, When, Load } from './parts'
import { useSubmit, val } from './forms'
import { capitalize, date, number, money, type Row } from './types'

const channel = (s: string) => (s === 'all' ? 'All traffic' : s === 'mcp' ? 'MCP' : capitalize(s))
export const group = (source: string) =>
  source === 'rate' ? 'Service traffic' : source === 'event' ? 'Work and quality' : 'Workspace limits'
const percent = (n: number) =>
  Number(n.toFixed(2)).toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%'
export function measurement(k: Objective, r: Reading) {
  if (r.state === 'unset') return 'No allowance set'
  if (r.total != null) {
    if (!r.total) return 'No calls'
    const count = k === 'cents' ? money : number
    return percent((r.n / r.total) * 100) + ' · ' + count(r.n) + ' of ' + count(r.total)
  }
  return number(r.n) + (k === 'reviews' || k === 'lag' ? ' min' : '')
}
const quantity = (n: number, u: string) => number(n) + ' ' + (n === 1 ? u : u + 's')
export function condition(r: Rule) {
  const spec = objectives[r.kind]
  if (spec.source === 'rate') {
    return (
      channel(r.channel!) +
      ' · Above ' +
      percent(r.limit / 100) +
      (r.deadline ? ' over ' + number(r.deadline) + ' ms' : '') +
      ' for ' +
      quantity(r.sustained!, 'minute')
    )
  }
  if (spec.source === 'event') return number(r.limit) + ' or more per minute'
  return spec.unit === '%'
    ? 'At least ' + r.limit + '% used or reserved'
    : 'At least ' + quantity(r.limit, spec.unit.slice(0, -1))
}
export const description = (r: Rule) => {
  const family = objectives[r.kind].source
  if (family === 'rate')
    return (
      'Needs ' +
      quantity(r.minimum!, 'call') +
      ' per minute. Recovers after ' +
      quantity(r.recovery!, 'healthy minute') +
      ' in a row. Missing or small samples break a streak.'
    )
  if (family === 'event')
    return 'A new incident needs acknowledgement and a recorded resolution. More breaches update the same incident.'
  return 'Checks the current workspace and recovers automatically below the threshold.'
}
function HistoryPreview({ rule }: { rule: Rule }) {
  const { prefs, ws } = useApp()
  const report = useRemote(() => api.monitor(60), 'preview:' + ws.actor.org, false)
  const [selected, choose] = useState<number>()
  return (
    <section className="full rule-history">
      <div className="flex wrap between">
        <b>Previous hour</b>
        <small>Admetos · 1 min intervals</small>
      </div>
      <Load data={report}>
        {(r) => {
          if (r.unavailable || r.group !== 1)
            return <p>Admetos history is unavailable. The rule can still monitor new activity.</p>
          if (!r.collection || ['unavailable', 'review'].includes(r.collection.status))
            return (
              <p>
                Check receipt history in Monitoring before previewing this rule. New activity is still
                monitored.
              </p>
            )
          const until = Number(r.since) + 60 * interval
          const trial = replayRule(rule, r.series, until)
          const { eligible, possible, small, silent, missing } = trial.coverage
          const sampleNotes = [
            small && small + ' below minimum',
            silent && silent + ' without calls',
            missing && missing + ' missing',
          ]
            .filter(Boolean)
            .join(' · ')
          const label = ({ at, sample, change }: (typeof trial.results)[number]) =>
            date(at - interval, prefs.timezone) +
            ' · ' +
            (!sample
              ? 'No sample'
              : (sample.state === 'insufficient'
                  ? sample.total
                    ? 'Too few calls'
                    : 'No eligible traffic'
                  : change === 'recover'
                    ? 'Recovered'
                    : change === 'open'
                      ? 'Opens incident'
                      : sample.state === 'breach'
                        ? 'Above limit'
                        : 'Within limit') +
                ' · ' +
                measurement(rule.kind, sample))
          const shown = selected != null ? trial.results[selected] : undefined
          return (
            <>
              {r.collection.status === 'waiting' && (
                <p>Some receipts are pending. This preview may change.</p>
              )}
              <div
                className="rule-plot"
                role="group"
                aria-label="Preview by minute"
                onMouseLeave={() => choose(undefined)}
              >
                {trial.results.map((r, i) => (
                  <button
                    type="button"
                    key={r.at}
                    data-state={r.sample?.state}
                    aria-label={label(r)}
                    aria-pressed={i === selected}
                    tabIndex={selected == null ? (i === 59 ? 0 : -1) : selected === i ? 0 : -1}
                    onFocus={() => choose(i)}
                    onBlur={() => choose(undefined)}
                    onMouseEnter={() => choose(i)}
                    onClick={() => choose(i)}
                    onKeyDown={(e) => {
                      const next =
                        e.key === 'ArrowLeft'
                          ? i - 1
                          : e.key === 'ArrowRight'
                            ? i + 1
                            : e.key === 'Home'
                              ? 0
                              : e.key === 'End'
                                ? 59
                                : null
                      if (next !== null) {
                        e.preventDefault()
                        ;(e.currentTarget.parentElement?.children[next] as HTMLElement)?.focus()
                      }
                    }}
                  >
                    <span />
                  </button>
                ))}
              </div>
              <p aria-live="polite">
                {shown
                  ? label(shown)
                  : trial.measured
                    ? trial.measured +
                      ' of 60 minutes measured · ' +
                      trial.breaches +
                      ' breached' +
                      (objectives[rule.kind].source === 'rate'
                        ? ' · ' + trial.opens + ' opened · ' + trial.recoveries + ' recovered'
                        : '')
                    : 'No eligible minutes yet. Monitoring starts with the next full minute.'}
              </p>
              {objectives[rule.kind].source === 'rate' && (
                <div className="rule-coverage">
                  <span>
                    {eligible} of {possible} possible {rule.sustained}-minute spans measured
                  </span>
                  {sampleNotes && <small>{sampleNotes}</small>}
                  {!eligible && trial.measured + small > 0 && (
                    <small className="warning">
                      No span met the sample requirements. Review the minimum or the channel.
                    </small>
                  )}
                </div>
              )}
            </>
          )
        }}
      </Load>
    </section>
  )
}

type EditProps = { stored?: MonitorRule; rules: MonitorRule[]; initialKind?: Objective }
function Editor({ stored, rules, initialKind }: EditProps) {
  const { send, done } = useSubmit()
  const { ws, go } = useApp()
  const available = stored
    ? [stored.kind]
    : kinds.filter((k) => !rules.some((r) => r.enabled && r.kind === k))
  const first = initialKind ?? available[0]!
  const initial = stored?.rule ?? rules.find((r) => r.kind === first)?.rule ?? defaults(first)
  const [draft, set] = useState<Rule>(initial)
  const [value, amount] = useState(
    String(initial.limit / (objectives[initial.kind].source === 'rate' ? 100 : 1)),
  )
  const spec = objectives[draft.kind]
  const factor = spec.source === 'rate' ? 100 : 1
  const rule = { ...draft, limit: Math.round(Number(value) * factor) }
  const previous = stored ?? rules.find((r) => r.kind === draft.kind)
  const patch = (v: Partial<Rule>) => set((d) => ({ ...d, ...v }))
  const numeric = (key: 'sustained' | 'recovery' | 'minimum', title: string, maximum = 10) => (
    <Field label={title} wide={key === 'minimum'}>
      <input
        required
        type="number"
        min={1}
        max={maximum}
        step={1}
        value={draft[key] || ''}
        onChange={(e) => patch({ [key]: Number(e.target.value) })}
      />
    </Field>
  )
  const limited =
    draft.kind === 'tokens'
      ? !ws.policy.dailyTokens
      : draft.kind === 'cents'
        ? !ws.policy.dailyCents
        : false
  const valid =
    value !== '' &&
    rule.limit >= spec.min &&
    rule.limit <= spec.max &&
    (spec.source !== 'rate' || !!(draft.minimum && draft.sustained && draft.recovery))
  const added = stored?.enabled
  return (
    <ModalForm
      title={added ? 'Edit alert rule' : 'New alert rule'}
      action={added ? 'Save changes' : 'Enable rule'}
      disabled={!valid || limited}
      description={ws.actor.workspace + ' / Workspace administrators'}
      submit={async () => {
        await send('objective.save', { action: 'save', expected: previous?.version ?? 0, rule })
        done(
          added ? 'Rule updated' : 'Monitoring enabled',
          objectives[rule.kind].source === 'gauge'
            ? 'Checked the current workspace.'
            : 'The first complete minute will be checked.',
        )
        go('monitor', 'rules', {}, true)
      }}
    >
      <Field label="Condition" wide hint={spec.description}>
        <select
          disabled={!!stored}
          value={draft.kind}
          onChange={(e) => {
            const kind = e.target.value as Objective
            const next = rules.find((x) => x.kind === kind)?.rule ?? defaults(kind)
            set(next)
            amount(String(next.limit / (objectives[kind].source === 'rate' ? 100 : 1)))
          }}
        >
          {['rate', 'event', 'gauge'].map((family) => {
            const options = available.filter((k) => objectives[k].source === family)
            return options.length ? (
              <optgroup key={family} label={group(family)}>
                {options.map((k) => (
                  <option key={k} value={k}>
                    {objectives[k].title}
                  </option>
                ))}
              </optgroup>
            ) : null
          })}
        </select>
      </Field>
      {spec.source === 'rate' && (
        <Field label="Channel">
          <select
            value={draft.channel}
            onChange={(e) => patch({ channel: e.target.value as Rule['channel'] })}
          >
            {channels.map((k) => (
              <option value={k} key={k}>
                {channel(k)}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field
        label={spec.source === 'rate' ? 'Maximum rate (%)' : 'Threshold (' + spec.unit + ')'}
        wide={spec.source !== 'rate'}
      >
        <input
          type="number"
          required
          step={1 / factor}
          min={spec.min / factor}
          max={spec.max / factor}
          value={value}
          onChange={(e) => amount(e.target.value)}
        />
      </Field>
      {draft.kind === 'slow' && (
        <Field wide label="Latency budget">
          <select value={draft.deadline} onChange={(e) => patch({ deadline: Number(e.target.value) })}>
            {thresholds.map((ms) => (
              <option key={ms} value={ms}>
                {number(ms)} ms
              </option>
            ))}
          </select>
        </Field>
      )}
      {spec.source === 'rate' && (
        <>
          {numeric('minimum', 'Minimum calls per minute', 10_000_000)}
          {numeric('sustained', 'Consecutive minutes to open')}
          {numeric('recovery', 'Healthy minutes to recover')}
        </>
      )}
      {limited ? (
        <p className="full warning">
          Set the daily allowance in Workspace settings before enabling this rule.
        </p>
      ) : (
        valid && <p className="full muted">{description(rule)}</p>
      )}
      {spec.source !== 'gauge' && valid && <HistoryPreview rule={rule} />}
      <p className="full rule-footnote">
        Only admins and owners see incidents. Admetos collects transition counts. Rules never pause work.
      </p>
    </ModalForm>
  )
}
export function ObjectiveDialog({ data }: { data: Row }) {
  const { send, done } = useSubmit()
  const r = data.stored as MonitorRule
  if (!data.disable) return <Editor stored={r} rules={data.rules ?? []} initialKind={data.initial} />
  const active = data.active as Incident | undefined
  return (
    <ModalForm
      title="Turn off alert rule"
      action="Turn off rule"
      description={objectives[r.kind].title}
      danger
      submit={async () => {
        await send('objective.save', {
          action: 'disable',
          kind: r.kind,
          expected: r.version,
          incident: active ? { id: active.id, expected: active.version } : null,
        })
        done(
          'Rule turned off',
          active ? 'The open incident was ended without a recovery.' : 'No new incidents will be opened.',
        )
      }}
    >
      <p className="full">{condition(r.rule)}</p>
      {active ? (
        <label className="check-line full">
          <input type="checkbox" required />
          End the current incident as disabled without recording a recovery.
        </label>
      ) : (
        <p className="full">
          This stops future alerts for this condition. Previous incidents stay in history.
        </p>
      )}
    </ModalForm>
  )
}
export function IncidentDialog({ data }: { data: Row }) {
  const { send, done } = useSubmit()
  const r = data.row as Incident
  const ack = data.action === 'acknowledge'
  return (
    <ModalForm
      title={ack ? 'Acknowledge incident' : 'Resolve incident'}
      action={ack ? 'Acknowledge' : 'Record resolution'}
      description={objectives[r.kind].title}
      submit={async (f) => {
        await send('incident.answer', {
          action: data.action,
          id: r.id,
          expected: r.version,
          ...(ack ? {} : { reason: val(f, 'reason') }),
        })
        done(ack ? 'Incident acknowledged' : 'Resolution recorded')
      }}
    >
      <div className="full">
        <Facts
          items={[
            ['Opened', <When full at={r.opened} />],
            ['Last breach', measurement(r.kind, r.lastBad)],
            ['Rule', condition(r.rule)],
          ]}
        />
      </div>
      {ack ? (
        <p className="full">
          This records that you have seen the incident. The alert stays open and monitoring continues.
        </p>
      ) : (
        <>
          <Field wide label="Resolution">
            <select name="reason" required defaultValue="">
              <option value="" disabled>
                Choose the outcome
              </option>
              {Object.entries(incidentActions).map(([k, title]) => (
                <option value={k} key={k}>
                  {title}
                </option>
              ))}
            </select>
          </Field>
          <label className="check-line full">
            <input type="checkbox" required />I reviewed the affected work. This decision does not change
            its verification results.
          </label>
        </>
      )}
    </ModalForm>
  )
}
