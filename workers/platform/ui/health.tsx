import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Field, Select, Subhead, When } from './parts'
import { useApp } from './use'
import { money, number, relative, type Row, type View } from './types'

export function pressureAlerts(l: Row) {
  const alerts: string[] = []
  if (l.pause) alerts.push('Dispatch is paused for the workspace.')
  else if (!l.allowAgents) alerts.push('Agent access is off. Only people can claim work.')
  if (l.unknown)
    alerts.push('A tool may have changed another product. Resolve the outstanding effects before retrying.')
  if (l.oldestReview && l.at - l.oldestReview >= 86400000)
    alerts.push('The oldest review has waited at least 24 hours.')
  if (l.active >= l.maxActive && l.queued)
    alerts.push('All workspace slots are occupied while tasks are queued.')
  for (const k of ['tokens', 'cents'])
    if (l.limits[k] && l.used[k] + l.reserved[k] >= l.limits[k])
      alerts.push('The daily ' + (k === 'tokens' ? 'token' : 'cost') + ' limit is fully used or reserved.')
  return alerts
}

export function Pressure({ live: l }: { live: Row }) {
  const { go } = useApp()
  const item = (name: string, value: string, view: View, params?: Record<string, string>) => (
    <button type="button" onClick={() => go(view, undefined, { project: '', ...params })}>
      <span>
        {name}
        <ArrowUpRight size={12} />
      </span>
      <strong>{value}</strong>
    </button>
  )
  return (
    <section>
      <Subhead title="Fleet now">
        <small>
          As of <When at={l.at} full />
        </small>
      </Subhead>
      <div className="fleet-summary">
        {item('Active slots', number(l.active) + ' / ' + number(l.maxActive), 'sessions')}
        {item('Queued¹', number(l.queued), 'work', { state: 'queued' })}
        {item('Blocked', number(l.blocked), 'work', { state: 'blocked' })}
        {item('In review', number(l.review), 'review')}
        {item('Tool decisions', number(l.approvals + l.unknown), 'tools')}
        {item('Waiting triggers', number(l.backlog), 'workflows')}
      </div>
      <div className="budget-pair">
        {['tokens', 'cents'].map((k) => {
          const amount = k === 'tokens' ? number : money
          const used = l.used[k],
            cap = l.limits[k],
            reserved = l.reserved[k]
          return (
            <div key={k}>
              <div className="flex between wrap">
                <span>{k === 'tokens' ? 'Tokens' : 'Reported cost'} today</span>
                <strong>
                  {amount(used)} <span>/ {cap ? amount(cap) : 'No cap'}</span>
                </strong>
              </div>
              {cap ? (
                <div className="capacity-line" aria-hidden="true">
                  <i style={{ width: Math.min(100, (100 * used) / cap) + '%' }} />
                  <i style={{ width: (100 * Math.min(reserved, Math.max(0, cap - used))) / cap + '%' }} />
                </div>
              ) : null}
              <small>
                {amount(reserved)} reserved
                {cap ? ' · ' + amount(Math.max(0, cap - used - reserved)) + ' remaining' : ''}
              </small>
            </div>
          )
        })}
      </div>
      <small>
        ¹ Prerequisites met. Schedules, locks and project limits still apply. Budgets reset at 00:00 UTC.
        {l.review
          ? ' Oldest review ' +
            (l.at - l.oldestReview < 60000
              ? 'under a minute ago'
              : relative(l.oldestReview, l.at) + ' ago') +
            '.'
          : ''}
      </small>
    </section>
  )
}
const measures: Record<string, string[][]> = {
  Work: [
    ['planned', 'Tasks planned'],
    ['claims', 'Leases started'],
    ['submissions', 'Submissions'],
    ['handoffs', 'Handed off'],
    ['blocks', 'Blocked outcomes'],
    ['expired', 'Leases expired'],
    ['retries', 'Manual retries'],
    ['requeued', 'Inputs reopened'],
  ],
  Quality: [
    ['passed', 'Verification passed'],
    ['failed', 'Verification failed'],
    ['held', 'Verification held'],
    ['reviewEntries', 'Review requests'],
    ['reviewAccepted', 'Reviewer accepted'],
    ['autoAccepted', 'Auto-accepted'],
    ['returned', 'Returned for changes'],
    ['witnesses', 'Independent checks'],
    ['matched', 'Matched results'],
    ['mismatch', 'Mismatches'],
    ['unresolved', 'Inconclusive checks'],
    ['witnessExpired', 'Check expired'],
  ],
  Workflows: [
    ['launched', 'Runs launched'],
    ['completed', 'Runs completed'],
    ['cancelled', 'Runs cancelled'],
    ['invalidated', 'Runs invalidated'],
    ['skipped', 'Triggers skipped'],
    ['paused', 'Workflows held'],
    ['builtinsFinished', 'Built-in results submitted'],
    ['builtinsBlocked', 'Built-in steps blocked'],
  ],
  'Evidence reader': [
    ['readerStarted', 'Reader attempts'],
    ['readerCompleted', 'Submitted for review'],
    ['readerBlocked', 'Blocked before review'],
    ['readerTimeouts', 'Timed out'],
    ['readerNoMatch', 'No evidence selected'],
    ['readerUnknown', 'Unconfirmed usage'],
    ['readerApproved', 'Accepted selections'],
    ['readerReturned', 'Returned selections'],
    ['readerInputTokens', 'Input tokens'],
    ['readerOutputTokens', 'Output tokens'],
    ['readerMicros', 'Estimated cost (µUSD)'],
    ['readerElapsedMs', 'Total wall time (ms)'],
  ],
  'External actions': [
    ['toolRequests', 'Requests'],
    ['toolApproved', 'Approved'],
    ['toolRejected', 'Rejected'],
    ['toolStarted', 'Started'],
    ['toolReported', 'Reported by caller'],
    ['toolUnknown', 'Uncertain effects'],
    ['toolConfirmed', 'Confirmed by reviewer'],
    ['toolNoEffect', 'No effect reported'],
    ['rolloutHalted', 'Rollouts halted'],
    ['promoted', 'Changes promoted'],
    ['undo', 'Reversals applied'],
  ],
  Connections: [
    ['receiverReports', 'Events confirmed by agents'],
    ['busConfirmed', 'Events confirmed by Admetos'],
    ['deliveryRetries', 'Batch retries'],
    ['deliveryHolds', 'Subscriptions held'],
    ['effectsVerified', 'Effects verified'],
    ['effectsRefuted', 'Effects refuted'],
    ['effectsUnknown', 'Effects unresolved'],
  ],
  Usage: [
    ['tokens', 'Reported tokens'],
    ['cents', 'Reported cost'],
    ['missingUsage', 'Missing reports'],
    ['audioSeconds', 'Reserved audio (s)'],
    ['indexInputs', 'Index inputs'],
    ['queryInputs', 'Search inputs'],
    ['embeddingErrors', 'Embedding failures'],
  ],
}
export function Outcomes({ report: r }: { report: Row }) {
  const [area, change] = useState('Work')
  const l = r.queue.live.signals
  return (
    <section>
      <Subhead title="Committed outcomes">
        <Select
          label="Outcome group"
          options={Object.keys(measures).map((k) => [k, k])}
          value={area}
          change={change}
        />
      </Subhead>
      <div className="table-frame">
        <table className="list-table metrics outcome-table" aria-label="Committed outcomes">
          <thead>
            <tr>
              <th>Event</th>
              <th>Open minute</th>
              <th>
                {r.collection?.status === 'matched' ? 'Confirmed' : 'Reported'} · {r.minutes / 60}h
              </th>
            </tr>
          </thead>
          <tbody>
            {measures[area]!.map(([key, label]) => {
              const format = key === 'cents' ? money : number
              return (
                <tr key={key}>
                  <td>{label}</td>
                  <td>{format(l[key!] ?? 0)}</td>
                  <td>{r.windows && !r.unavailable ? format(r.signals[key!] ?? 0) : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p>
        The open minute comes directly from the workspace. Admetos totals include later retries with new
        work. Confirmed totals require matching receipts for all observed minutes. Replaying a receipt adds
        nothing.
        {area === 'Quality'
          ? ' Verification includes standalone runs. Passing a check and accepting a task are separate decisions.'
          : ''}
      </p>
    </section>
  )
}
export function Economics({ signals: s }: { signals: Row }) {
  const [review, setReview] = useState(''),
    [target, setTarget] = useState('')
  const decisions = (s.returned || 0) + (s.reviewAccepted || 0)
  const accepted = (s.autoAccepted || 0) + (s.reviewAccepted || 0)
  const missing = s.missingUsage || 0
  const valid = (str: string) => /^([0-9]{1,7})(\.[0-9]{1,2})?$/.test(str)
  const projection = valid(review)
    ? ((s.cents || 0) + Math.round(Number(review) * 100) * decisions) / accepted
    : null
  const ceiling = valid(target)
    ? (Math.round(Number(target) * 100) * accepted - (s.cents || 0)) / decisions
    : null
  return (
    <section>
      <Subhead title="Cost per acceptance" />
      <p>
        {money(s.cents || 0)} reported across this period · {number(accepted)} acceptances ·{' '}
        {number(decisions)} human reviews · {number(missing)} missing usage reports.
      </p>
      {missing || !accepted || s.cents == null ? (
        <p className="warning">
          {missing
            ? 'Incomplete usage. Ask runners to include final token and cost totals, even when both are zero.'
            : 'An estimate requires reported usage and at least one acceptance in the selected period.'}
        </p>
      ) : (
        <>
          <div className="scenario-inputs">
            <Field label="Cost per human review (USD)" hint="Include returns for rework.">
              <input
                inputMode="decimal"
                value={review}
                maxLength={10}
                placeholder="Enter amount"
                onChange={(e) => setReview(e.target.value)}
              />
            </Field>
            <Field label="Target per acceptance (USD)" hint="Optional budget for one result.">
              <input
                inputMode="decimal"
                value={target}
                maxLength={10}
                placeholder="Enter amount"
                onChange={(e) => setTarget(e.target.value)}
              />
            </Field>
          </div>
          <output className="cost-forecast">
            {projection !== null
              ? 'Estimated cost per acceptance ' + money(projection) + '. '
              : review
                ? 'Use a positive amount or zero with up to two decimal places. '
                : 'Reported cost per acceptance ' + money(s.cents / accepted) + '. '}
            {ceiling === null
              ? target
                ? 'Enter a target in dollars and cents.'
                : ''
              : !decisions
                ? 'No review decisions to price.'
                : ceiling < 0
                  ? 'Reported costs alone exceed the target.'
                  : 'Maximum per review at this target ' + money(Math.floor(ceiling)) + '.'}
          </output>
          <p>
            Scenario only. Period totals include unfinished attempts and may span different tasks. Estimates
            exclude unreported provider fees and hosting. Inputs stay in this tab.
          </p>
        </>
      )}
    </section>
  )
}
