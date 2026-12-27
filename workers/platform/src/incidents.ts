import { z } from 'zod'
import type { Context } from './context'
import { check, id, json, newId, parse, type Row } from './model'
import { monitorAudience } from './incident-schema'
import { measure } from './meter'
import {
  interval,
  channels,
  kinds,
  thresholds,
  objectives,
  stepRule,
  windowReading,
  type Bucket,
  type Rule,
  type MonitorRule,
  type Incident,
  type Reading,
  type Objective,
  type Disposition,
} from '../shared/objectives'

const counter = z.number().int().nonnegative().safe()
const version = z.number().int().positive().safe()
const kind = z.enum(kinds)
const definition = z
  .strictObject({
    kind,
    limit: counter,
    channel: z.enum(channels).optional(),
    minimum: z.number().int().min(1).max(10_000_000).optional(),
    deadline: counter.optional(),
    sustained: z.number().int().min(1).max(10).optional(),
    recovery: z.number().int().min(1).max(10).optional(),
  })
  .refine((r) => {
    const d = objectives[r.kind]
    if (r.limit < d.min || r.limit > d.max) return false
    if (r.kind === 'slow' ? !thresholds.some((t) => t === r.deadline) : r.deadline !== undefined)
      return false
    return [r.minimum, r.sustained, r.recovery, r.channel].every(
      (v) => (v !== undefined) === (d.source === 'rate'),
    )
  })
const save = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('save'), rule: definition, expected: counter }),
  z.strictObject({
    action: z.literal('disable'),
    kind,
    expected: version,
    incident: z.strictObject({ id, expected: version }).nullable(),
  }),
])
const respond = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('acknowledge'), id, expected: version }),
  z.strictObject({
    action: z.literal('resolve'),
    id,
    expected: version,
    reason: z.enum(['corrected', 'confirmed', 'review']),
  }),
])
function ruleOf(r: Row): MonitorRule {
  return {
    kind: r.kind,
    enabled: !!r.enabled,
    version: r.version,
    updated: r.updated,
    since: r.since,
    author: r.author,
    rule: JSON.parse(r.config),
    track: r.track ? JSON.parse(r.track) : null,
    due: r.due,
  }
}
function incidentOf(r: Row): Incident {
  return {
    id: r.id,
    seq: r.seq,
    kind: r.kind,
    version: r.version,
    revision: r.revision,
    rule: JSON.parse(r.definition),
    opened: r.opened,
    first: JSON.parse(r.first),
    peak: JSON.parse(r.peak),
    lastBad: JSON.parse(r.last_bad),
    breaches: r.breaches,
    acknowledged: r.acknowledged,
    acknowledger: r.acknowledger,
    ended: r.ended,
    ending: r.ending,
    reason: r.reason,
    closer: r.closer,
    final: r.final ? JSON.parse(r.final) : null,
  }
}
export function incidents(c: Context, input: unknown) {
  c.requireManager()
  const a = parse(
    z.strictObject({
      before: version.optional(),
      limit: z.number().int().min(1).max(40).default(15),
      id: id.optional(),
    }),
    input,
  )
  const rows = c.query(
    'SELECT * FROM incidents WHERE ended IS NOT NULL AND seq<? ORDER BY seq DESC LIMIT ?',
    a.before ?? Number.MAX_SAFE_INTEGER,
    a.limit + 1,
  )
  const focus = a.id ? c.must('SELECT * FROM incidents WHERE id=?', a.id) : null
  return {
    at: c.now,
    rules: c.query('SELECT * FROM objective_rules ORDER BY kind').map(ruleOf),
    open: c.query('SELECT * FROM incidents WHERE ended IS NULL ORDER BY seq DESC').map(incidentOf),
    history: rows.slice(0, a.limit).map(incidentOf),
    ...(rows.length > a.limit ? { cursor: rows[a.limit - 1]!.seq } : {}),
    ...(focus ? { focus: incidentOf(focus) } : {}),
  }
}
function current(c: Context, k: Objective) {
  const r = c.one('SELECT * FROM incidents WHERE kind=? AND ended IS NULL', k)
  return r ? incidentOf(r) : null
}
function notify(
  c: Context,
  change: 'opened' | 'acknowledged' | 'recovered' | 'resolved' | 'disabled',
  id: string,
  kind: Objective,
  reason?: Disposition,
) {
  const name = {
    opened: 'incidentsOpened',
    acknowledged: 'incidentsAcknowledged',
    recovered: 'incidentsRecovered',
    resolved: 'incidentsResolved',
    disabled: 'incidentsStopped',
  } as const
  // Only numbers leave this workspace. No operator, rule, condition or incident identifiers.
  measure(c.db, c.now, name[change])
  c.event('incident.' + change, id, null, { kind, ...(reason ? { reason } : {}) }, monitorAudience)
}
function close(
  c: Context,
  r: Incident,
  ending: NonNullable<Incident['ending']>,
  last: Reading | null,
  reason?: Disposition,
) {
  c.query(
    'UPDATE incidents SET ended=?,ending=?,closer=?,reason=?,final=?,version=version+1 WHERE id=? AND ended IS NULL',
    c.now,
    ending,
    c.actor.actor,
    reason ?? null,
    last ? json(last) : null,
    r.id,
  )
  notify(c, ending, r.id, r.kind, reason)
}
export function answerIncident(c: Context, input: unknown) {
  c.requireManager()
  const a = parse(respond, input)
  const row = incidentOf(c.must('SELECT * FROM incidents WHERE id=?', a.id))
  c.expected(row.version, a.expected)
  check(row.ended === null, 409, 'incident_closed', 'This incident has already ended.')
  if (a.action === 'acknowledge') {
    check(
      row.acknowledged === null,
      409,
      'already_acknowledged',
      'Another operator has acknowledged this incident.',
    )
    c.query(
      'UPDATE incidents SET acknowledged=?,acknowledger=?,version=version+1 WHERE id=?',
      c.now,
      c.actor.actor,
      row.id,
    )
    notify(c, 'acknowledged', row.id, row.kind)
  } else {
    check(
      objectives[row.kind].source === 'event',
      409,
      'automatic_recovery',
      'This rule needs a healthy measurement.',
    )
    check(
      row.acknowledged !== null,
      409,
      'acknowledge_first',
      'Acknowledge the incident before recording a resolution.',
    )
    close(c, row, 'resolved', null, a.reason)
  }
  return { id: row.id, version: row.version + 1 }
}
export function saveRule(c: Context, input: unknown) {
  c.requireManager()
  const a = parse(save, input)
  const key = a.action === 'save' ? a.rule.kind : a.kind
  const old = c.one('SELECT * FROM objective_rules WHERE kind=?', key)
  c.expected(old?.version ?? 0, a.expected)
  const open = current(c, key)
  const version = a.expected + 1
  if (a.action === 'disable') {
    check(old?.enabled, 409, 'not_enabled', 'This rule is already off.')
    check(
      (open === null && a.incident === null) ||
        (open && a.incident && a.incident.id === open.id && a.incident.expected === open.version),
      409,
      'incident_changed',
      'Refresh the incident before turning off this rule.',
    )
    if (open) close(c, open, 'disabled', null)
    c.query(
      'UPDATE objective_rules SET version=?,updated=?,author=?,enabled=0,due=NULL WHERE kind=?',
      version,
      c.now,
      c.actor.actor,
      key,
    )
    c.event('objective.disabled', key, null, { version }, monitorAudience)
    return { kind: key, version, enabled: false }
  }
  check(!open, 409, 'incident_open', 'An incident is active. Review it before changing the rule.')
  const family = objectives[key].source
  const since = family === 'gauge' ? c.now : Math.ceil(c.now / interval) * interval
  c.query(
    `INSERT INTO objective_rules(kind,family,enabled,version,updated,since,author,config) VALUES(?,?,1,?,?,?,?,?)
    ON CONFLICT(kind) DO UPDATE SET enabled=1,version=excluded.version,updated=excluded.updated,
    since=excluded.since,author=excluded.author,config=excluded.config,track=NULL,due=NULL`,
    key,
    family,
    version,
    c.now,
    since,
    c.actor.actor,
    json(a.rule),
  )
  c.event('objective.saved', key, null, { version, rule: a.rule, since }, monitorAudience)
  if (family === 'gauge') checkGauges(c, key)
  return { kind: key, version, enabled: true, since }
}

function assess(
  c: Context,
  monitor: MonitorRule,
  open: Incident | null,
  sample: Reading,
  due: number | null = null,
) {
  const { rule, kind, version, track } = monitor
  const gauge = objectives[kind].source === 'gauge'
  // The network may lose an acknowledgement after committing a frame.
  // A replay must never move a detector forward again, even after resolution.
  if (!gauge && (sample.at - interval < monitor.since || (track && sample.at <= track.last.at))) return
  if (gauge && track && sample.at < track.last.at) return
  const answer = stepRule(rule, track, sample, !!open)
  if (
    gauge &&
    due === monitor.due &&
    track &&
    track.last.n === sample.n &&
    track.last.total === sample.total &&
    track.last.state === sample.state &&
    Math.floor(track.last.at / interval) === Math.floor(sample.at / interval)
  )
    return
  c.query('UPDATE objective_rules SET track=?,due=? WHERE kind=?', json(answer.track), due, kind)
  if (answer.change === 'open') {
    const id = newId('inc')
    const body = json(sample)
    c.query(
      `INSERT INTO incidents(id,kind,version,revision,definition,opened,first,peak,last_bad,breaches)
   VALUES(?,?,1,?,?,?,?,?,?,1)`,
      id,
      kind,
      version,
      json(rule),
      c.now,
      body,
      body,
      body,
    )
    notify(c, 'opened', id, kind)
  } else if (answer.change === 'recover' && open) {
    close(c, open, 'recovered', sample)
  } else if (answer.change === 'repeat' && open) {
    const prev = open.peak
    const worse = sample.n / (sample.total ?? 1) > prev.n / (prev.total ?? 1)
    // Count distinct breached minutes. A queue gauge may be sampled many
    // times during one alarm burst, so only report its latest value and peak.
    if (gauge && open.lastBad.n === sample.n && open.lastBad.total === sample.total) return
    c.query(
      `UPDATE incidents SET peak=?,last_bad=?,breaches=breaches+?,version=version+1 WHERE id=?`,
      json(worse ? sample : prev),
      json(sample),
      gauge ? 0 : 1,
      open.id,
    )
  }
}
function evaluate(c: Context, rows: Row[], get: (rule: Rule) => { sample: Reading; due?: number | null }) {
  if (!rows.length) return
  const live = new Map(
    c.query('SELECT * FROM incidents WHERE ended IS NULL').map((r) => [r.kind, incidentOf(r)]),
  )
  for (const row of rows) {
    const config = ruleOf(row)
    const reading = get(config.rule)
    assess(c, config, live.get(config.kind) ?? null, reading.sample, reading.due)
  }
}
export function checkFrame(c: Context, start: number, bins: Bucket[], signals: Record<string, number>) {
  check(
    start % interval === 0 && start + interval <= c.now,
    500,
    'window_open',
    'Only complete minutes can be evaluated.',
  )
  const rows = c.query(
    "SELECT * FROM objective_rules WHERE enabled=1 AND family<>'gauge' AND since<=?",
    start,
  )
  evaluate(c, rows, (rule) => ({ sample: windowReading(rule, start + interval, bins, signals) }))
}
function age(c: Context, since: number | null, limit: number) {
  const n = since === null ? 0 : Math.max(0, Math.floor((c.now - since) / interval))
  return {
    sample: { n, at: c.now, state: n >= limit ? 'breach' : 'clear' } as Reading,
    due: since === null || n >= limit ? null : since + limit * interval,
  }
}
export function checkGauges(c: Context, one?: Objective) {
  const rows = c.query(
    "SELECT * FROM objective_rules WHERE enabled=1 AND family='gauge'" + (one ? ' AND kind=?' : ''),
    ...(one ? [one] : []),
  )
  let budget: ReturnType<Context['budget']> | undefined
  evaluate(c, rows, ({ kind, limit }) => {
    const at = c.now
    if (kind === 'reviews')
      return age(c, c.must("SELECT min(updated) at FROM tasks WHERE state='review'").at, limit)
    if (kind === 'lag') {
      const start = c.must('SELECT min(start) at FROM metric_queue WHERE receipt IS NULL').at
      return age(c, start === null ? null : start + interval, limit)
    }
    if (kind === 'unknown') {
      const n = c.must("SELECT count(*) n FROM tool_calls WHERE state='unknown'").n
      return { sample: { at, n, state: n >= limit ? 'breach' : 'clear' } }
    }
    check(
      kind === 'tokens' || kind === 'cents',
      500,
      'unknown_gauge',
      'The requested gauge is unavailable.',
    )
    budget ??= c.budget()
    const total = kind === 'tokens' ? c.policy.dailyTokens : c.policy.dailyCents
    const n = budget.used[kind] + budget.reserved[kind]
    const state = !total ? 'unset' : n * 100 >= total * limit ? 'breach' : 'clear'
    return {
      sample: { at, n, total, state },
      due: state === 'breach' ? (Math.floor(at / 86400000) + 1) * 86400000 : null,
    }
  })
}
