import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, agent, base } from './database'
import { Problem, type Row } from '../src/model'
const error = (code: string) => (v: unknown) => v instanceof Problem && v.code === code

test('receipt replay is stable over renewal and permission order, and closed on a capability change', () => {
  const { send, worker, task, project, owner } = fixture()
  task()
  const key = 'claim.authority',
    input = { project }
  const lease = send(worker, 'work.claim', input, key)
  const same = { ...worker, expires: worker.expires + 1000, permissions: [...worker.permissions].reverse() }
  assert.deepEqual(send(same, 'work.claim', input, key), lease)
  for (const changed of [
    { ...worker, sponsor: 'user:another' },
    { ...worker, project: 'prj_other' },
    { ...worker, permissions: ['read', 'work'] as typeof worker.permissions },
  ]) {
    assert.throws(() => send(changed, 'receipt', { key }), error('not_found'))
    assert.throws(() => send(changed, 'work.claim', input, key), error('key_reused'))
  }
  assert.throws(() => send({ ...owner, expires: base - 1 }, 'workspace'), error('reauthorize'))
})

test('a no-op note update preserves a lease, blank evidence is rejected and a return requires a new submission', () => {
  const { send, owner, reviewer, project, worker, leases, task, submit } = fixture()
  const input = { project, title: 'Readme', body: 'Keep the current standard.' }
  const n = send(owner, 'note.save', { expected: 0, ...input })
  const id = task({ notes: [n.id] })
  const lease = leases()[0]
  assert.equal(send(owner, 'note.save', { id: n.id, ...input, expected: n.version }).version, 1)
  for (const value of [null, '', ' \t']) assert.throws(() => submit(lease, value), error('missing_output'))
  const submitted = submit(lease, 'done')
  assert.equal(submitted.verdict, 'hold')
  assert.equal(submitted.state, 'review')
  assert.equal(send(worker, 'task', { id }).canReview, false)
  const denied = send(reviewer, 'work.review', {
    task: id,
    expected: submitted.version,
    run: submitted.run,
    decision: 'return',
    reason: 'Needs stronger support.',
  })
  assert.equal(denied.state, 'queued')
  assert.equal(send(owner, 'run', { id: submitted.run }).current, false)
  const second = submit(leases()[0], 'done with citations')
  assert.equal(
    send(reviewer, 'work.review', {
      task: id,
      expected: second.version,
      run: second.run,
      decision: 'accept',
      reason: 'Checked the two references.',
    }).state,
    'accepted',
  )
  assert.equal(
    send(worker, 'analytics', { days: 1 }).series.find((s: Row) => s.event === 'review.accept').n,
    1,
  )
})
test('a revision patches only supplied task fields and reopens dependent work', () => {
  const { send, owner, worker, task, suite, project } = fixture()
  suite()
  const id = task({
    title: 'Original',
    brief: 'Do this',
    deadline: base,
    priority: 4,
    suite: 'quality',
    tokens: 111,
    cents: 8,
    review: false,
    attempts: 8,
  })
  const child = task({ requires: [id] })
  const start = send(owner, 'task', { id })
  const change = send(owner, 'work.revise', {
    id,
    expected: start.version,
    action: 'revise',
    reason: 'New title',
    changes: { title: 'Edited' },
  })
  assert.equal(change.affected, 1)
  const end = send(owner, 'task', { id })
  for (const field of [
    'acceptance',
    'deadline',
    'brief',
    'tokens',
    'priority',
    'suite',
    'cents',
    'needs_review',
    'max_attempts',
  ])
    assert.equal(end[field], start[field], field)
  assert.equal(send(worker, 'work', { project, state: 'ready' }).items.length, 1)
  assert.equal(send(worker, 'brief', { id: child }).inputs.prerequisites[0].version, end.version)
})
test('pausing a project recovers a slot, planning and independent task approval are separate grants', () => {
  const { send, owner, reviewer, worker, project, task, leases } = fixture()
  const p = send(owner, 'projects').items[0]
  const a = {
    id: p.id,
    name: p.name,
    expected: p.version,
    goal: p.goal,
    status: 'paused',
    maxActive: 2,
    budgetCents: 8,
  }
  task()
  leases()
  assert.throws(() => send(reviewer, 'project.edit', a), error('forbidden'))
  send(owner, 'project.edit', a)
  assert.equal(send(owner, 'workspace').budget.active, 0)
  assert.throws(() => leases(), error('project_inactive'))
  send(owner, 'project.edit', { ...a, expected: 2, status: 'active' })
  const b = { project, tasks: [{ title: 'A', acceptance: 'B', cents: 2 }] }
  assert.throws(() => send(worker, 'work.plan', b), error('planning_off'))
  send(owner, 'policy.save', { expected: 0, values: { allowPlanning: true } })
  const planned = send(worker, 'work.plan', b).tasks[0]
  assert.equal(leases()[0].task, planned.id)
  assert.throws(
    () =>
      send(worker, 'work.revise', { id: planned.id, action: 'cancel', expected: 2, reason: 'Unneeded' }),
    error('human_required'),
  )
})
test('feed cursors move forward without revealing another project or a private note', () => {
  const { send, owner, project, worker, task } = fixture()
  const outside = send(owner, 'project.create', { name: 'Outside', goal: 'Not in scope' }).id
  task()
  send(owner, 'note.save', { expected: 0, title: 'Private', body: 'Hidden' })
  send(owner, 'note.save', { expected: 0, project: outside, title: 'Other', body: 'Hidden from project' })
  task()
  const first = send(worker, 'events', { after: 0, limit: 2 })
  assert.ok(first.more)
  const next = send(worker, 'events', { after: first.cursor })
  assert.equal(next.items.length, 1)
  assert.equal(next.items[0].kind, 'work.planned')
  assert.ok(first.items.concat(next.items).every((r: Row) => r.project === project))
  const latest = send(owner, 'workspace').cursor
  send(owner, 'events.seen', { cursor: latest })
  assert.equal(send(owner, 'events.seen', { cursor: first.cursor }).cursor, latest)
  assert.throws(() => send(agent('b', outside), 'run', { id: 'run_missing' }), error('not_found'))
})
test('publishing a revision holds old approval, preserves history and cannot be done by an arbitrary contributor', () => {
  const { send, worker, project, owner, reviewer, suite, task, leases, submit } = fixture()
  suite()
  const id = task({ suite: 'quality' })
  const proof = submit(leases()[0])
  const replace = {
    project,
    name: 'Quality',
    slug: 'quality',
    expected: 1,
    cases: [{ key: 'v2', expected: 'pass' }],
  }
  assert.throws(() => send(reviewer, 'suite.publish', replace), error('forbidden'))
  const updated = send(owner, 'suite.publish', replace)
  assert.equal(updated.reopened, 1)
  assert.equal(send(worker, 'run', { id: proof.run }).current, false)
  assert.equal(
    send(worker, 'suite', { project, slug: 'quality', version: 1 }).definition.cases[0].key,
    'ok',
  )
  assert.equal(send(worker, 'brief', { id }).inputs.standard.version, 2)
  assert.throws(
    () =>
      send(reviewer, 'work.review', {
        task: id,
        expected: proof.version,
        run: proof.run,
        decision: 'accept',
        reason: 'I read it.',
      }),
    error('conflict'),
  )
})
test('standalone verification stores evidence without copying external output and preserves the exact revision', () => {
  const { send, worker, suite, project } = fixture()
  suite()
  const input = { urn: 'urn:admetos:pipes:run:version_123', suite: 'quality', revision: 'version_123' }
  const current = send(worker, 'verify', { ...input, output: 'verified' })
  assert.equal(current.gate_verdict, 'go')
  assert.equal(send(worker, 'verify', input).verdict, 'hold')
  assert.equal(send(worker, 'verify', { ...input, output: 'wrong' }).gate_verdict, 'stop')
  const saved = send(worker, 'run', { id: current.run_id })
  assert.equal(saved.subject_revision, 'version_123')
  assert.equal(saved.project, project)
  assert.ok(!('artifact' in saved))
  assert.equal(send(worker, 'runs', { state: 'pass' }).items.length, 1)
})

test('a deep specialist queue still fills a flexible batch', () => {
  const { send, owner, project, worker } = fixture()
  const cpu = { title: 'CPU', acceptance: 'Ready', skill: 'cpu', priority: 4 }
  for (let i = 0; i < 2; i++)
    send(owner, 'work.plan', { project, tasks: Array.from({ length: 100 }, () => cpu) })
  const storage = send(owner, 'work.plan', { project, tasks: [{ ...cpu, priority: 1, skill: 'storage' }] })
    .tasks[0]
  const result = send(worker, 'work.claim', {
    project,
    slots: [{ skills: ['cpu'] }, { skills: ['storage'] }],
  })
  assert.equal(result.leases.length, 2)
  assert.equal(result.leases[1].task, storage.id)
})

test('the ready index agrees with live input proofs across a diamond and a transitive reset', () => {
  const { send, owner, project, task, suite, leases, submit, worker, db } = fixture()
  suite()
  send(owner, 'policy.save', { expected: 0, values: { humanReview: false } })
  const create = (requires: string[]) => task({ requires, suite: 'quality', review: false })
  const root = create([]),
    a = create([root]),
    b = create([root]),
    end = create([root, a, b])
  const ready = () =>
    send(worker, 'work', { state: 'ready', project })
      .items.map((t: Row) => t.id)
      .sort()
  const check = () =>
    assert.equal(
      db.query(
        "SELECT count(*) n FROM tasks t WHERE unmet<>(SELECT count(*) FROM edges e JOIN tasks d ON e.requires=d.id WHERE e.task=t.id AND (d.state<>'accepted' OR d.result IS NULL))",
      )[0]!.n,
      0,
    )
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(ready(), [root])
    check()
    const submitted = submit(leases(root)[0])
    assert.deepEqual(ready(), [a, b].sort())
    check()
    submit(leases(b)[0])
    assert.deepEqual(ready(), [a])
    check()
    submit(leases(a)[0])
    assert.deepEqual(ready(), [end])
    check()
    submit(leases(end)[0])
    check()
    assert.deepEqual(ready(), [])
    send(owner, 'work.revise', {
      id: root,
      action: 'reopen',
      expected: submitted.version,
      reason: 'Inputs changed',
    })
    check()
  }
})
