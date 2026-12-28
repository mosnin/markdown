import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, agent, base } from './database'
import { Problem, type Row } from '../src/model'
import { checkSchedule } from '../shared/calendar'
import { Engine } from '../src/engine'

const error = (code: string) => (e: unknown) => e instanceof Problem && e.code === code
const step = {
  title: 'Check issue',
  acceptance: 'Record the verified count',
  reproduce: true,
  review: true,
  tokens: 150,
  cents: 7,
  attempts: 2,
}
const scenario = { withinMinutes: 15, workers: 2, witnesses: 2, reviewers: 2 }
function sample(
  steps: Row[] = [
    { ...step, ref: 'a' },
    { ...step, ref: 'b' },
  ],
  policy: Row = {},
  trigger: Row = { kind: 'manual', agents: true },
) {
  const f = fixture(),
    { send, owner, project } = f
  send(owner, 'policy.save', { expected: 0, values: { allowPlanning: true, ...policy } })
  const saved = send(owner, 'workflow.save', {
    project,
    expected: 0,
    definition: { name: 'Inspect this batch', limit: 3, parallel: 2, steps, trigger },
  })
  const { id, revision } = saved
  const query = (changes: Row = {}, actor = f.worker, detail = true) =>
    send(actor, 'workflow.capacity', { id, revision, scenario: { ...scenario, ...changes }, detail })
  const activate = () =>
    send(owner, 'workflow.state', {
      id,
      expected: saved.version,
      confirm: saved.digest,
      action: 'activate',
    })
  const issue = (report: Row, occurrence = 'capacity_01') => ({
    id,
    revision,
    occurrence,
    capacity: { at: report.at, stamp: report.stamp, scenario: report.detail.scenario },
  })
  return { ...f, id, revision, activate, issue, query }
}
test('two independent reproductions can finish in time and still miss review', () => {
  const { db, query, activate } = sample()
  const draft = query()
  assert.equal(draft.status, 'fits')
  assert.deepEqual(draft.holds, ['workflow_inactive'])
  assert.equal(draft.stamp, null)
  activate()
  const position = db.query('SELECT max(seq) n FROM events')
  const late = query({ reviewers: 1 })
  assert.equal(late.status, 'impossible')
  assert.equal(late.finish, 21)
  assert.equal(late.lowerBound, 21)
  assert.equal(late.pool, 'reviewers')
  assert.deepEqual(late.detail.conflict, {
    kind: 'pool',
    pool: 3,
    from: 9,
    until: 15,
    demand: 12,
    available: 6,
  })
  assert.equal(late.stamp, null)
  const r = query(),
    d = r.detail
  assert.deepEqual([r.status, r.finish, r.holds], ['fits', 15, []])
  assert.match(r.stamp, /^[a-f0-9]{64}$/)
  assert.deepEqual(r.first, { tokens: 600, cents: 28, calculations: 0, readers: 0 })
  assert.equal(r.attempts.tokens, 1200)
  assert.deepEqual(checkSchedule(d.model, d.example.starts), d.example.timing)
  assert.equal(checkSchedule(d.model, [0, 6, 9, 0, 6, 8]), null)
  assert.deepEqual(db.query('SELECT max(seq) n FROM events'), position)
  assert.equal(db.query('SELECT * FROM workflow_runs').length, 0)
  assert.equal(query({}, undefined, false).detail, undefined)
  assert.equal(query({ reviewers: 0 }).finish, null)
})
test('checked manual starts compare the plan atomically, reload history, and replay across expiry', () => {
  const { worker, reviewer, send, project, id, revision, db, activate, query, issue, tick } = sample()
  activate()
  const good = query(),
    a = issue(good)
  const altered = { ...a, capacity: { ...a.capacity, scenario: { ...scenario, reviewers: 3 } } }
  assert.throws(() => send(worker, 'workflow.start', altered), error('capacity_changed'))
  assert.equal(db.query('SELECT * FROM tasks').length, 0)
  const r = send(worker, 'workflow.start', a)
  assert.equal(r.capacity, good.stamp)
  assert.throws(() => send(worker, 'workflow.start', issue(good, 'capacity_02')), error('capacity_changed'))
  assert.throws(
    () => send(reviewer, 'workflow.start', { id, revision, occurrence: a.occurrence }),
    error('occurrence_reused'),
  )
  assert.throws(() => send(reviewer, 'workflow.start', altered), error('occurrence_reused'))
  const stale = issue(query(), 'capacity_03')
  tick(300000)
  assert.throws(() => send(worker, 'workflow.start', stale), error('capacity_changed'))
  assert.equal(send(reviewer, 'workflow.start', a).id, r.id)
  assert.equal(send(worker, 'workflow.run', { id: r.id }).capacity, good.stamp)
  const record = new Engine(db, worker.org).execute(
    agent('inspect', project),
    { op: 'workflow.capacity', input: { run: r.id, detail: true } },
    base + 400000,
  ).data
  assert.equal(record.historical, true)
  assert.deepEqual(record.detail, good.detail)
  assert.equal(record.stamp, r.capacity)
  assert.equal(db.query('SELECT * FROM workflow_capacity').length, 1)
  assert.throws(
    () => send(agent('other', 'prj_other'), 'workflow.capacity', { run: r.id }),
    error('not_found'),
  )
  assert.throws(() => query({}, agent('other', 'prj_other')), error('not_found'))
  const old = send(reviewer, 'workflow.start', { id, revision, occurrence: 'unchanged_start' })
  assert.throws(() => send(reviewer, 'workflow.capacity', { run: old.id }), error('capacity_missing'))
  assert.throws(
    () => send(worker, 'workflow.start', { ...a, occurrence: 'unchanged_start' }),
    error('occurrence_reused'),
  )
})
test('specialists share one pool, target locks end with work, shifts and due dates are hard', () => {
  const { query } = sample([
    { ...step, ref: 'a', skill: 'copy' },
    { ...step, ref: 'b', skill: 'design' },
  ])
  const profile = { specialists: [{ name: 'studio', skills: ['copy', 'design'], workers: 1 }] }
  assert.equal(query(profile).pool, 'studio')
  assert.equal(query({ ...profile, slotsPerWorker: 2 }).status, 'fits')
  assert.equal(
    query({ shifts: [{ pool: 'reviewers', start: 10, end: 11, available: 1 }] }).pool,
    'reviewers',
  )
  assert.equal(query({ steps: [{ ref: 'a', ready: 1 }] }).status, 'impossible')
  const team = sample([
    { ...step, ref: 'a', resources: ['ledger'] },
    { ...step, ref: 'b', resources: ['ledger'] },
  ])
  assert.equal(team.query().pool, 'target:ledger')
  assert.equal(team.query({ withinMinutes: 21 }).finish, 21)
  const chain = sample([
    { ...step, ref: 'x' },
    { ...step, ref: 'y', requires: ['x'], dueMinutes: 29 },
  ])
  const no = chain.query({ withinMinutes: 900 })
  assert.equal(no.status, 'impossible')
  assert.equal(no.finish, 30)
  assert.equal(no.step, 'y')
  assert.equal(chain.query({ withinMinutes: 900, steps: [{ ref: 'x', reviewMinutes: 5 }] }).status, 'fits')
})
test('invalid calendars cannot silently invent extra people or reduce policy checks', () => {
  const { query } = sample()
  for (const bad of [
    { slotsPerWorker: 5 },
    { steps: [{ ref: 'extra' }] },
    { steps: [{ ref: 'a' }, { ref: 'a' }] },
    { specialists: [{ name: 'studio', skills: ['copy'], workers: 2 }] },
    { shifts: [{ pool: 'workers', start: 0, end: 3, available: 3 }] },
    {
      shifts: [
        { pool: 'reviewers', start: 1, end: 4, available: 0 },
        { pool: 'reviewers', start: 2, end: 5, available: 0 },
      ],
    },
    { shifts: [{ pool: 'wrong', start: 0, end: 1, available: 0 }] },
  ])
    assert.throws(() => query(bad), error('invalid_capacity'))
  for (const bad of [
    { workers: -1 },
    { withinMinutes: 1.5 },
    { reviewers: '2' },
    { humanReview: false },
    { shifts: Array(49).fill({ pool: 'a', start: 0, end: 1, available: 0 }) },
  ])
    assert.throws(() => query(bad), error('invalid_input'))
})
test('live resource, budget and session limits are rechecked without revealing other workspace counts', () => {
  const { query, owner, worker, task, leases, issue, activate, send, db } = sample(
    [{ ...step, ref: 'a', resources: ['ledger'] }],
    { dailyCents: 30, dailyTokens: 601, maxActive: 1, maxPerActor: 1 },
  )
  activate()
  const report = query()
  assert.deepEqual(report.holds, [])
  const a = issue(report)
  const other = task({ resources: ['ledger'], cents: 3, tokens: 2 })
  assert.equal(leases(other).length, 1)
  const waiting = query()
  assert.deepEqual(waiting.holds, ['token_budget', 'spend_budget', 'sessions_busy', 'target_busy'])
  assert.equal(waiting.stamp, null)
  assert.equal(waiting.budget, undefined)
  assert.equal(JSON.stringify(waiting).includes(other), false)
  assert.throws(() => send(worker, 'workflow.start', a), error('capacity_changed'))
  assert.equal(db.query('SELECT * FROM workflow_runs').length, 0)
  send(owner, 'policy.save', { expected: 1, values: { pause: true, allowPlanning: false } })
  const now = query()
  assert.ok(now.holds.includes('dispatch_paused'))
  assert.ok(now.holds.includes('workflow_forbidden'))
})
test('a manual check cannot promote a timer or substitute for project authority', () => {
  const timer = sample(undefined, {}, { kind: 'interval', minutes: 15 })
  timer.activate()
  assert.deepEqual(timer.query().holds, ['automatic_trigger'])
  const manual = sample(undefined, {}, { kind: 'manual' })
  manual.activate()
  assert.deepEqual(manual.query().holds, ['workflow_forbidden'])
  const member = manual.query({}, manual.owner)
  assert.ok(member.stamp)
  assert.throws(
    () => manual.send(manual.worker, 'workflow.start', manual.issue(member)),
    error('workflow_forbidden'),
  )
})
