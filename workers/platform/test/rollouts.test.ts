import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, agent, base } from './database'
import { Problem, type Row, type Principal } from '../src/model'
const error = (code: string) => (e: unknown) => e instanceof Problem && e.code === code
function scenario(machine = false) {
  const f = fixture()
  const { send, project, owner, reviewer } = f
  f.suite()
  const source = send(owner, 'note.save', { project, expected: 0, title: 'Setup', body: 'Version one.' })
  const task = f.task({ notes: [source.id], suite: 'quality' })
  const producer = f.submit(f.leases(task)[0])
  const readTask = () => send(owner, 'task', { id: task })
  const review = send(reviewer, 'work.review', {
    task,
    run: producer.run,
    expected: readTask().version,
    decision: 'accept',
    reason: 'Independently reproduced.',
  })
  const observer: Principal = {
    ...agent('pga_' + '1'.repeat(32), project),
    permissions: ['read', 'observe'],
  }
  const scope = {
    task,
    run: producer.run,
    expected: readTask().version,
    build: 'revision-17',
    title: 'Staged billing',
    steps: ['Observe baseline', 'Confirm new limits'],
    done: 'Within defined limits.',
    budgetCents: 300,
    maxLatencyMs: 300,
    maxErrorBps: 100,
    maxExposureBps: 500,
    minSamples: 100,
    freshnessSeconds: 60,
    ...(machine ? { observer: observer.actor } : {}),
  }
  const open = (values: Row = {}) => send(owner, 'rollout.open', { ...scope, ...values })
  const r = open()
  const state = (actor = owner) => send(actor, 'rollout', { id: r.id })
  const advance = (action: string, by = owner, expected = state().version) =>
    send(by, 'rollout.update', { id: r.id, action, evidence: 'Confirmed by operator', expected })
  const enter = () => {
    advance('step')
    advance('step')
    advance('submit')
    advance('approve', reviewer)
    return advance('canary')
  }
  const sample = (values: Row = {}, by = machine ? observer : owner, key?: string) => {
    const snapshot = state()
    return send(
      by,
      'rollout.sample',
      {
        id: r.id,
        expected: snapshot.version,
        at: new Date(snapshot.updated).toISOString(),
        evidence: 'Canary measurements.',
        build: scope.build,
        samples: 100,
        errors: 1,
        latencyMs: 300,
        spentCents: 100,
        exposureBps: 500,
        ...values,
      },
      key,
    )
  }
  return { ...f, observer, source, producer, review, scope, open, r, state, advance, enter, sample }
}
test('procedure, independent review and measurement lead to a current decision bound to an accepted result', () => {
  const f = scenario()
  const { state, advance, sample, send, owner, reviewer, worker, r } = f
  assert.equal(f.review.state, 'accepted')
  assert.equal(state().current, true)
  assert.throws(() => advance('submit'), error('transition_denied'))
  assert.throws(() => advance('step', reviewer), error('transition_denied'))
  advance('step')
  assert.throws(() => advance('step', owner, 1), error('conflict'))
  advance('step')
  advance('submit')
  assert.throws(() => advance('approve'), error('transition_denied'))
  assert.throws(() => advance('approve', worker), error('human_required'))
  advance('approve', reviewer)
  advance('canary')
  assert.equal(state().can.complete, false)
  assert.throws(() => sample({ build: 'other' }), error('invalid_measurement'))
  assert.throws(() => sample({ at: new Date(base - 1).toISOString() }), error('invalid_measurement'))
  assert.throws(() => sample({ errors: 103 }), error('invalid_measurement'))
  sample({ samples: 99, errors: 0 })
  assert.throws(() => advance('complete'), error('transition_denied'))
  assert.throws(() => sample({ spentCents: 99 }), error('invalid_measurement'))
  sample()
  advance('complete')
  assert.equal(state().stage, 'complete')
  assert.equal(state().history[0].digest, state().head)
  const pages = send(owner, 'rollout', { id: r.id, limit: 3 })
  const next = send(owner, 'rollout', { id: r.id, before: pages.next, limit: 3 })
  assert.equal(pages.history[2].previous, next.history[0].digest)
  assert.equal(send(worker, 'rollouts', { task: f.scope.task }).items[0].stage, 'complete')
  f.send(owner, 'note.save', {
    project: f.project,
    id: f.source.id,
    expected: 1,
    title: 'Setup',
    body: 'Revision two.',
  })
  assert.equal(state().current, false)
  assert.equal(state().stage, 'complete')
})
test('expired measurements stop an unattended canary and require a fresh independent approval', () => {
  const f = scenario()
  const { engine, enter, state, advance, tick } = f
  enter()
  const due = engine.nextExpiry()!
  assert.equal(due, state().canaryAt + 60001)
  assert.equal(engine.maintain(due - 1).length, 0)
  assert.ok(engine.maintain(due).length)
  tick(60010)
  assert.equal(engine.nextExpiry(), null)
  assert.equal(state().stage, 'halted')
  assert.match(state().reason, /expired/)
  advance('resume')
  assert.equal(state().step, 0)
  assert.equal(state().reviewer, undefined)
  assert.throws(() => advance('canary'), error('transition_denied'))
})

test('the named observer is bound to an explicit observation grant and exact task revision', () => {
  const f = scenario(true)
  const { state, send, enter, sample, observer, owner, project, source, engine } = f
  assert.throws(() => f.open(), error('build_in_use'))
  assert.throws(() => f.open({ expected: 1 }), error('conflict'))
  enter()
  assert.ok(state(observer).can.sample)
  assert.throws(() => sample({}, owner), error('transition_denied'))
  assert.throws(() => sample({}, f.worker), error('scope_required'))
  assert.throws(() => sample({}, { ...observer, actor: 'agent:alternate' }), error('transition_denied'))
  assert.throws(() => state({ ...observer, project: 'prj_unrelated' }), error('not_found'))
  const replay = { expected: state().version, at: new Date(state().updated).toISOString() }
  const first = sample(replay, observer, 'measured-pass-001')
  assert.deepEqual(sample(replay, observer, 'measured-pass-001'), first)
  assert.throws(() => sample(replay), error('conflict'))
  assert.ok(state().can.complete)
  send(owner, 'note.save', { project, id: source.id, expected: 1, title: 'Setup', body: 'Revision two.' })
  assert.equal(state().can.complete, false)
  assert.equal(state().current, false)
  assert.throws(() => f.advance('complete'), error('rollout_held'))
  assert.equal(engine.nextExpiry(), 1)
  engine.maintain(base + 3000)
  assert.equal(state().stage, 'halted')
  assert.throws(() => f.advance('resume'), error('transition_denied'))
})
for (const [name, values] of Object.entries({
  Exposure: { exposureBps: 501 },
  Latency: { latencyMs: 301 },
  Error: { errors: 2 },
  Budget: { spentCents: 301 },
})) {
  test(name + ' exceeding the boundary records a stop', () => {
    const { enter, sample, state } = scenario()
    enter()
    const result = sample(values)
    assert.equal(result.stage, 'halted')
    assert.match(result.reason, new RegExp(name))
    assert.equal(state().can.complete, false)
    assert.equal(state().can.resume, name !== 'Budget')
  })
}
test('an observation only uses current, authorized records with coherent timing', () => {
  const f = scenario()
  const { send, owner, worker, project } = f
  const ref = 'urn:admetos:poggle:note:' + f.source.id
  const item = { urn: ref, observedAt: base + 1, revision: '1', status: 'published' }
  const read = (pin: Row = item, decidedAt?: number) =>
    send(worker, 'assumptions', { items: [pin], ...(decidedAt ? { decidedAt } : {}) }).items[0].result
  assert.equal(read(), 'consistent')
  assert.equal(read({ ...item, revision: '2', observedAt: base + 4 }), 'contradicted')
  assert.equal(read({ ...item, urn: 'urn:admetos:operate:task:open' }), 'unchecked')
  const secret = send(owner, 'note.save', { expected: 0, title: 'Private', body: 'Secret' })
  assert.equal(read({ ...item, urn: 'urn:admetos:poggle:note:' + secret.id }), 'unchecked')
  assert.throws(() => read({ ...item, observedAt: base + 5000 }), error('invalid_interval'))
  const r = f.open({ watch: [item], build: 'extra-watch' })
  send(owner, 'note.save', { id: f.source.id, project, expected: 1, title: 'New', body: 'Current' })
  assert.equal(read(), 'stale')
  assert.equal(read(item, base + 2), 'unchecked')
  assert.equal(send(worker, 'rollout', { id: r.id }).observations[1].result, 'stale')
})

test('expired, suspended and revoked observer readings are fenced even before alarm delivery', () => {
  for (const event of ['expiry', 'pause', 'revocation']) {
    const f = scenario(true)
    const { state, observer, enter, owner, send, sample, advance, engine, project, tick } = f
    enter()
    sample({}, { ...observer, expires: base + 3000 })
    assert.equal(engine.nextExpiry(), base + 3000)
    assert.equal(state().can.complete, true)
    if (event === 'expiry') tick(3000)
    if (event === 'pause') {
      send(owner, 'policy.save', { expected: 0, values: { allowAgents: false } })
      send(owner, 'policy.save', { expected: 1, values: { allowAgents: true } })
    }
    if (event === 'revocation') engine.revoke(owner, project, observer.actor, base + 1000)
    assert.equal(state().can.complete, false)
    assert.match(state().hold, /expired|revoked|interrupted/)
    assert.throws(() => advance('complete'), error('rollout_held'))
    engine.maintain(base + 4000)
    assert.equal(state().stage, 'halted')
    if (event === 'revocation') assert.throws(() => advance('resume'), error('transition_denied'))
    else {
      advance('resume')
      enter()
      assert.equal(state().can.complete, false)
      sample()
      assert.equal(state().can.complete, true)
    }
  }
})

test('a mismatched snapshot or last entry prevents a transition', () => {
  for (const change of [
    "UPDATE rollouts SET snapshot=json_set(snapshot,'$.step',2)",
    "UPDATE rollout_log SET evidence='incorrect'",
    'UPDATE rollouts SET version=0',
  ]) {
    const f = scenario()
    f.db.db.exec(change)
    assert.throws(() => f.advance('step', f.owner, 1), error('log_changed'))
    assert.throws(() => f.state(), error('log_changed'))
  }
})
