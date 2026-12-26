import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, agent, base, person } from './database'
import { Problem, type Principal, type Row } from '../src/model'
const failure = (code: string) => (e: unknown) => e instanceof Problem && e.code === code
const usage = { tokens: 14, cents: 1 }
const result = (session: string, output: unknown = 'verified') => ({
  session,
  action: 'submit',
  method: 'ledger-check/v1',
  usage,
  artifact: { output },
})
function queued(auto = false, policy = false) {
  const f = fixture()
  const { send, project, owner } = f
  f.suite()
  send(owner, 'policy.save', {
    expected: 0,
    values: { humanReview: !auto, reproduction: policy, leaseSeconds: 60 },
  })
  const note = send(owner, 'note.save', { project, expected: 0, title: 'Counts', body: '17 25' })
  const id = f.task({ notes: [note.id], suite: 'quality', review: !auto, reproduce: !policy })
  const child = f.task({ requires: [id] })
  const report = f.submit(f.leases(id)[0])
  const runner: Principal = {
    ...agent('pga_independent', project),
    sponsor: 'user:two',
    permissions: ['witness'],
  }
  const claim = (actor = runner) => send(actor, 'witness', { action: 'claim' })
  const input = (session: string, view = 'note', id = note.id) =>
    send(runner, 'witness.read', { view, id, session })
  const check = (session: string) => send(runner, 'witness', result(session))
  return { ...f, id, child, report, runner, claim, check, note, input }
}

test('an independently sponsored reproduction can only read the approved inputs', () => {
  const { send, report, reviewer, id, child, owner, runner, claim, check, note, input, leases } = queued()
  assert.equal(report.state, 'review')
  const decision = {
    task: id,
    run: report.run,
    expected: report.version,
    decision: 'accept',
    reason: 'Compared.',
  }
  assert.throws(() => send(reviewer, 'work.review', decision), failure('reproduction_required'))
  assert.equal(claim({ ...runner, sponsor: owner.actor }).lease, null)
  assert.equal(leases(child).length, 0)
  const { lease } = claim()
  assert.equal(lease.task, id)
  assert.equal(claim().lease, null)
  assert.deepEqual(lease.notes[0].slice(0, 2), [note.id, 1])
  assert.equal(input(lease.session).body, '17 25')
  assert.throws(() => input(lease.session, 'note', 'note_foo'), failure('unknown_input'))
  assert.throws(() => input(lease.session, 'prerequisite', child), failure('unknown_input'))
  for (const op of [
    'workspace',
    'suite',
    'work',
    'note',
    'run',
    'runs',
    'proof',
    'graph',
    'events',
    'task',
    'brief',
    'work.claim',
    'work.review',
    'project.edit',
    'verify',
  ]) {
    assert.throws(() => send(runner, op, { id: report.run }), failure('scope_required'))
  }
  assert.throws(
    () => send({ ...runner, permissions: ['read', 'witness'] }, 'note', { id: note.id }),
    failure('scope_required'),
  )
  for (const privateText of [
    'verified',
    'quality',
    'Checked the revision',
    report.run,
    report.session,
    report.checkpoint,
  ]) {
    assert.ok(!JSON.stringify(lease).includes(privateText))
  }
  assert.throws(
    () => send({ ...runner, actor: 'agent:other' }, 'witness', result(lease.session)),
    failure('lease_lost'),
  )
  const done = check(lease.session)
  assert.equal(done.outcome, 'matched')
  assert.equal(done.state, 'review')
  assert.throws(() => input(lease.session), failure('lease_lost'))
  assert.throws(
    () => send(person('two'), 'work.review', { ...decision, expected: report.version + 1 }),
    failure('independent_required'),
  )
  const r = send(reviewer, 'work.review', { ...decision, expected: report.version + 1 })
  assert.equal(r.state, 'accepted')
  assert.equal(leases(child).length, 1)
  const proof = send(owner, 'proof', { id: report.run })
  assert.ok(proof.independent && proof.reproduction_required && proof.reproduced)
  assert.ok(proof.reproduction_digest)
  const run = send(owner, 'run', { id: report.run })
  assert.equal(run.reproduction.observed, proof.output_digest)
  assert.equal(run.reproduction.sponsor, 'user:two')
  assert.equal(run.reproduction.input_digest, proof.inputs_digest)
})
test('the workspace can require exact reproduction before even a passing automatic task satisfies a dependency', () => {
  const { send, runner, claim, report, owner, child, leases } = queued(true, true)
  assert.equal(report.state, 'review')
  const { lease } = claim()
  const key = 'answer.v1'
  const done = send(runner, 'witness', result(lease.session), key)
  assert.equal(done.state, 'accepted')
  assert.equal(send(runner, 'receipt', { key }).result.outcome, 'matched')
  assert.equal(send(runner, 'witness', result(lease.session), key).outcome, 'matched')
  assert.equal(send(owner, 'workspace').budget.used.cents, 1)
  assert.equal(send(owner, 'proof', { id: report.run }).independent, false)
  assert.equal(send(owner, 'proof', { id: report.run }).reproduced, true)
  assert.equal(leases(child).length, 1)
})
test('mismatch and unavailable reproduction stay blocked without giving the witness a second guess', () => {
  for (const uncertain of [true, false]) {
    const { send, claim, report, owner, runner, child, leases, check } = queued(true)
    const { session } = claim().lease
    const body = uncertain
      ? { session, action: 'block', usage, method: 'missing-r7' }
      : result(session, 'different')
    const done = send(runner, 'witness', body)
    assert.equal(done.state, 'blocked')
    assert.equal(done.outcome, uncertain ? 'unresolved' : 'mismatch')
    assert.equal(send(owner, 'proof', { id: report.run }).reproduced, false)
    assert.equal(send(owner, 'proof', { id: report.run }).accepted, false)
    assert.equal(leases(child).length, 0)
    assert.equal(claim().lease, null)
    assert.throws(() => check(session), failure('lease_lost'))
  }
})
test('expiry, revocation and paused agents free the witness reservation without rerunning the producer', () => {
  for (const mode of ['expire', 'revoke', 'suspend']) {
    const { send, owner, engine, project, tick, claim, check, runner, report } = queued()
    const { session } = claim().lease
    const beat = send(runner, 'witness', { session, action: 'heartbeat', usage })
    assert.ok(beat.expires > base)
    assert.throws(
      () => send(runner, 'witness', { session, action: 'heartbeat', usage: { tokens: 0, cents: 0 } }),
      failure('usage_regressed'),
    )
    if (mode === 'expire') {
      tick(61000)
      engine.maintain(base + 61000)
    } else if (mode === 'revoke') engine.revoke(owner, project, runner.actor, base + 500)
    else {
      send(owner, 'policy.save', { expected: 1, values: { allowAgents: false } })
      send(owner, 'policy.save', { expected: 2, values: { allowAgents: true } })
    }
    assert.equal(send(owner, 'workspace').budget.active, 0)
    assert.throws(() => check(session), failure(mode === 'revoke' ? 'reauthorize' : 'lease_lost'))
    const other = { ...runner, actor: 'agent:new' }
    const retry = claim(other).lease
    assert.notEqual(retry.session, session)
    assert.equal(send(other, 'witness', result(retry.session)).outcome, 'matched')
    assert.equal(send(owner, 'run', { id: report.run }).reproduction.attempts, 2)
  }
})
test('a changed source, returned submission or revised task fences old checks', () => {
  for (const mode of ['change', 'return', 'revise']) {
    const { send, owner, project, note, claim, report, id, reviewer, check } = queued()
    const { session } = claim().lease
    if (mode === 'change')
      send(owner, 'note.save', { project, id: note.id, title: 'Counts', expected: 1, body: '17 28' })
    else if (mode === 'return')
      send(reviewer, 'work.review', {
        task: id,
        run: report.run,
        expected: report.version,
        decision: 'return',
        reason: 'Rework.',
      })
    else send(owner, 'work.revise', { id, expected: report.version, reason: 'Revisit.', action: 'reopen' })
    assert.throws(() => check(session), failure('lease_lost'))
    assert.equal(send(owner, 'workspace').budget.active, 0)
    assert.equal(send(owner, 'proof', { id: report.run }).current, false)
    assert.equal(claim().lease, null)
  }
})
test('delegated subject rotation cannot reproduce a prior contribution under a different sponsor', () => {
  const f = fixture()
  const id = f.task({ reproduce: true })
  f.worker.subject = 'agent:stable'
  f.submit(f.leases(id)[0])
  const other = {
    ...agent('other', f.project),
    permissions: ['witness'],
    subject: 'agent:stable',
    sponsor: 'user:other',
  } as Principal
  const a: Row = f.send(other, 'witness', { action: 'claim' })
  assert.equal(a.lease, null)
})
