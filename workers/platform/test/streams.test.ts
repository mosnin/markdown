import test from 'node:test'
import assert from 'node:assert/strict'
import { base, agent, fixture } from './database'
import { canonical, digest, Problem, type Row } from '../src/model'
import { Engine } from '../src/engine'
import { busEventId } from '../../../src/lib/admetos/bus'
const error = (code: string) => (e: unknown) => e instanceof Problem && e.code === code
const grant = (project: string, n = 'a') => {
  const a = agent('pga_' + n.repeat(32), project)
  a.permissions = ['read', 'deliver']
  return a
}
function created() {
  const f = fixture()
  const { project, owner, send } = f
  const user = grant(project)
  const save = () =>
    send(owner, 'note.save', {
      project,
      expected: 0,
      title: 'Sensitive',
      body: 'Never copied to a subscription',
    })
  save()
  const stream = send(owner, 'stream.configure', {
    project,
    action: 'create',
    destination: 'consumer',
    agent: user.actor,
    topics: ['changes', 'work'],
    name: 'HANDOFF',
  })
  const read = () => send(user, 'stream', { id: stream.id })
  const take = () => send(user, 'stream.dispatch', { action: 'take', id: stream.id })
  const resolve = (r: Row) => {
    const { id, digest, ticket } = r
    const accepted = r.batch.events.map((e: Row) => e.id)
    return { id, digest, ticket, accepted, action: 'confirm' }
  }
  return { ...f, id: stream.id, user, save, read, take, resolve }
}
test('the project journal starts at activation and orders retries across restarts and concurrent writes', () => {
  const { db, user, save, take, id, read, send, resolve, owner, task, project, tick } = created()
  assert.equal(read().pending, false)
  assert.throws(take, error('not_ready'))
  send(owner, 'note.save', { expected: 0, title: 'Sensitive', body: 'For myself' })
  assert.equal(read().ready, false)
  const ref = save()
  task()
  const r = take()
  assert.throws(take, error('not_ready'))
  assert.equal(read().inFlight, true)
  assert.equal(r.digest, digest(canonical(r.batch)))
  assert.deepEqual(
    r.batch.events.map((e: Row) => e.kind),
    ['note.saved', 'work.planned'],
  )
  assert.equal(r.batch.events[0].ref, ref.id)
  assert.equal(JSON.stringify(r).includes('Sensitive'), false)
  const a = resolve(r)
  const during = save()
  assert.throws(
    () => send(user, 'stream.dispatch', { ...a, accepted: a.accepted.slice(0, 1) }),
    error('incomplete_receipt'),
  )
  assert.throws(
    () => send(user, 'stream.dispatch', { ...a, accepted: [...a.accepted].reverse() }),
    error('incomplete_receipt'),
  )
  const reboot = new Engine(db, owner.org)
  const again = reboot.execute(
    user,
    { op: 'stream.dispatch', key: 'another.take', input: { id, action: 'take' } },
    base + 62000,
  ).data
  tick(63000)
  assert.deepEqual(again.batch, r.batch)
  assert.notEqual(again.ticket, r.ticket)
  assert.throws(() => send(user, 'stream.dispatch', a), error('ticket_changed'))
  const ack = resolve(again)
  const confirmed = send(user, 'stream.dispatch', ack, 'confirm.same')
  assert.deepEqual(send(user, 'stream.dispatch', ack, 'confirm.same'), confirmed)
  assert.equal(confirmed.pending, true)
  const n = take()
  assert.deepEqual(
    n.batch.events.map((e: Row) => e.ref),
    [during.id],
  )
  const v = send(user, 'stream.dispatch', resolve(n))
  assert.equal(v.pending, false)
  const s = read()
  assert.equal(s.delivered, 3)
  assert.equal(s.head, v.receipt.head)
  assert.equal(s.receipts[0].previous, confirmed.receipt.head)
  for (const { head, ...record } of s.receipts) {
    assert.equal(head, digest(canonical(record)))
    assert.equal(record.by, user.actor)
  }
  assert.equal(s.project, project)
  assert.equal(s.receipts.length, 2)
})
test('only a named live project credential can deliver. Pause, handover and retirement fence tickets', () => {
  const { worker, project, reviewer, id, read, send, owner, engine, take, resolve, save, user, db } =
    created()
  const replacement = grant(project, 'b')
  assert.throws(() => send(worker, 'stream', { id }), error('scope_required'))
  assert.throws(() => send(reviewer, 'stream', { id }), error('scope_required'))
  assert.throws(
    () => send(reviewer, 'stream.configure', { action: 'pause', id, expected: 1 }),
    error('manager_required'),
  )
  assert.throws(() => send(replacement, 'stream', { id }), error('not_found'))
  assert.throws(() => send(grant('another_project'), 'stream', { id }), error('not_found'))
  assert.equal(send(replacement, 'streams').items.length, 0)
  save()
  const first = take()
  const action = (action: string, expected: number, more: Row = {}) =>
    send(owner, 'stream.configure', { action, expected, id, ...more })
  action('pause', 1)
  assert.throws(() => send(user, 'stream.dispatch', resolve(first)), error('ticket_changed'))
  assert.throws(() => action('resume', 1), error('conflict'))
  assert.equal(read().pending, true)
  save()
  action('resume', 2)
  assert.deepEqual(take().batch, first.batch)
  engine.revoke(owner, project, user.actor, base + 300)
  assert.throws(read, error('reauthorize'))
  assert.equal(send(owner, 'stream', { id }).reason, 'revoked')
  assert.throws(() => action('resume', 4), error('recipient_revoked'))
  action('resume', 4, { agent: replacement.actor })
  assert.deepEqual(send(replacement, 'stream.dispatch', { action: 'take', id }).batch, first.batch)
  action('retire', 5)
  assert.equal(send(replacement, 'streams').items.length, 0)
  assert.equal(send(owner, 'streams', { project, retired: true }).items[0].pending, false)
  assert.throws(() => action('resume', 6), error('stream_changed'))
  assert.equal(db.query('SELECT * FROM stream_filters').length, 0)
})
test('a bounded retry budget holds the original batch and never skips a slow event', () => {
  const { owner, send, save, tick, user, take, read, id, engine, resolve } = created()
  const originals = Array.from({ length: 34 }, save)
  const first = take()
  const { ticket, digest } = first
  const failed = send(user, 'stream.dispatch', { action: 'fail', id, ticket, digest, reason: 'unknown' })
  assert.ok(failed.afterSeconds >= 2)
  assert.throws(take, error('not_ready'))
  for (let i = 1; i < 8; i++) {
    tick(60010)
    assert.deepEqual(take().batch, first.batch)
  }
  assert.ok(engine.nextExpiry()! <= base + 490000)
  tick(62000)
  engine.maintain(base + 490000)
  assert.equal(read().state, 'held')
  send(owner, 'stream.configure', { action: 'resume', id, expected: 2 })
  const received = []
  for (const n of [16, 16, 2]) {
    const batch = take()
    assert.equal(batch.batch.events.length, n)
    received.push(...batch.batch.events.map((x: Row) => x.ref))
    send(user, 'stream.dispatch', resolve(batch))
  }
  assert.deepEqual(
    received,
    originals.map((x) => x.id),
  )
  assert.equal(read().delivered, 34)
})
test('only real suite verdicts on an assigned task can become Admetos signals. The native ids match exactly', async () => {
  const { engine, owner, worker, send, project, suite, task, leases, submit } = fixture()
  const route = {
    project,
    action: 'create',
    destination: 'admetos',
    name: 'Checks',
    topics: ['verification'],
  }
  const { id } = send(owner, 'stream.configure', route)
  assert.throws(() => send(owner, 'stream.configure', route), error('already_connected'))
  assert.throws(
    () => send(owner, 'stream.configure', { ...route, topics: ['work'] }),
    error('recipient_required'),
  )
  suite()
  send(worker, 'verify', {
    project,
    suite: 'quality',
    urn: 'urn:admetos:operate:task:fake',
    output: 'verified',
  })
  submit(leases(task())[0])
  assert.equal(engine.reserve(base + 1000).delivery, undefined)
  const first = task({ suite: 'quality' })
  const run = submit(leases(first)[0]).run
  const fail = submit(leases(task({ suite: 'quality' }))[0], 'wrong').run
  const delivery = engine.reserve(base + 2000).delivery!
  const [a, b] = delivery.batch.events
  assert.equal(delivery.batch.events.length, 2)
  assert.deepEqual(a, {
    at: a.at,
    id: await busEventId(a.at, 'verification.passed', run),
    subject: 'urn:admetos:poggle:task:' + first,
    run,
    suite: 'quality',
    verdict: 'pass',
  })
  assert.equal(b.run, fail)
  assert.equal(b.verdict, 'fail')
  assert.equal(b.id, await busEventId(b.at, 'verification.failed', fail))
  assert.equal(engine.reserve(base + 2500).delivery, undefined)
  engine.finish(delivery, { ok: true, value: { accepted: [a.id] } }, base + 3000)
  assert.equal(send(owner, 'stream', { id }).reason, 'mismatch')
  const retry = engine.reserve(base + 8000).delivery!
  assert.deepEqual(retry.batch, delivery.batch)
  assert.equal(
    engine.finish(delivery, { ok: true, value: { accepted: [a.id, b.id] } }, base + 9000).receipt,
    undefined,
  )
  engine.finish(retry, { ok: true, value: { accepted: [a.id, b.id] } }, base + 9000)
  assert.equal(send(owner, 'stream', { id }).delivered, 2)
  assert.equal(send(owner, 'stream', { id }).receipts[0].by, 'admetos')
  submit(leases(task({ suite: 'quality' }))[0])
  engine.finish(engine.reserve(base + 12000).delivery!, { ok: false, status: 403 }, base + 12900)
  assert.equal(send(owner, 'stream', { id }).state, 'held')
  assert.equal(engine.reserve(base + 90000).delivery, undefined)
})

test('dense pages, sparse gaps and intervening private or foreign events share one ordered cursor', () => {
  const { db, user, save, take, send, resolve, owner, project, read } = created()
  const other = send(owner, 'project.create', { name: 'Isolated workspace', goal: 'Other project' }).id
  const expected = []
  const gaps = [0, 1, 2, 3, 4, 15, 29, 30, 31, 32, 33, 127]
  for (let i = 0; i < 48; i++) {
    const gap = gaps[i % gaps.length]!
    for (let j = 0; j < gap; j++) {
      const k = j % 3
      db.query(
        `INSERT INTO events(project,private_to,actor,name,kind,ref,detail,created,request) VALUES (?,?,?,?,?,?,'{}',?,?)`,
        k === 0 ? other : project,
        k === 1 ? owner.actor : null,
        owner.actor,
        'Actor',
        k === 2 ? 'verification.pass' : 'note.saved',
        'out_of_scope',
        base,
        'noise',
      )
    }
    expected.push(save().id)
  }
  let position = 0
  while (read().pending) {
    const delivery = take()
    assert.deepEqual(
      delivery.batch.events.map((x: Row) => x.ref),
      expected.slice(position, position + 16),
    )
    send(user, 'stream.dispatch', resolve(delivery))
    position += 16
    assert.ok(position <= expected.length)
  }
  assert.equal(position, 48)
  assert.equal(read().delivered, 48)
})
