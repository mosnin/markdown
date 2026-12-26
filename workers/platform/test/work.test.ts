import test from 'node:test'
import assert from 'node:assert/strict'
import { agent, fixture, person, base } from './database'
import { Problem, type Row } from '../src/model'
import { match } from '../src/work'
import { Engine } from '../src/engine'
const error = (code: string) => (v: unknown) => v instanceof Problem && v.code === code

test('a second reviewer can decide only the exact submission. Identical retry reads the same receipt', () => {
  const { suite, task, project, worker, owner, reviewer, send, op, engine, db } = fixture()
  suite()
  const id = task({ suite: 'quality' })
  const request = { project, task: id }
  const first = op(worker, 'work.claim', request, 'request.claim')
  const lease = first.data.leases[0]
  const restarted = new Engine(db, owner.org)
  const again = restarted.execute(
    worker,
    { op: 'work.claim', input: request, key: 'request.claim' },
    base + 100,
  )
  assert.equal(again.replayed, true)
  assert.deepEqual(again.data, first.data)
  assert.equal(send(agent('other', project), 'work.claim', request).leases.length, 0)
  assert.throws(() => send(worker, 'work.claim', { project }, 'request.claim'), error('key_reused'))
  const input = {
    task: id,
    session: lease.session,
    progress: 'Checked the release',
    action: 'submit',
    artifact: { output: 'verified' },
    usage: { tokens: 100, cents: 5 },
  }
  const r = send(worker, 'work.step', input, 'request.submit')
  assert.equal(r.state, 'review')
  assert.deepEqual(send(worker, 'work.step', input, 'request.submit'), r)
  assert.equal(send(owner, 'workspace').budget.used.cents, 5)
  const review = {
    task: id,
    expected: r.version,
    run: r.run,
    decision: 'accept',
    reason: 'Read the submitted bytes and case result.',
  }
  assert.throws(() => send(owner, 'work.review', review), error('independent_required'))
  assert.throws(() => send(worker, 'work.review', review), error('human_required'))
  assert.equal(send(reviewer, 'work.review', review).state, 'accepted')
  assert.throws(() => send(reviewer, 'work.review', review), error('conflict'))
  assert.equal(send(owner, 'run', { id: r.run }).current, true)
  assert.equal(send(worker, 'receipt', { key: 'request.submit' }).result.run, r.run)
  assert.throws(() => send(owner, 'receipt', { key: 'request.submit' }), error('not_found'))
  assert.throws(() => engine.execute(person('owner', 'elsewhere'), { op: 'work' }), error('reauthorize'))
})
test('changing one note reopens its descendants and fences the old executor, preserving sibling receipts', () => {
  const x = fixture(),
    { send, project, owner, worker, reviewer, submit, leases, task } = x
  const note = send(owner, 'note.save', { project, expected: 0, title: 'Input', body: 'First' })
  x.suite()
  const a = task({ suite: 'quality', notes: [note.id] }),
    child = task({ requires: [a] }),
    sibling = task({ suite: 'quality' })
  assert.equal(leases(child).length, 0)
  for (const id of [a, sibling]) {
    const r = submit(leases(id)[0])
    send(reviewer, 'work.review', {
      task: id,
      expected: r.version,
      run: r.run,
      decision: 'accept',
      reason: 'Seen',
    })
  }
  const old = leases(child)[0]
  const first = send(worker, 'task', { id: a })
  assert.equal(first.state, 'accepted')
  const m = send(owner, 'note.save', { project, id: note.id, expected: 1, title: 'Input', body: 'Second' })
  assert.equal(m.affected, 2)
  assert.equal(send(worker, 'run', { id: first.result }).current, false)
  assert.equal(send(worker, 'task', { id: sibling }).state, 'accepted')
  assert.throws(() => submit(old), error('lease_lost'))
  assert.equal(leases(child).length, 0)
  const graph = send(worker, 'graph', { project, root: a })
  assert.deepEqual(
    graph.items.map((i: Row) => i.id),
    [a, child],
  )
  assert.equal(send(worker, 'work', { project, state: 'ready' }).items.length, 1)
  assert.equal(send(worker, 'note', { id: note.id, version: 1 }).body, 'First')
  assert.equal(send(worker, 'brief', { id: a }).inputs.notes[0].version, 2)
})
test('a changed standard invalidates only dependent work. Held and failed cases cannot be manually promoted', () => {
  const x = fixture(),
    { send, owner, project, task, submit, leases, reviewer } = x
  x.suite()
  const id = task({ suite: 'quality' }),
    other = task()
  const r = submit(leases(id)[0], 'wrong')
  assert.equal(r.verdict, 'fail')
  assert.equal(r.state, 'blocked')
  assert.throws(
    () =>
      send(reviewer, 'work.review', {
        task: id,
        expected: r.version,
        run: r.run,
        decision: 'accept',
        reason: 'Override',
      }),
    error('review_changed'),
  )
  const current = send(owner, 'suite.publish', {
    project,
    slug: 'quality',
    name: 'Changed',
    expected: 1,
    cases: [{ key: 'style', grader: { kind: 'model', rubric: 'Review style' } }],
  })
  assert.equal(current.reopened, 1)
  const held = submit(leases(id)[0])
  assert.equal(held.verdict, 'hold')
  assert.equal(held.state, 'blocked')
  assert.equal(send(owner, 'task', { id: other }).version, 1)
  assert.equal(send(owner, 'run', { id: r.run }).latest_suite_revision, 2)
  assert.equal(send(owner, 'runs', { project }).items.length, 2)
})
test('expired assignments resume from a checkpoint, bounded retries block, a late completion cannot replace a new one', () => {
  const { task, send, leases, submit, tick, project, worker, owner } = fixture()
  const id = task({ attempts: 2 }),
    lease = leases()[0]
  send(worker, 'work.step', {
    session: lease.session,
    task: id,
    action: 'checkpoint',
    progress: 'Prepared',
    next: 'Review',
  })
  tick(400000)
  const next = leases()[0]
  assert.equal(next.handoff.next_step, 'Review')
  assert.throws(() => submit(lease), error('lease_lost'))
  assert.equal(
    send(worker, 'work.step', {
      session: next.session,
      task: id,
      action: 'handoff',
      progress: 'Need source',
      next: 'Inspect source',
    }).state,
    'blocked',
  )
  assert.equal(leases().length, 0)
  assert.equal(send(owner, 'handoffs', { project }).items[0].next_step, 'Inspect source')
  const t = send(owner, 'task', { id })
  send(owner, 'work.revise', { id, action: 'reopen', expected: t.version, reason: 'Source restored' })
  assert.equal(leases().length, 1)
})
test('private notes, other projects, settings and visibility checks stay scoped', () => {
  const { task, send, owner, worker, reviewer, project } = fixture()
  const n = send(owner, 'note.save', { expected: 0, title: 'Private', body: 'Do not share' })
  const other = send(owner, 'project.create', { name: 'Private team', goal: 'Second' }).id
  const second = agent('build2', other)
  const id = task()
  for (const actor of [worker, reviewer, second]) {
    assert.throws(() => send(actor, 'note', { id: n.id }), error('not_found'))
    assert.deepEqual(send(actor, 'notes').items, [])
    assert.ok(!JSON.stringify(send(actor, 'events')).includes(n.id))
  }
  assert.equal(send(owner, 'notes', { mine: true }).items.length, 1)
  assert.throws(() => task({ notes: [n.id] }), error('unknown_input'))
  assert.throws(() => send(second, 'brief', { id }), error('not_found'))
  assert.throws(() => send(second, 'work', { project }), error('not_found'))
  assert.throws(() => send(second, 'project.edit', {}), error('human_required'))
  assert.throws(() => send(reviewer, 'policy.save', { expected: 0, values: {} }), error('manager_required'))
  assert.throws(
    () => send({ ...worker, permissions: ['read'] }, 'work.claim', { project }),
    error('scope_required'),
  )
  const saved = send(owner, 'preferences.save', {
    values: { sounds: false, density: 'compact' },
    expected: 0,
  })
  assert.equal(saved.data.sounds, false)
  assert.equal(send(owner, 'workspace').preferences.sounds, false)
  assert.equal(send(reviewer, 'workspace').preferences.sounds, true)
  assert.throws(
    () => send(owner, 'preferences.save', { values: { theme: 'light' }, expected: 0 }),
    error('conflict'),
  )
})
test('fleet budget keeps reservations, cumulative usage, idempotence and capacity consistent', () => {
  const { task, leases, send, owner, worker, project } = fixture()
  send(owner, 'policy.save', {
    expected: 0,
    values: { dailyCents: 6, dailyTokens: 400, maxActive: 2, maxPerActor: 2 },
  })
  task({ cents: 8, tokens: 150 })
  const id = task({ cents: 4, tokens: 300 })
  task({ cents: 3, tokens: 200 })
  const lease = leases()[0]
  assert.equal(lease.task, id)
  assert.equal(send(worker, 'work.claim', { project }).reason, 'budget')
  const step = { session: lease.session, task: id, action: 'heartbeat' }
  send(worker, 'work.step', { ...step, usage: { tokens: 80, cents: 1 } })
  assert.equal(send(owner, 'workspace').budget.tokens, 100)
  assert.throws(
    () => send(worker, 'work.step', { ...step, usage: { tokens: 50, cents: 1 } }),
    error('usage_regressed'),
  )
  assert.throws(
    () => send(worker, 'work.step', { ...step, usage: { tokens: 380, cents: 5 } }),
    error('reservation_exceeded'),
  )
  send(worker, 'work.step', {
    ...step,
    action: 'handoff',
    progress: 'Need input',
    next: 'Resume',
    usage: { tokens: 120, cents: 2 },
  })
  assert.equal(leases().length, 1)
  assert.equal(send(owner, 'workspace').budget.tokens, 80)
  send(owner, 'policy.save', { expected: 1, values: { allowAgents: false } })
  assert.throws(() => leases(), error('agents_paused'))
  assert.equal(send(owner, 'workspace').budget.active, 0)
})
test('atomic batch supports a DAG and never commits a partial plan', () => {
  const { send, project, owner } = fixture()
  const item = { title: 'Plan', acceptance: 'Verify', ref: 'first' }
  assert.throws(
    () =>
      send(owner, 'work.plan', {
        project,
        tasks: [item, { ...item, ref: 'second', requires: ['second'] }],
      }),
    error('unknown_prerequisite'),
  )
  assert.equal(send(owner, 'work', { project }).items.length, 0)
  const ok = send(owner, 'work.plan', {
    project,
    tasks: [item, { ...item, ref: 'second', requires: ['first'] }],
  })
  assert.equal(ok.tasks.length, 2)
  assert.equal(send(owner, 'graph', { project }).edges[0].requires, ok.tasks[0].id)
})
test('the E20 flexible job leaves the specialist available, even with slots reversed', () => {
  const jobs = [
    { id: 'urgent', skill: null },
    { id: 'special', skill: 'left' },
  ].map((j) => ({ ...j, tokens: 10, cents: 1 }))
  for (const slots of [
    [{ skills: ['left'] }, { skills: ['right'] }],
    [{ skills: ['right'] }, { skills: ['left'] }],
  ]) {
    const { assigned } = match(jobs, slots, 2, { tokens: 20, cents: 2 })
    assert.equal(assigned.size, 2)
    for (const [idx, job] of assigned) if (job.skill) assert.ok(slots[idx]!.skills.includes(job.skill))
    assert.equal(match(jobs, slots, 2, { tokens: 10, cents: 2 }).assigned.size, 1)
  }
})
