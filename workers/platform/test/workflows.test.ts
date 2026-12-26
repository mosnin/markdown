import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agent, base, fixture } from './database'
import { Engine } from '../src/engine'
import { Problem, type Row } from '../src/model'
const error = (code: string) => (e: unknown) => e instanceof Problem && e.code === code
const root = {
  ref: 'check',
  title: 'Check {{run}} on {{date}}',
  brief: 'Use the recorded input',
  acceptance: 'Match exactly.',
  suite: 'quality',
  tokens: 1200,
  cents: 20,
  attempts: 2,
}
function setup() {
  const x = fixture(),
    { send, owner, project, reviewer } = x
  x.suite()
  const save = (definition: Row = {}, args: Row = {}) =>
    send(owner, 'workflow.save', {
      project,
      expected: 0,
      definition: {
        name: 'Checkout',
        limit: 3,
        steps: [root],
        trigger: { kind: 'manual' },
        ...definition,
      },
      ...args,
    })
  const activate = (d: Row) =>
    send(owner, 'workflow.state', { action: 'activate', id: d.id, expected: d.version, confirm: d.digest })
  const issue = (d: Row, n = 1, input = '') => ({
    id: d.id,
    revision: d.revision,
    occurrence: 'checkout_' + n,
    input,
  })
  const start = (d: Row, n = 1) => send(owner, 'workflow.start', issue(d, n))
  const read = (r: Row) => send(owner, 'workflow.run', { id: r.id })
  const flow = (d: Row) => send(owner, 'workflow', { id: d.id, full: true })
  const finish = (task: string) => {
    const w = x.leases(task)[0]!
    const result = x.submit(w)
    if (result.state === 'review')
      send(reviewer, 'work.review', {
        task,
        expected: result.version,
        run: result.run,
        reason: 'Reviewed every pin.',
        decision: 'accept',
      })
    return result.run
  }
  return { ...x, save, activate, issue, start, read, flow, finish }
}
test('revision pins, delegated starts, dependency order, per-run ceiling, occurrence identity and evidence', () => {
  const { owner, worker, send, save, activate, flow, read, finish, issue, db } = setup()
  const second = { ...root, ref: 'ship', requires: ['check'], brief: 'Review {{input}}', dueMinutes: 30 }
  const d = save({ trigger: { kind: 'manual', agents: true }, limit: 1, steps: [root, second] })
  assert.deepEqual(d.perRun, { tokens: 4800, cents: 80 })
  assert.throws(() => activate({ ...d, digest: '0'.repeat(64) }), error('workflow_changed'))
  assert.throws(
    () => send(worker, 'workflow.state', { action: 'activate', id: d.id, expected: 1, confirm: d.digest }),
    error('human_required'),
  )
  activate(d)
  const args = issue(d, 1, '{{run}} $& quantity')
  assert.throws(() => send(worker, 'workflow.start', args), error('workflow_forbidden'))
  send(owner, 'policy.save', { expected: 0, values: { allowPlanning: true } })
  const run = send(worker, 'workflow.start', args, 'composable-start')
  assert.deepEqual(run, send(worker, 'workflow.start', args, 'composable-start'))
  assert.equal(send(owner, 'workflow.start', args).id, run.id)
  assert.throws(
    () => send(worker, 'workflow.start', { ...args, input: 'Change' }),
    error('occurrence_reused'),
  )
  assert.equal(flow(d).state, 'exhausted')
  assert.throws(() => send(worker, 'workflow.start', issue(d, 2, 'Next')), error('workflow_inactive'))
  const steps = read(run).items
  assert.equal(steps.length, 2)
  assert.equal(steps[1].unmet, 1)
  assert.equal(steps[0].title, 'Check 1 on 2026-12-24')
  assert.equal(send(worker, 'task', { id: steps[1].id }).brief, 'Review {{run}} $& quantity')
  assert.equal(send(worker, 'task', { id: steps[1].id }).workflow.instance, run.id)
  const a = finish(run.first)
  assert.equal(read(run).accepted, 1)
  const b = finish(steps[1].id)
  const record = send(worker, 'run', { id: b })
  assert.equal(record.inputs.prerequisites[0].result, a)
  assert.equal(record.requirement.workflow.digest, d.digest)
  assert.equal(record.requirement.workflow.step, 'ship')
  assert.equal(read(run).state, 'complete')
  assert.equal(db.query("SELECT 1 FROM events WHERE kind='workflow.complete'").length, 1)
  assert.deepEqual(
    send(worker, 'workflows', { state: 'exhausted' }).items.map((x: Row) => x.id),
    [d.id],
  )
  assert.throws(() => send(agent('another', 'prj_hidden'), 'workflow', { id: d.id }), error('not_found'))
})
test('a late interval coalesces, respects overlap and the same clock cannot launch twice after restart', () => {
  const { db, owner, send, save, activate, read, engine, flow, finish, tick } = setup()
  const every = 5 * 60000,
    first = base + 60000
  const d = save({ trigger: { kind: 'interval', first, minutes: 5 }, limit: 2 })
  activate(d)
  assert.equal(engine.nextExpiry(), first)
  const at = first + 4 * every + 1
  const fresh = new Engine(db, owner.org)
  fresh.maintain(at)
  engine.maintain(at)
  let a = flow(d)
  assert.equal(a.skipped, 4)
  assert.equal(a.started, 1)
  assert.equal(a.items[0].nominal, first + 4 * every)
  assert.equal(a.due, first + 5 * every)
  fresh.maintain(first + 5 * every)
  a = flow(d)
  assert.equal(a.skipped, 5)
  assert.equal(a.reason, 'parallel_limit')
  tick(first + 5 * every - base)
  finish(read(a.items[0]).items[0].id)
  fresh.maintain(first + 6 * every)
  a = flow(d)
  assert.equal(a.items.length, 2)
  assert.equal(a.state, 'exhausted')
  assert.equal(a.due, null)
  assert.equal(read(a.items[0]).actor, 'system')
  assert.equal(read(a.items[0]).approver, owner.actor)
  assert.equal(send(owner, 'work').items.length, 2)
})
test('only a newly accepted passing result with matching output starts dependent work, with no recursion', () => {
  const {
    save,
    activate,
    flow,
    engine,
    read,
    task,
    finish,
    leases,
    submit,
    reviewer,
    send,
    owner,
    db,
    tick,
  } = setup()
  const d = save({
    trigger: { kind: 'accepted', suite: 'quality', match: { path: [], equals: 'verified' } },
  })
  const mismatch = save({
    trigger: { kind: 'accepted', suite: 'quality', match: { path: ['wrong'], equals: true } },
  })
  activate(d)
  activate(mismatch)
  const first = task({ suite: 'quality' })
  const result = submit(leases(first)[0]!)
  assert.equal(flow(d).waiting, 0)
  send(reviewer, 'work.review', {
    task: first,
    run: result.run,
    expected: result.version,
    decision: 'accept',
    reason: 'Reviewed.',
  })
  assert.equal(flow(d).waiting, 1)
  engine.maintain(base + 1000)
  const item = flow(d).items[0]
  assert.ok(item, JSON.stringify(flow(d)))
  assert.equal(flow(mismatch).skipped, 1)
  assert.equal(read(item).origin_task, first)
  const generated = read(item).items[0].id
  assert.equal(leases(generated).length, 0)
  tick(1000)
  assert.equal(send(owner, 'brief', { id: generated }).inputs.prerequisites[0].result, result.run)
  const extra = task({ suite: 'quality' })
  finish(extra)
  engine.maintain(base + 2000)
  assert.equal(flow(d).waiting, 1)
  assert.equal(flow(d).due, null)
  tick(1000)
  finish(generated)
  assert.ok(flow(d).due)
  engine.maintain(base + 3000)
  assert.equal(flow(d).items.length, 2)
  assert.equal(flow(d).waiting, 0)
  assert.equal(db.query('SELECT * FROM workflow_inbox').length, 0)
  send(owner, 'work.revise', {
    id: first,
    expected: send(owner, 'task', { id: first }).version,
    action: 'reopen',
    reason: 'Corrected input',
  })
  assert.equal(read(item).state, 'cancelled')
  assert.equal(read(item).accepted, 0)
  assert.equal(flow(d).running, 1)
})
test('input drift cancels every sibling, supersedes sessions and holds unattended starts without touching unrelated work', () => {
  const {
    save,
    activate,
    owner,
    send,
    project,
    task,
    db,
    engine,
    flow,
    read,
    leases,
    submit,
    finish,
    tick,
  } = setup()
  const note = send(owner, 'note.save', { expected: 0, project, title: 'Scope', body: 'Release one' })
  const other = task()
  const d = save({
    trigger: { kind: 'interval', minutes: 5, first: base + 100 },
    parallel: 2,
    steps: [
      { ...root, notes: [note.id] },
      { ...root, ref: 'other' },
      { ...root, ref: 'merge', requires: ['other', 'check'] },
    ],
  })
  activate(d)
  engine.maintain(base + 100)
  const issued = flow(d).items[0]
  const [a, b, z] = read(issued).items
  tick(100)
  finish(a.id)
  const w = leases(b.id)[0]
  const downstream = task({ requires: [b.id] })
  send(owner, 'note.save', { expected: 1, id: note.id, project, title: 'Scope', body: 'Release two' })
  assert.equal(read(issued).state, 'cancelled')
  assert.equal(flow(d).stale, true)
  const invalid = db.query("SELECT * FROM events WHERE kind='workflow.invalidated'")
  assert.equal(invalid.length, 1)
  assert.equal(invalid[0].ref, issued.id)
  assert.equal(JSON.parse(invalid[0].detail).tasks, 3)
  for (const t of [a, b, z]) assert.equal(send(owner, 'task', { id: t.id }).state, 'cancelled')
  assert.throws(() => submit(w), error('lease_lost'))
  assert.throws(
    () =>
      send(owner, 'work.revise', {
        id: a.id,
        action: 'reopen',
        expected: send(owner, 'task', { id: a.id }).version,
        reason: 'Changed',
      }),
    error('workflow_locked'),
  )
  assert.equal(send(owner, 'task', { id: other }).state, 'queued')
  assert.equal(send(owner, 'task', { id: downstream }).unmet, 1)
  engine.maintain(base + 310000)
  assert.equal(flow(d).state, 'paused')
  assert.equal(flow(d).reason, 'workflow_stale')
  assert.equal(db.query('SELECT 1 FROM workflow_runs').length, 1)
  assert.equal(db.query("SELECT 1 FROM sessions WHERE state='active'").length, 0)
})
test('pausing, revising, cancelling and archiving never replace queued material or prior versions', () => {
  const { save, activate, flow, owner, reviewer, start, send, read, leases, submit } = setup()
  const d = save()
  activate(d)
  const r = start(d)
  assert.throws(() => start(d, 2), error('workflow_busy'))
  const pause = send(owner, 'workflow.state', { id: d.id, expected: 2, action: 'pause' })
  const latest = save({ name: 'Next release' }, { id: d.id, expected: pause.version })
  activate(latest)
  assert.equal(read(r).name, 'Checkout')
  assert.equal(flow(latest).running, 1)
  const job = leases(r.first)[0]
  assert.throws(
    () => send(reviewer, 'workflow.cancel', { id: r.id, reason: 'Stop' }),
    error('owner_required'),
  )
  send(owner, 'workflow.cancel', { id: r.id, reason: 'Superseded.' })
  assert.throws(() => submit(job), error('lease_lost'))
  assert.equal(read(r).state, 'cancelled')
  const active = start(latest)
  assert.equal(read(active).revision, 2)
  assert.equal(send(owner, 'workflow', { id: d.id, revision: 1, full: true }).definition.name, 'Checkout')
  const f = flow(latest)
  send(owner, 'workflow.state', { id: d.id, expected: f.version, action: 'pause' })
  send(owner, 'workflow.state', { id: d.id, expected: f.version + 1, action: 'archive' })
  assert.equal(flow(latest).state, 'archived')
  assert.equal(read(active).state, 'running')
})
test('invalid template definitions and unattended failures leave other plans and ordinary work intact', () => {
  const { save, db, owner, send, engine, flow, activate } = setup()
  for (const [d, code] of [
    [{ steps: [{ ...root, requires: ['later'] }] }, 'unknown_prerequisite'],
    [{ steps: [root, root] }, 'ambiguous_reference'],
    [{ steps: [{ ...root, notes: ['note_missing'] }] }, 'unknown_input'],
    [{ steps: [{ ...root, suite: 'unpublished' }] }, 'unknown_standard'],
    [{ steps: [{ ...root, review: false }], trigger: { kind: 'manual', agents: true } }, 'review_required'],
    [{ steps: [{ ...root, acceptance: '{{input}}' }] }, 'invalid_template'],
    [{ limit: 1, parallel: 2 }, 'workflow_limit'],
  ] as const)
    assert.throws(() => save(d), error(code))
  assert.equal(db.query('SELECT * FROM workflows').length, 0)
  const a = save({ trigger: { kind: 'interval', first: base + 1000, minutes: 5 } })
  activate(a)
  send(owner, 'policy.save', { expected: 0, values: { pause: true } })
  engine.maintain(base + 1001)
  assert.equal(flow(a).state, 'paused')
  assert.equal(flow(a).reason, 'dispatch_paused')
  assert.equal(db.query('SELECT * FROM tasks').length, 0)
})
test('retrying a blocked workflow step preserves accepted branches and keeps the join usable', () => {
  const { save, activate, issue, owner, reviewer, finish, send, read, leases, submit, db } = setup()
  const d = save({
    steps: [root, { ...root, ref: 'audit' }, { ...root, ref: 'decision', requires: ['check', 'audit'] }],
  })
  activate(d)
  const run = send(reviewer, 'workflow.start', issue(d))
  const [a, b, z] = read(run).items
  const signed = finish(a.id)
  const miss = submit(leases(b.id)[0], 'wrong')
  assert.equal(miss.state, 'blocked')
  assert.equal(leases(z.id).length, 0)
  const retry = {
    id: b.id,
    action: 'reopen',
    expected: miss.version,
    reason: 'Independent operator cleared a bad import.',
  }
  assert.throws(() => send(reviewer, 'work.revise', retry), error('owner_required'))
  assert.equal(send(owner, 'work.revise', retry).affected, 0)
  const live = read(run)
  assert.equal(live.state, 'running')
  assert.equal(live.accepted, 1)
  assert.equal(live.items[0].result, signed)
  assert.equal(live.items[1].state, 'queued')
  assert.equal(live.items[2].unmet, 1)
  finish(b.id)
  finish(z.id)
  assert.equal(read(run).state, 'complete')
  assert.equal(db.query("SELECT * FROM events WHERE kind='workflow.complete'").length, 1)
  assert.equal(db.query("SELECT * FROM events WHERE kind='workflow.invalidated'").length, 0)
})
test('conditional starts require the evaluated common output and reject ambiguous prerequisite pins', () => {
  const { save, activate, flow, engine, task, leases, worker, reviewer, send } = setup()
  assert.throws(
    () => save({ steps: [root, { ...root, ref: 'join', requires: ['check', 'check'] }] }),
    error('duplicate_input'),
  )
  const d = save({
    trigger: { kind: 'accepted', suite: 'quality', match: { path: [], equals: 'unchecked' } },
  })
  activate(d)
  const id = task({ suite: 'quality' })
  const w = leases(id)[0]
  const r = send(worker, 'work.step', {
    task: id,
    session: w.session,
    action: 'submit',
    progress: 'Named case',
    artifact: { output: 'unchecked', outputs: { ok: 'verified' } },
  })
  send(reviewer, 'work.review', {
    task: id,
    expected: r.version,
    run: r.run,
    reason: 'Checked the named case.',
    decision: 'accept',
  })
  engine.maintain(base + 100)
  const f = flow(d)
  assert.equal(f.started, 0)
  assert.equal(f.waiting, 0)
  assert.equal(f.skipped, 1)
})
