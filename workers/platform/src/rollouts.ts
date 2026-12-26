// Project rollout decisions reuse the native assurance state machine. A
// decision is an internal record. No transition performs an external release.
import { z } from 'zod'
import {
  advance,
  blocked,
  type Check,
  type Lifecycle,
  type Transition,
} from '../../../src/lib/assurance/lifecycle'
import {
  Problem,
  canonical,
  check,
  digest,
  id,
  json,
  newId,
  pageSize,
  parse,
  title,
  version,
  type Row,
} from './model'
import type { Context } from './context'
import { signal, observedInput } from './observations'

const line = z.string().trim().min(1).max(500)
const count = z.number().int().nonnegative().max(1_000_000_000)
const build = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._~-]{0,127}$/)
const opened = z.strictObject({
  task: id,
  run: id,
  expected: version,
  build,
  title,
  steps: z.array(line).min(1).max(20),
  done: line,
  budgetCents: count,
  maxErrorBps: count.max(10000),
  maxLatencyMs: count.positive(),
  maxExposureBps: count.min(1).max(1000),
  minSamples: count.positive(),
  freshnessSeconds: count.min(30).max(86400),
  watch: z.array(observedInput).max(12).default([]),
  observer: z
    .string()
    .regex(/^agent:pga_[0-9a-f]{32}$/)
    .optional(),
})
const input = { id, expected: version, evidence: line }
const actionSchema = z.strictObject({
  ...input,
  action: z.enum(['step', 'submit', 'approve', 'reject', 'canary', 'complete', 'stop', 'resume']),
})
const measured = z.strictObject({
  ...input,
  build,
  at: z.iso.datetime({ offset: true }),
  samples: count.positive(),
  errors: count,
  latencyMs: count,
  spentCents: count,
  exposureBps: count.max(10000),
})
type Criteria = Omit<z.infer<typeof opened>, 'expected'> & {
  taskId: string
  project: string
  outputDigest: string
  revision: string
  suiteDigest: string
}
type Snapshot = Lifecycle<Criteria> & { observerEpoch?: number; observerUntil?: number }
type Event = Transition<Criteria>
function manager(c: Context, p: Row) {
  return c.human && (c.manager || p.author === c.actor.actor)
}
function anchor(c: Context, task: string, run: string) {
  const t = c.task(task)
  const record = c.must('SELECT * FROM runs WHERE id=? AND task=? AND project=?', run, t.id, t.project)
  const proof = JSON.parse(record.body)
  const current =
    t.result === run &&
    t.state === 'accepted' &&
    record.verdict === 'pass' &&
    !!record.suite &&
    !!proof.output_digest &&
    !!proof.suite_digest
  return { t, record, proof, current }
}
function entry(row: Row, contractDigest: string) {
  const { digest: hash, ...record } = row
  if (record.measurement) record.measurement = JSON.parse(record.measurement)
  check(
    hash === digest(canonical({ ...record, contractDigest })),
    409,
    'log_changed',
    'A rollout record no longer matches its digest.',
  )
  return { ...record, digest: hash } as Row
}

function load(c: Context, key: string) {
  const r = c.must('SELECT * FROM rollouts WHERE id=?', key)
  const p = c.project(r.project)
  const s: Snapshot = JSON.parse(r.snapshot)
  check(
    r.contract_digest === digest(canonical(s.contract)) &&
      r.project === s.contract.project &&
      r.task === s.contract.taskId &&
      r.run === s.contract.run &&
      r.build === s.contract.build &&
      r.title === s.contract.title,
    409,
    'invalid_anchor',
    'The procedure does not match its original digest.',
  )
  const latest = entry(
    c.must('SELECT * FROM rollout_log WHERE rollout=? ORDER BY version DESC LIMIT 1', r.id),
    r.contract_digest,
  )
  check(
    latest.digest === r.head &&
      latest.version === r.version &&
      latest.stage === r.stage &&
      r.stage === s.stage &&
      latest.snapshotDigest === digest(canonical(s)),
    409,
    'log_changed',
    'The current state does not match its decision record.',
  )
  return { r, p, s, snapshotDigest: latest.snapshotDigest }
}

function eligibility(c: Context, r: Row, s: Snapshot, p: Row) {
  const bound = anchor(c, r.task, r.run)
  const observations = s.contract.watch.map((item) => signal(c, r.project, item))
  const active = !['complete', 'halted'].includes(s.stage)
  const observerHold =
    s.contract.observer && s.stage !== 'complete'
      ? !c.policy.allowAgents
        ? 'Agent access is paused.'
        : c.setting('revoked:' + s.contract.observer).version
          ? 'The designated observer was revoked.'
          : active && s.observerEpoch !== c.setting('observerEpoch').version
            ? 'Agent access was interrupted. Repeat the procedure.'
            : active && s.observerUntil !== undefined && c.now >= s.observerUntil
              ? 'The observation credential expired. Repeat the procedure.'
              : undefined
      : undefined
  const current = !!(
    !observerHold &&
    bound.current &&
    p.status === 'active' &&
    bound.proof.output_digest === s.contract.outputDigest &&
    bound.proof.suite_digest === s.contract.suiteDigest &&
    bound.record.revision === s.contract.revision &&
    observations.every((item) => item.result === 'consistent')
  )
  const check: Check = {
    id: r.run,
    subject: s.contract.task,
    effect: 'record_exists',
    result: current ? 'verified' : 'unknown',
    created_at: new Date(c.now).toISOString(),
  }
  const reason = observerHold ?? blocked(s, c.now, check, !current)
  return { current, observations, check, reason }
}

function available(c: Context, p: Row, r: Row, s: Snapshot, current: boolean, reason?: string) {
  const lead = manager(c, p),
    stage = s.stage
  const contributor = c.one(
    'SELECT 1 FROM sessions WHERE task=? AND (actor=? OR contributor=?) LIMIT 1',
    r.task,
    c.actor.actor,
    c.actor.actor,
  )
  const independent = c.human && !contributor && !s.contributors.includes(c.actor.actor)
  const valid = current && !reason
  const agent =
    c.actor.kind === 'agent' &&
    c.actor.permissions.includes('observe') &&
    c.actor.actor === s.contract.observer
  const sample = s.sample
  return {
    step: lead && valid && stage === 'running' && s.step < s.contract.steps.length,
    submit: lead && valid && stage === 'running' && s.step === s.contract.steps.length,
    approve: independent && valid && stage === 'review',
    reject: independent && valid && stage === 'review',
    stop: lead && !['halted', 'complete'].includes(stage),
    resume:
      lead &&
      current &&
      stage === 'halted' &&
      s.spent <= s.contract.budgetCents &&
      !c.one(
        "SELECT 1 FROM rollouts WHERE project=? AND build=? AND id<>? AND stage NOT IN ('halted','complete')",
        r.project,
        r.build,
        r.id,
      ),
    canary: lead && valid && stage === 'approved',
    sample: (s.contract.observer ? agent : lead) && valid && stage === 'canary',
    complete:
      lead &&
      valid &&
      stage === 'canary' &&
      !!sample &&
      sample.exposureBps > 0 &&
      sample.samples >= s.contract.minSamples,
  }
}
function deadline(s: Snapshot) {
  if (s.stage !== 'canary') return null
  const freshUntil =
    (s.sample ? Date.parse(s.sample.at) : s.canaryAt!) + s.contract.freshnessSeconds * 1000 + 1
  return Math.min(freshUntil, s.observerUntil ?? freshUntil)
}
function save(c: Context, r: Row, s: Snapshot, action: string, evidence: string, measure?: Row) {
  const version = r.version + 1,
    contractDigest = digest(canonical(s.contract))
  if (s.contract.observer) {
    if (action === 'open' || action === 'resume') s.observerEpoch = c.setting('observerEpoch').version
    if (action === 'sample') s.observerUntil = c.actor.expires
  }
  const due = deadline(s)
  const serialized = json(s)
  const snapshotDigest = digest(canonical(JSON.parse(serialized)))
  const entry = {
    snapshotDigest,
    rollout: r.id,
    version,
    action,
    actor: c.actor.actor,
    name: c.actor.name,
    stage: s.stage,
    evidence,
    measurement: measure ?? null,
    previous: r.head ?? null,
    created: c.now,
  }
  const head = digest(canonical({ ...entry, contractDigest }))
  if (r.version === 0) {
    c.query(
      'INSERT INTO rollouts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      r.id,
      r.project,
      r.task,
      r.run,
      r.build,
      r.title,
      s.stage,
      version,
      serialized,
      contractDigest,
      head,
      due,
      c.now,
      c.now,
    )
  } else {
    c.query(
      'UPDATE rollouts SET version=?,snapshot=?,stage=?,head=?,due=?,updated=? WHERE id=?',
      version,
      serialized,
      s.stage,
      head,
      due,
      c.now,
      r.id,
    )
  }
  if (s.stage === 'complete' || s.stage === 'halted')
    c.query('DELETE FROM rollout_watch WHERE rollout=?', r.id)
  else if (action === 'open' || action === 'resume') {
    const watch = new Set([r.project, r.task, ...s.contract.watch.map((pin) => pin.urn.split(':')[4]!)])
    if (s.contract.observer) {
      watch.add('agents')
      watch.add(s.contract.observer)
    }
    for (const key of watch) c.query('INSERT OR IGNORE INTO rollout_watch VALUES(?,?)', key, r.id)
  }
  c.query(
    'INSERT INTO rollout_log VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    r.id,
    version,
    action,
    entry.actor,
    entry.name,
    s.stage,
    evidence,
    measure ? json(measure) : null,
    entry.previous,
    head,
    c.now,
    snapshotDigest,
  )
  const result = {
    id: r.id,
    project: r.project,
    task: r.task,
    run: r.run,
    stage: s.stage,
    version,
    step: s.step,
    due,
    head,
    snapshotDigest,
    contractDigest,
    ...(s.reason ? { reason: s.reason } : {}),
  }
  c.event('rollout.' + (s.stage === 'halted' ? 'halted' : action), r.id, r.project, {
    task: r.task,
    version,
    stage: s.stage,
    step: s.step,
    ...(s.reason ? { reason: s.reason } : {}),
  })
  return result
}
export function openRollout(c: Context, body: unknown) {
  c.requireHuman()
  const a = parse(opened, body)
  const { t, record, proof, current } = anchor(c, a.task, a.run)
  const p = c.project(t.project, true)
  check(manager(c, p), 403, 'forbidden', 'A project owner or administrator must open a rollout.')
  c.expected(t.version, a.expected)
  check(
    current,
    409,
    'proof_required',
    'Choose the current accepted result of a published, passing standard.',
  )
  check(
    !c.one(
      "SELECT 1 FROM rollouts WHERE project=? AND build=? AND stage NOT IN ('complete','halted')",
      p.id,
      a.build,
    ),
    409,
    'build_in_use',
    'This project is already watching that build.',
  )
  check(
    new Set(a.watch.map((x) => x.urn)).size === a.watch.length,
    400,
    'duplicate_watch',
    'Each monitored record must be distinct.',
  )
  if (a.observer)
    check(
      c.policy.allowAgents && !c.setting('revoked:' + a.observer).version,
      409,
      'observer_inactive',
      'Choose an active observer.',
    )
  for (const item of a.watch) {
    check(
      signal(c, p.id, item).result === 'consistent',
      409,
      'unconfirmed',
      'A monitored record is not current or available. Refresh its revision.',
    )
  }
  const { expected, ...inputs } = a
  const contract: Criteria = {
    ...inputs,
    taskId: t.id,
    task: 'urn:admetos:poggle:task:' + t.id,
    project: p.id,
    outputDigest: proof.output_digest,
    revision: record.revision,
    suiteDigest: proof.suite_digest,
  }
  contract.watch.unshift({
    urn: contract.task,
    revision: String(expected),
    status: 'accepted',
    observedAt: c.now,
  })
  check(
    new Set(contract.watch.map((n) => n.urn)).size === contract.watch.length,
    400,
    'duplicate_watch',
    'The accepted task is already monitored.',
  )
  const r = {
    id: newId('rol'),
    version: 0,
    project: p.id,
    task: t.id,
    run: a.run,
    build: a.build,
    title: a.title,
  }
  const s = advance<Criteria>(
    null,
    { run: r.id, action: 'open', contract, expected: 0, request: c.request },
    c.actor.actor,
    c.now,
    null,
  )
  return save(c, r, s, 'open', a.done)
}

function update(c: Context, body: unknown, measurement: boolean) {
  const a = measurement
    ? { ...parse(measured, body), action: 'sample' as const }
    : parse(actionSchema, body)
  const { r, p, s } = load(c, a.id)
  c.expected(r.version, a.expected)
  const { current, reason, check: proof } = eligibility(c, r, s, p)
  const can = available(c, p, r, s, current, reason)
  if (reason && s.stage !== 'halted' && a.action !== 'stop') throw new Problem(409, 'rollout_held', reason)
  check(
    can[a.action],
    403,
    'transition_denied',
    'Check the current stage, independent reviewer, observer and sample requirements.',
  )
  const { id: run, ...details } = a
  const event: Event = { ...details, run, request: c.request }
  let next: Snapshot
  try {
    next = advance(s, event, c.actor.actor, c.now, proof, !current)
  } catch {
    throw new Problem(
      409,
      'invalid_measurement',
      'Check build, increasing time, freshness, total spend and error count.',
    )
  }
  return save(
    c,
    r,
    next,
    a.action,
    a.evidence,
    a.action === 'sample'
      ? {
          build: a.build,
          at: a.at,
          samples: a.samples,
          errors: a.errors,
          latencyMs: a.latencyMs,
          spentCents: a.spentCents,
          exposureBps: a.exposureBps,
        }
      : undefined,
  )
}
export function updateRollout(c: Context, body: unknown) {
  c.requireHuman()
  return update(c, body, false)
}
export function sampleRollout(c: Context, body: unknown) {
  if (!c.human) c.permit('observe')
  return update(c, body, true)
}
export function readRollout(c: Context, body: unknown) {
  const a = parse(z.strictObject({ id, limit: pageSize, before: version.optional() }), body)
  const { r, p, s, snapshotDigest } = load(c, a.id)
  const eligibilityNow = eligibility(c, r, s, p)
  const { current, reason, observations } = eligibilityNow
  const can = available(c, p, r, s, current, reason)
  const events = c.query(
    'SELECT * FROM rollout_log WHERE rollout=? AND version<? ORDER BY version DESC LIMIT ?',
    a.id,
    a.before ?? 2147483647,
    a.limit + 1,
  )
  const history: Row[] = events.slice(0, a.limit).map((row) => entry(row, r.contract_digest))
  for (let i = 1; i < history.length; i++)
    check(
      history[i]!.digest === history[i - 1]!.previous,
      409,
      'log_changed',
      'The rollout history is incomplete.',
    )
  if (!a.before)
    check(
      history[0]?.digest === r.head,
      409,
      'log_changed',
      'The latest entry no longer matches the rollout.',
    )
  return {
    id: r.id,
    project: r.project,
    task: r.task,
    run: r.run,
    version: r.version,
    due: r.due,
    updated: r.updated,
    head: r.head,
    snapshotDigest,
    contractDigest: r.contract_digest,
    ...s,
    current,
    observations,
    hold: reason ?? null,
    can,
    history,
    next: events.length > a.limit ? history.at(-1)?.version : null,
  }
}
export function listRollouts(c: Context, body: unknown) {
  const a = parse(
    z.strictObject({
      project: id.optional(),
      task: id.optional(),
      limit: pageSize,
      offset: count.default(0),
      state: z.enum(['running', 'review', 'approved', 'canary', 'complete', 'halted']).optional(),
    }),
    body,
  )
  const project = c.projectFilter(a.project)
  if (project) c.project(project)
  const filters = [
    ...(project ? ['project=?'] : []),
    ...(a.task ? ['task=?'] : []),
    ...(a.state ? ['stage=?'] : []),
  ]
  const args = [...(project ? [project] : []), ...(a.task ? [a.task] : []), ...(a.state ? [a.state] : [])]
  const rows = c.query(
    `SELECT id,task,project,run,title,build,stage,version,updated,due FROM rollouts
 ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''} ORDER BY updated DESC,id LIMIT ? OFFSET ?`,
    ...args,
    a.limit + 1,
    a.offset,
  )
  return {
    items: rows.slice(0, a.limit).map((r) => ({ ...r, pendingCheck: r.due !== null && r.due <= c.now })),
    next: rows.length > a.limit ? a.offset + a.limit : null,
  }
}
// Re-evaluate stale inputs and deadlines even with all clients offline.
// A completed rollout remains a historical record. A reader still checks current.
export function sweepRollouts(c: Context) {
  for (const { id } of c.query('SELECT id FROM rollouts WHERE due<=? ORDER BY due LIMIT 20', c.now)) {
    const { r, p, s } = load(c, id)
    const { reason } = eligibility(c, r, s, p)
    if (reason) {
      const next = advance(
        s,
        { run: id, request: c.request, expected: r.version, action: 'stop', evidence: reason },
        c.actor.actor,
        c.now,
        null,
      )
      save(c, r, next, 'hold', reason)
    } else {
      const due = deadline(s)
      c.query('UPDATE rollouts SET due=? WHERE id=?', due, id)
    }
  }
}
