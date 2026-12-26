import test from 'node:test'
import assert from 'node:assert/strict'
import { base, fixture, person } from './database'
import { Problem, type Row, type Principal } from '../src/model'

const code = (x: string) => (e: unknown) => e instanceof Problem && e.code === x
function example(resources = true) {
  const f = fixture()
  const { owner, worker, send, project } = f
  const runner: Principal = {
    ...worker,
    permissions: ['read', 'work', 'invoke'],
    actor: 'agent:pga_' + 'a'.repeat(32),
  }
  const reviewer: Principal = { ...person('peer'), role: 'admin' }
  const task = f.task(resources ? { resources: ['billing:staging'] } : {}),
    second = f.task(resources ? { resources: ['billing:staging'] } : {}),
    third = f.task()
  const lease = send(runner, 'work.claim', { project, task }).leases[0]
  const session = lease.session
  const step = (action: string, values: Row = {}) =>
    send(runner, 'work.step', { session, task, action, ...values })
  const control = (who = runner, after = 0, limit = 10) =>
    send(who, 'session.control', { session, after, limit })
  const steer = (kind: string, who = owner, expected = control(owner).version) =>
    send(who, 'session.steer', { session, expected, kind, message: 'Check the active operation.' })
  const call = (action: string, values: Row = {}, key?: string, who = runner) =>
    send(who, 'tool.call', { action, ...values }, key)
  const props = {
    session,
    tool: 'operate.record',
    target: 'urn:admetos:operate:task:staging',
    arguments: { message: 'Reviewed' },
    reason: 'Record decision.',
  }
  const request = (values: Row = {}) => call('request', { ...props, ...values })
  const get = (id: string, who = runner) => send(who, 'tool', { id })
  const decision = (action: string, id: string, values: Row = {}, who = reviewer) =>
    send(who, 'tool.decide', {
      action,
      id,
      expected: get(id, who).version,
      reason: 'Compared the record',
      ...values,
    })
  const reserved = () => {
    const pending = request(),
      approved = decision('approve', pending.id)
    return call('take', { id: approved.id, digest: approved.digest, expected: approved.version })
  }
  return {
    ...f,
    task,
    second,
    third,
    runner,
    reviewer,
    lease,
    session,
    step,
    control,
    steer,
    call,
    props,
    request,
    get,
    decision,
    reserved,
  }
}

test('guidance remains ordered and required messages survive advisory messages and pauses', () => {
  const f = example()
  const { owner, step, control, steer, request } = f
  assert.throws(() => steer('pause', person('visitor')), code('forbidden'))
  steer('confirm')
  steer('advise')
  steer('confirm')
  assert.equal(control().pending, 2)
  assert.equal(control(owner, 0, 1).next, 1)
  assert.equal(control(owner, 1, 1).items[0].version, 2)
  assert.throws(() => steer('pause', owner, 1), code('conflict'))
  assert.throws(() => request(), code('guidance_pending'))
  assert.throws(
    () => step('submit', { progress: 'Done', artifact: { output: 'ok' } }),
    code('guidance_pending'),
  )
  assert.equal(step('heartbeat', { acknowledge: 3 }).guidance.pending, 1)
  steer('pause')
  assert.equal(
    step('checkpoint', { acknowledge: 1, progress: 'Ready', next: 'Wait for lead' }).guidance.paused,
    true,
  )
  assert.throws(() => request(), code('session_paused'))
  assert.throws(
    () => step('submit', { progress: 'Done', artifact: { output: 'ok' } }),
    code('session_paused'),
  )
  steer('resume')
  assert.equal(step('submit', { progress: 'Done', artifact: { output: 'ok' } }).state, 'review')
  assert.throws(() => steer('pause'), code('lease_lost'))
})
test('a distinct lead can approve only the exact lease and arguments; taking consumes once and reports only an observed reference', () => {
  const f = example()
  const { owner, runner, request, decision, get, call, step, control, props } = f
  assert.throws(() => request({ arguments: { access_token: 'do-not-use' } }), code('sensitive_arguments'))
  assert.throws(
    () => call('request', props, undefined, { ...runner, permissions: ['read', 'work'] }),
    code('scope_required'),
  )
  const pending = request()
  assert.equal(control().tool.id, pending.id)
  assert.throws(() => request(), code('tool_pending'))
  assert.throws(() => decision('approve', pending.id, {}, owner), code('decision_unavailable'))
  assert.throws(
    () => step('submit', { progress: 'before', artifact: { output: 'ok' } }),
    code('tool_unresolved'),
  )
  assert.equal(get(pending.id, person('observer')).arguments, undefined)
  const approved = decision('approve', pending.id, { arguments: { message: 'Revised' } })
  assert.notEqual(approved.digest, pending.digest)
  assert.throws(() => decision('reject', pending.id), code('decision_unavailable'))
  const begin = { id: pending.id, expected: approved.version, digest: approved.digest }
  assert.throws(() => call('take', { ...begin, digest: pending.digest }), code('arguments_changed'))
  f.steer('pause')
  assert.throws(() => call('take', begin), code('session_paused'))
  f.steer('resume')
  const receipt = call('take', begin, 'original-use')
  assert.equal(receipt.arguments.message, 'Revised')
  assert.equal(receipt.effectKey, pending.id)
  assert.ok(receipt.useBefore > base)
  assert.deepEqual(call('take', begin, 'original-use'), receipt)
  assert.throws(() => call('take', begin), code('conflict'))
  const report = { id: pending.id, expected: receipt.version, outcome: 'reported', evidence: 'Confirmed.' }
  assert.throws(() => call('report', report), code('effect_required'))
  call('report', { ...report, effect: 'receipt-712' })
  assert.equal(get(pending.id).state, 'reported')
  assert.equal(step('submit', { progress: 'Done', artifact: { output: 'ok' } }).state, 'review')
})
for (const end of ['stop', 'expire', 'revoke', 'pause', 'handoff', 'unknown']) {
  test(end + ' fences a started invocation and reserves every target until independent resolution', () => {
    const f = example()
    const { owner, engine, runner, task, project, second, third, db, send, get } = f
    const r = f.reserved()
    if (end === 'stop') f.steer('stop')
    if (end === 'expire') {
      f.tick(310000)
      engine.maintain(base + 310000)
    }
    if (end === 'revoke') engine.revoke(owner, project, runner.actor, base + 1000)
    if (end === 'pause') {
      send(owner, 'policy.save', { expected: 0, values: { allowAgents: false } })
      send(owner, 'policy.save', { expected: 1, values: { allowAgents: true } })
    }
    if (end === 'handoff') f.step('handoff', { progress: 'Lost ack', next: 'Review provider' })
    if (end === 'unknown') {
      f.call('report', {
        id: r.id,
        expected: r.version,
        outcome: 'unknown',
        evidence: 'No acknowledgement',
      })
      assert.throws(
        () => f.step('submit', { progress: 'Held', artifact: { output: 'ok' } }),
        code('tool_unresolved'),
      )
      f.steer('stop')
    }
    assert.equal(get(r.id, owner).state, 'unknown')
    assert.equal(send(owner, 'workspace', { project }).toolsWaiting, 1)
    engine.maintain(base + 311000)
    assert.equal(db.query("SELECT count(*) n FROM events WHERE kind='tool.unknown'")[0]?.n, 1)
    assert.equal(send(owner, 'tools', { project, state: 'attention' }).items[0].id, r.id)
    assert.equal(db.query('select count(*) n from active_resources')[0]?.n, 1)
    assert.equal(send(owner, 'focus', { project }).ready, 1)
    assert.equal(f.leases(task).length, 0)
    assert.equal(f.leases(second).length, 0)
    assert.equal(f.leases(third).length, 1)
    assert.throws(
      () => f.decision('resolve', r.id, { outcome: 'no_effect' }, owner),
      code('decision_unavailable'),
    )
    assert.throws(() => f.decision('resolve', r.id, { outcome: 'confirmed' }), code('effect_required'))
    f.decision('resolve', r.id, { outcome: 'confirmed', effect: 'confirmed-123' })
    assert.equal(db.query('select count(*) n from active_resources')[0]?.n, 0)
    assert.equal(f.leases(task).length, 0)
    assert.equal(f.leases(second).length, 1)
  })
}
test('a task with no shared resources still cannot be reassigned during lost acknowledgement', () => {
  const f = example(false)
  const r = f.reserved()
  f.tick(310000)
  f.engine.maintain(base + 310000)
  assert.equal(f.send(f.owner, 'focus', { project: f.project }).ready, 2)
  assert.equal(f.leases(f.task).length, 0)
  f.decision('resolve', r.id, { outcome: 'no_effect' })
  assert.equal(f.leases(f.task).length, 1)
})
test('a pending approval expires even if no reviewer or agent is connected', () => {
  const f = example()
  const r = f.request({ timeoutSeconds: 15 })
  assert.equal(f.engine.nextExpiry(), r.expires)
  f.tick(16000)
  assert.throws(() => f.decision('approve', r.id), code('decision_unavailable'))
  f.engine.maintain(base + 17000)
  assert.equal(f.get(r.id).state, 'expired')
  const another = f.request()
  f.decision('reject', another.id)
  assert.equal(f.get(another.id).state, 'rejected')
})
