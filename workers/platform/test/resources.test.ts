import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, agent, base } from './database'
import { Problem, migrate, type Row } from '../src/model'

test('a reservation excludes colliding slots and releases on handoff, revision, expiry and revocation', () => {
  for (const mode of ['handoff', 'expire', 'revoke', 'revise', 'policy', 'pause', 'source']) {
    const { owner, worker, send, project, engine, tick, task, db } = fixture()
    const note = send(owner, 'note.save', { project, expected: 0, title: 'Shared', body: 'Input 1' })
    worker.actor = 'agent:pga_exec'
    const early = task({ priority: 4, resources: ['case:12', 'db:west', 'db:west'], notes: [note.id] })
    const wait = task({ priority: 3, resources: ['case:12'] })
    const other = agent('other', project)
    const open = task({ priority: 2, resources: ['db:east'] })
    const res = send(worker, 'work.claim', { project, slots: [{}, {}, {}] })
    assert.deepEqual(res.leases.map((x: Row) => x.task).sort(), [early, open].sort())
    const first = res.leases.find((x: Row) => x.task === early)
    assert.deepEqual(first.resources, ['case:12', 'db:west'])
    assert.equal(send(other, 'work.claim', { project, task: wait }).reason, 'resource_busy')
    assert.equal(send(other, 'work', { project, state: 'ready' }).items.length, 0)
    assert.equal(send(other, 'focus').ready, 0)
    assert.deepEqual(
      send(other, 'brief', { id: wait }).waiting.map((r: Row) => ({ ...r })),
      [{ task: early, resource: 'case:12' }],
    )
    assert.equal(db.query('SELECT count(*) n FROM active_resources')[0]?.n, 3)
    const session = first.session
    if (mode === 'handoff')
      send(worker, 'work.step', {
        task: early,
        session,
        action: 'handoff',
        progress: 'Halfway',
        next: 'Review',
      })
    if (mode === 'expire') {
      tick(310000)
      engine.maintain(base + 310000)
    }
    if (mode === 'revoke') engine.revoke(owner, project, worker.actor, base + 100)
    if (mode === 'revise')
      send(owner, 'work.revise', {
        id: early,
        expected: first.version,
        action: 'revise',
        reason: 'Route',
        changes: { resources: ['aaa'] },
      })
    if (mode === 'policy') {
      send(owner, 'policy.save', { expected: 0, values: { allowAgents: false } })
      send(owner, 'policy.save', { expected: 1, values: { allowAgents: true } })
    }
    if (mode === 'pause') {
      const body = {
        id: project,
        goal: 'Deliver an inspected revision',
        name: 'Orion',
        maxActive: 16,
        budgetCents: 0,
      }
      send(owner, 'project.edit', { ...body, status: 'paused', expected: 1 })
      send(owner, 'project.edit', { ...body, status: 'active', expected: 2 })
    }
    if (mode === 'source')
      send(owner, 'note.save', { project, id: note.id, expected: 1, title: 'Shared', body: 'Input 2' })
    assert.deepEqual(send(other, 'task', { id: wait }).waiting, [])
    assert.equal(send(other, 'work.claim', { project, task: wait }).leases[0].task, wait)
  }
})
test('a deep queue for a shared target cannot hide non-conflicting work, and resource names are project scoped', () => {
  const { owner, worker, send, project, task } = fixture()
  for (let i = 0; i < 2; i++)
    send(owner, 'work.plan', {
      project,
      tasks: Array.from({ length: 100 }, () => ({
        title: 'Batch',
        acceptance: 'Review',
        resources: ['stage'],
      })),
    })
  const open = task({ priority: 1, resources: ['prod'] })
  const response = send(worker, 'work.claim', { project, slots: [{}, {}] })
  assert.equal(response.leases.length, 2)
  assert.ok(response.leases.some((t: Row) => t.task === open))
  const p = send(owner, 'project.create', { name: 'Other', goal: 'Separate' }).id
  send(owner, 'work.plan', {
    project: p,
    tasks: [{ title: 'Batch', acceptance: 'Review', resources: ['stage'] }],
  })
  assert.equal(send(owner, 'work.claim', { project: p }).leases.length, 1)
  assert.throws(
    () => task({ resources: ['bad name'] }),
    (e: unknown) => e instanceof Problem && e.code === 'invalid_input',
  )
})
test('live reservation accounting migrates active leases and agrees with the immutable ledger', () => {
  const { owner, worker, send, project, leases, task, db } = fixture()
  const check = () => {
    for (const scope of ['', project]) {
      const observed = db.query('SELECT active,tokens,cents FROM reservations_live WHERE scope=?', scope)[0]
      const actual = db.query(
        "SELECT count(*) active,coalesce(sum(reserved_tokens-tokens),0) tokens,coalesce(sum(reserved_cents-cents),0) cents FROM sessions WHERE state='active'",
      )[0]
      assert.deepEqual(observed, actual)
    }
  }
  const id = task(),
    lease = leases(id)[0]
  check()
  send(worker, 'work.step', {
    task: id,
    session: lease.session,
    action: 'checkpoint',
    progress: 'Start',
    next: 'Finish',
    usage: { tokens: 23, cents: 3 },
  })
  check()
  db.query('DELETE FROM reservations_live')
  migrate(db, owner.org)
  check()
  send(worker, 'work.step', {
    task: id,
    session: lease.session,
    action: 'submit',
    progress: 'Done',
    usage: { tokens: 27, cents: 5 },
    artifact: { output: 'document' },
  })
  check()
  assert.deepEqual(send(owner, 'workspace').budget.used.tokens, 27)
})

test('queue summaries survive migration, dependency changes and project pauses without releasing stale locks', () => {
  const { db, owner, worker, send, project, leases, submit, task } = fixture()
  send(owner, 'policy.save', { expected: 0, values: { humanReview: false } })
  send(owner, 'suite.publish', {
    project,
    slug: 'check',
    expected: 0,
    name: 'Gate',
    cases: [{ key: 'ok', expected: 'verified' }],
  })
  const top = task({ resources: ['common', 'a'], suite: 'check', review: false })
  const child = task({ resources: ['b'], requires: [top] })
  const last = task({ resources: ['a'] })
  const expected = (n: number) => {
    assert.equal(send(worker, 'focus').ready, n)
    assert.equal(send(worker, 'work', { state: 'ready', sort: 'priority' }).items.length, n)
  }
  expected(2)
  const l = leases(top)[0]
  expected(0)
  db.query("DELETE FROM meta WHERE id='ready_totals_v1'")
  db.query('DELETE FROM ready_totals')
  migrate(db, owner.org)
  migrate(db, owner.org)
  expected(0)
  assert.equal(submit(l).state, 'accepted')
  expected(2)
  const t = send(worker, 'task', { id: last })
  send(owner, 'work.revise', {
    id: last,
    expected: t.version,
    action: 'revise',
    reason: 'Move resource',
    changes: { resources: ['b'] },
  })
  expected(2)
  const other = leases(child)[0]
  assert.ok(other)
  expected(0)
  const head = send(worker, 'task', { id: top })
  send(owner, 'work.revise', {
    id: top,
    expected: head.version,
    action: 'revise',
    reason: 'New input',
    changes: { resources: [] },
  })
  expected(2)
  send(owner, 'policy.save', { expected: 1, values: { pause: true } })
  expected(0)
  send(owner, 'policy.save', { expected: 2, values: { pause: false } })
  expected(2)
  assert.equal(db.query('SELECT count(*) n FROM active_resources')[0]?.n, 0)
})
