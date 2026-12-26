import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { fixture, agent } from './database'

test('strict fleet claims filter before the candidate window, leave legacy jobs alone and bind the current suite', () => {
  const { task, suite, project, worker, send, owner } = fixture()
  const { digest } = suite()
  const skill = 'reconcile'
  const general = task({ suite: 'quality' })
  const loose = task({ skill })
  const pinned = task({ skill, suite: 'quality' })
  const slots = [{ skills: [skill] }]
  const claim = (match?: object) =>
    send(worker, 'work.claim', { project, slots, ...(match ? { match } : {}) })
  const wrong = claim({ suites: [{ slug: 'quality', digest: '0'.repeat(64) }] })
  assert.equal(wrong.reason, 'no_match')
  assert.deepEqual(wrong.leases, [])
  const [lease] = claim({ suites: [{ slug: 'quality', digest }] }).leases
  assert.equal(lease.task, pinned)
  assert.equal(lease.skill, skill)
  assert.equal(lease.standard.digest, digest)
  assert.match(lease.inputDigest, /^[a-f0-9]{64}$/)
  assert.equal(claim({}).reason, 'no_match')
  const next = task({ skill, suite: 'quality' })
  send(owner, 'suite.publish', {
    project,
    slug: 'quality',
    expected: 1,
    name: 'Evolved',
    cases: [{ key: 'ok', expected: 'new' }],
  })
  assert.equal(claim({ suites: [{ slug: 'quality', digest }] }).reason, 'no_match')
  assert.equal(claim({ requireSuite: false }).leases[0].task, loose)
  const legacy = claim().leases[0]
  assert.equal(legacy.task, general)
  assert.equal('inputDigest' in legacy, false)
  assert.ok(next)
})
test('session.assignment limits recovery to immutable scope and returns only requested checkpoint content', () => {
  const { task, suite, project, worker, send, owner, tick } = fixture()
  suite()
  const id = task({ skill: 'count', suite: 'quality', tokens: 100, cents: 20 })
  const [{ session, inputDigest }] = send(worker, 'work.claim', {
    project,
    slots: [{ skills: ['count'] }],
    match: {},
  }).leases
  const args = { task: id, session, inputDigest }
  const read = (extra = {}, who = worker) => send(who, 'session.assignment', { ...args, ...extra })
  const state = read()
  assert.equal(state.active, true)
  assert.equal(state.actor, worker.actor)
  assert.equal(state.blocked, null)
  assert.equal(state.checkpoint, null)
  assert.throws(() => read({}, agent('peer', project)), /original assignment/)
  assert.throws(() => read({ inputDigest: 'f'.repeat(64) }), /digest/)
  assert.throws(() => read({ task: 'tk_other' }), /assignment/)
  const usage = { tokens: 13, cents: 2 }
  send(worker, 'work.step', {
    session,
    task: id,
    action: 'checkpoint',
    progress: 'Partial',
    next: 'Verify',
    usage,
  })
  assert.deepEqual(read().usage, usage)
  assert.ok(read().checkpoint.id)
  assert.equal('next_step' in read().checkpoint, false)
  assert.equal(read({ checkpoint: true }).checkpoint.next_step, 'Verify')
  const steer = (kind: string) =>
    send(owner, 'session.steer', { session, expected: read().guidance, kind, message: 'Check progress.' })
  steer('pause')
  assert.equal(read().blocked, 'session_paused')
  steer('resume')
  steer('confirm')
  assert.equal(read().blocked, 'guidance_pending')
  send(worker, 'work.step', { session, task: id, action: 'heartbeat', usage, acknowledge: 3 })
  assert.equal(read().blocked, null)
  tick(360000)
  assert.equal(read().blocked, 'inactive')
  assert.equal(read().checkpoint, undefined)
})
test('any tool attempt prevents unattended restart under the same assignment', () => {
  const { task, project, worker, send } = fixture()
  const who = {
    ...worker,
    actor: 'agent:pga_' + 'b'.repeat(32),
    permissions: [...worker.permissions, 'invoke' as const],
  }
  const id = task()
  const [{ session, inputDigest }] = send(who, 'work.claim', {
    project,
    match: { requireSkill: false, requireSuite: false },
  }).leases
  send(who, 'tool.call', {
    action: 'request',
    session,
    tool: 'operate.record',
    target: 'urn:admetos:operate:task:staging',
    arguments: { message: 'Reviewed' },
    reason: 'Record a decision.',
  })
  const state = send(who, 'session.assignment', { task: id, session, inputDigest })
  assert.equal(state.blocked, 'external_action')
  assert.equal(JSON.stringify(state).includes('Reviewed'), false)
})

test('preview uses the same skill, suite and spend rules without reserving or exposing work', () => {
  const { send, task, owner, worker, suite, project, db } = fixture()
  const { digest } = suite()
  const input = { project, suite: { slug: 'quality', digest }, skill: 'repair', slots: 3 }
  const preview = () => send(worker, 'fleet.preview', input)
  assert.equal(preview().reason, 'no_match')
  const id = task({ skill: 'repair', suite: 'quality', tokens: 90, cents: 3 })
  task({ skill: 'unrelated', suite: 'quality', tokens: 10, cents: 1 })
  const before = db.db.prepare('SELECT total_changes() n').get()
  const status = preview()
  assert.equal(status.matched, 1)
  assert.equal(status.tokens, 90)
  assert.equal(status.cents, 3)
  assert.ok(!JSON.stringify(status).includes(id))
  assert.deepEqual(send(owner, 'fleet.preview', input).matched, 1)
  assert.deepEqual(db.db.prepare('SELECT total_changes() n').get(), before)
  assert.equal(
    send(worker, 'fleet.preview', { ...input, suite: { ...input.suite, digest: '0'.repeat(64) } }).reason,
    'suite_changed',
  )
  const leases = send(worker, 'work.claim', {
    project,
    slots: [{ skills: ['repair'] }],
    match: { suites: [input.suite] },
  }).leases
  assert.equal(leases[0].task, id)
  assert.equal(preview().matched, 0)
  assert.throws(() => send(worker, 'fleet.preview', { ...input, project: 'other_id' }), /not available/)
})
