// A single state machine drives historical previews and live objective decisions.
// Durations are UTC. No client can write the samples that feed an incident.
export const interval = 60_000
export const latencyBuckets = [25, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000] as const
export const thresholds = latencyBuckets.slice(0, -1)
export const channels = ['all', 'browser', 'agent', 'mcp', 'product', 'system'] as const

type Source = 'rate' | 'event' | 'gauge'
type Descriptor = {
  title: string
  source: Source
  description: string
  initial: number
  min: number
  max: number
  unit: string
}
function rate(title: string, description: string, initial: number): Descriptor {
  return { title, description, source: 'rate', unit: '%', initial, min: 0, max: 9999 }
}
function count(title: string, description: string, initial = 1): Descriptor {
  return { title, description, source: 'event', unit: 'per minute', initial, min: 1, max: 1_000_000 }
}
function gauge(title: string, description: string, unit: string, initial: number, max: number): Descriptor {
  return { title, description, source: 'gauge', unit, initial, min: 1, max }
}
export const objectives = {
  errors: rate(
    'Service errors',
    'Server failures as a share of successful calls and server failures.',
    100,
  ),
  slow: rate('Slow calls', 'Calls taking longer than the selected latency bucket.', 500),
  denied: rate('Access denials', 'Calls refused for missing or insufficient authority.', 1000),
  mismatch: count('Reproduction disagreements', 'An independent result disagreed with the submission.'),
  effectsRefuted: count('Refuted effects', 'A source contradicted an approved expectation.'),
  failed: count('Failed checks', 'A verification failed a required check.', 5),
  expired: count('Expired assignments', 'A work lease expired before handoff or submission.', 3),
  deliveryHolds: count('Stopped subscriptions', 'A subscriber stopped receiving work.'),
  paused: count('Held workflows', 'A workflow could not issue a scheduled run.'),
  readerTimeouts: count(
    'Reader timeouts',
    'A hosted selection did not finish before the assignment deadline.',
  ),
  readerUnknown: count(
    'Unknown reader usage',
    'A hosted request was charged at its full reservation because usage could not be confirmed.',
  ),
  readerReturned: count('Returned evidence', 'A reviewer requested changes to a hosted selection.'),
  reviews: gauge('Review wait', 'Age of the oldest task waiting for a decision.', 'minutes', 60, 43200),
  unknown: gauge(
    'Uncertain tool calls',
    'Calls whose provider outcome still needs reconciliation.',
    'calls',
    1,
    1000000,
  ),
  lag: gauge(
    'Missing telemetry receipt',
    'Time since the oldest unconfirmed minute closed.',
    'minutes',
    5,
    1440,
  ),
  tokens: gauge(
    'Daily token allowance',
    'Reported and reserved tokens against the UTC daily allowance.',
    '%',
    80,
    100,
  ),
  cents: gauge(
    'Daily cost allowance',
    'Reported and reserved cost against the UTC daily allowance.',
    '%',
    80,
    100,
  ),
}
export type Objective = keyof typeof objectives
export const kinds = Object.keys(objectives) as [Objective, ...Objective[]]
export type Rule = {
  kind: Objective
  limit: number
  // Required only on rate objectives. Rate limits are in basis points.
  channel?: (typeof channels)[number]
  minimum?: number
  sustained?: number
  recovery?: number
  deadline?: number
}
export const incidentActions = {
  corrected: 'Underlying work corrected',
  confirmed: 'Confirmed expected behavior',
  review: 'Review completed',
}
export type Disposition = keyof typeof incidentActions
export function defaults(kind: Objective): Rule {
  const d = objectives[kind]
  return {
    kind,
    limit: d.initial,
    ...(d.source === 'rate' ? { channel: 'all' as const, minimum: 20, sustained: 2, recovery: 2 } : {}),
    ...(kind === 'slow' ? { deadline: 1000 } : {}),
  }
}
export interface Bucket {
  channel: string
  operation?: string
  calls: number
  denied: number
  errors: number
  conflicts: number
  histogram: number[]
}
export interface Reading {
  at: number
  // Rates and budgets retain integers for both numerator and denominator.
  n: number
  total?: number
  state: 'breach' | 'clear' | 'insufficient' | 'unset'
}
export interface Track {
  last: Reading
  streak: number
}
export type Change = 'open' | 'recover' | 'repeat' | 'none'
export interface Incident {
  id: string
  seq: number
  kind: Objective
  version: number
  rule: Rule
  revision: number
  opened: number
  first: Reading
  peak: Reading
  lastBad: Reading
  breaches: number
  acknowledged: number | null
  acknowledger: string | null
  ended: number | null
  ending: 'recovered' | 'resolved' | 'disabled' | null
  reason: Disposition | null
  closer: string | null
  final: Reading | null
}
export interface MonitorRule {
  kind: Objective
  version: number
  enabled: boolean
  updated: number
  since: number
  author: string
  rule: Rule
  track: Track | null
  due: number | null
}
export interface Incidents {
  at: number
  rules: MonitorRule[]
  open: Incident[]
  history: Incident[]
  cursor?: number
  focus?: Incident
}
export function windowReading(
  rule: Rule,
  at: number,
  bins: Bucket[],
  signals: Record<string, number>,
): Reading {
  const { kind, limit } = rule
  if (objectives[kind].source === 'event') {
    const n = signals[kind] ?? 0
    return { at, n, state: n >= limit ? 'breach' : 'clear' }
  }
  let n = 0,
    total = 0
  const bound = thresholds.findIndex((ms) => ms === rule.deadline)
  for (const b of bins) {
    if (b.operation === 'monitor' || (rule.channel !== 'all' && rule.channel !== b.channel)) continue
    if (kind === 'errors') {
      n += b.errors
      total += b.calls - b.conflicts - b.denied
    } else if (kind === 'denied') {
      n += b.denied
      total += b.calls
    } else if (kind === 'slow') {
      for (let i = bound + 1; i < b.histogram.length; i++) n += b.histogram[i]!
      total += b.calls
    }
  }
  return {
    at,
    n,
    total,
    state: total < (rule.minimum ?? 1) ? 'insufficient' : n * 10000 > limit * total ? 'breach' : 'clear',
  }
}
export function stepRule(
  rule: Rule,
  prev: Track | null,
  next: Reading,
  active: boolean,
): { track: Track; change: Change } {
  const source = objectives[rule.kind].source
  if (prev && source !== 'gauge' && prev.last.at >= next.at) return { track: prev, change: 'none' }
  const consecutive =
    source === 'rate' && prev?.last.state === next.state && next.at === prev.last.at + interval
  const streak =
    next.state === 'insufficient' || next.state === 'unset'
      ? 0
      : consecutive
        ? Math.min(10, prev.streak + 1)
        : 1
  const track = { last: next, streak }
  const change =
    next.state === 'breach'
      ? active
        ? 'repeat'
        : streak >= (rule.sustained ?? 1)
          ? 'open'
          : 'none'
      : active && source !== 'event' && next.state === 'clear' && streak >= (rule.recovery ?? 1)
        ? 'recover'
        : 'none'
  return { track, change }
}

export type TrialMinute = { name: string; objectives?: Bucket[]; signals?: Record<string, number> }
export function replayRule(rule: Rule, series: TrialMinute[], until: number) {
  const byTime = new Map(series.map((row) => [Number(row.name), row]))
  const results: { at: number; sample?: Reading; change: Change }[] = []
  let track: Track | null = null,
    active = false
  let opens = 0,
    breaches = 0,
    recoveries = 0,
    measured = 0
  for (let at = until - 59 * interval; at <= until; at += interval) {
    const row = byTime.get(at - interval)
    if (!row || objectives[rule.kind].source === 'gauge' || !row.objectives) {
      results.push({ at, change: 'none' })
      continue
    }
    const sample = windowReading(rule, at, row.objectives, row.signals ?? {})
    const verdict = stepRule(rule, track, sample, active)
    track = verdict.track
    if (sample.state === 'clear' || sample.state === 'breach') measured++
    if (sample.state === 'breach') breaches++
    if (verdict.change === 'open') {
      opens++
      active = true
    }
    if (verdict.change === 'recover') {
      recoveries++
      active = false
    }
    results.push({ at, sample, change: verdict.change })
  }
  // Count complete measurement spans independent of the observed outcomes.
  // A threshold above the traffic floor can quietly prevent every opening.
  let consecutive = 0,
    longest = 0,
    eligible = 0,
    small = 0,
    silent = 0,
    missing = 0
  const required = rule.sustained ?? 1
  for (const { sample } of results) {
    if (!sample || sample.state === 'insufficient') {
      consecutive = 0
      if (!sample) missing++
      else if (sample.total === 0) silent++
      else small++
      continue
    }
    consecutive++
    longest = Math.max(longest, consecutive)
    if (consecutive >= required) eligible++
  }
  return {
    results,
    opens,
    breaches,
    recoveries,
    measured,
    coverage: { eligible, possible: results.length - required + 1, longest, small, silent, missing },
  }
}
