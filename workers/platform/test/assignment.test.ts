import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './database'
import { migrate } from '../src/model'
import { expandGroups, validGroups } from '../shared/fleet-profile'
import type { Row } from '../src/model'

function setup() {
  const { send, worker, owner, project, db, suite, task } = fixture()
  const add = (skill: string, priority: number, n = 80, opts: Row = {}) =>
    send(owner, 'work.plan', {
      project,
      tasks: Array.from({ length: n }, () => ({
        skill,
        priority,
        title: skill,
        acceptance: 'Complete',
        ...opts,
      })),
    }).tasks.map((v: Row) => v.id)
  const claim = (skills: string[][], args: Row = {}) =>
    send(worker, 'work.claim', { project, slots: skills.map((skills) => ({ skills })), ...args })
  return { claim, add, send, owner, worker, project, db, suite, task }
}

test('four specialist queues fill four slots even when each queue is deeper than the candidate window', () => {
  const { add, claim } = setup()
  const skills = ['cpu', 'storage', 'reviews', 'publish']
  const heads = skills.map((s, i) => add(s, 4 - i)[0])
  const { leases } = claim(skills.map((s) => [s]))
  assert.equal(leases.length, 4)
  assert.deepEqual(
    leases.map((l: Row) => l.task),
    heads,
  )
})
test('a later candidate can reach a free slot by moving the earlier priority assignment', () => {
  const { add, claim } = setup()
  const high = add('cpu', 4)
  add('publish', 2, 1)
  const { leases } = claim([['cpu', 'publish'], ['cpu'], ['storage']])
  assert.deepEqual(leases.map((l: Row) => l.task).sort(), [...high.slice(0, 2)].sort())
  const q = setup()
  const first = q.add('cpu', 4, 1)
  const full = q.add('storage', 3)
  const last = q.add('publish', 2, 1)
  const answer = q.claim([['cpu', 'publish'], ['storage'], ['cpu']])
  assert.equal(answer.leases.length, 3)
  const bySlot = answer.leases.toSorted((a: Row, b: Row) => a.slot - b.slot)
  assert.deepEqual(
    bySlot.map((l: Row) => l.task),
    [last[0], full[0], first[0]],
  )
})
test('a lower priority job cannot occupy the resource of a higher priority job, however far apart they are', () => {
  const { add, claim } = setup()
  const a = add('cpu', 4, 80, { resources: ['primary'] })[0]
  const b = add('cpu', 3, 80, { resources: ['secondary'] })[0]
  const c = add('cpu', 2, 80, { resources: ['third'] })[0]
  const d = add('cpu', 1, 1, { resources: ['fourth'] })[0]
  const { leases } = claim(Array.from({ length: 4 }, () => ['cpu']))
  assert.deepEqual(leases.map((l: Row) => l.task).sort(), [a, b, c, d].sort())
})

test('mixed preview interleaves specialties, matches the first real claim and preserves zero-write privacy', () => {
  const { add, send, worker, project, suite, db, owner } = setup()
  const { digest } = suite()
  const approved = { slug: 'quality', digest }
  const groups = [
    { skills: ['build', 'verify'], slots: 32 },
    { skills: ['build'], slots: 2 },
    { skills: ['verify'], slots: 1 },
  ]
  const sequence = expandGroups(groups)
  assert.deepEqual(sequence.slice(0, 8), [0, 1, 2, 0, 1, 0, 0, 0])
  assert.equal(sequence.length, 35)
  const opts = { suite: 'quality', tokens: 11, cents: 3 }
  const heads = [...add('build', 4, 3, opts), ...add('verify', 2, 1, opts)]
  add('build', 4, 90)
  add('extra', 4, 90, opts)
  const input = { project, groups, suite: approved }
  const preview = () => send(worker, 'fleet.preview', input)
  const size = () => db.db.prepare('SELECT total_changes() n').get()
  const before = size()
  const plan = preview()
  assert.deepEqual(size(), before)
  assert.equal(plan.reason, 'ready')
  assert.equal(plan.matched, 4)
  assert.equal(plan.requested, 16)
  assert.deepEqual(
    plan.groups.map((g: Row) => g.requested),
    [13, 2, 1],
  )
  assert.equal(plan.tokens, 44)
  assert.equal(plan.cents, 12)
  assert.doesNotMatch(JSON.stringify(plan), /build|verify|extra|task_|ses_|user:|agent:/)
  for (const k of heads) assert.ok(!JSON.stringify(plan).includes(k))
  const answer = send(worker, 'work.claim', {
    project,
    slots: sequence.slice(0, 16).map((i) => ({ skills: groups[i]!.skills })),
    match: { suites: [approved] },
  })
  assert.deepEqual(answer.leases.map((l: Row) => l.task).toSorted(), heads.toSorted())
  const used = groups.map((_, i) => answer.leases.filter((l: Row) => sequence[l.slot] === i).length)
  assert.deepEqual(
    plan.groups.map((g: Row) => g.matched),
    used,
  )
  assert.equal(preview().reason, 'capacity')
  send(owner, 'policy.save', { expected: 0, values: { pause: true } })
  assert.equal(preview().reason, 'paused')
  assert.ok(preview().groups.every((g: Row) => !g.matched))
})

test('the preview rejects ambiguous and oversized profiles before work is reserved', () => {
  const { suite, project, send, worker } = setup()
  const pin = { slug: 'quality', digest: suite().digest }
  const ok = { skills: ['cpu', 'gpu'], slots: 2 }
  const preview = (groups: unknown, extra = {}) =>
    send(worker, 'fleet.preview', { project, suite: pin, groups, ...extra })
  for (const g of [
    null,
    [],
    {},
    [null],
    [{ ...ok, slots: 0 }],
    [{ ...ok, slots: 1.2 }],
    [{ ...ok, slots: 129 }],
    [ok, { skills: ['gpu', 'cpu'], slots: 1 }],
    [{ ...ok, skills: ['cpu', 'cpu'] }],
    [{ ...ok, skills: [] }],
    [{ ...ok, skills: ['@poggle'] }],
    [{ ...ok, handler: 'task' }],
    Array.from({ length: 17 }, (_, i) => ({ skills: ['s' + i], slots: 1 })),
    [{ ...ok, skills: Array.from({ length: 33 }, (_, i) => 's' + i) }],
    [
      { ...ok, slots: 128 },
      { slots: 1, skills: ['one'] },
    ],
  ]) {
    assert.equal(validGroups(g), false)
    assert.throws(() => preview(g), { code: 'invalid_input' })
  }
  assert.throws(() => preview([ok], { slots: 1, skill: 'cpu' }), { code: 'invalid_input' })
  const rows = Array.from({ length: 16 }, (_, i) => ({
    skills: Array.from({ length: 32 }, (_, j) => 's' + i + '_' + j),
    slots: 8,
  }))
  assert.equal(validGroups(rows), true)
  assert.equal(expandGroups(rows).length, 128)
  assert.equal(preview(rows).reason, 'no_match')
  assert.equal(preview(rows, { suite: { ...pin, digest: '0'.repeat(64) } }).reason, 'suite_changed')
})

test('new ready indexes preserve current locks, reservations, priority, suite matches and existing receipts on upgrade', () => {
  const { db, claim, task, worker, send, project, suite } = setup()
  const pin = { slug: 'quality', digest: suite().digest }
  const args = { skill: 'one', suite: 'quality', tokens: 9, cents: 5 }
  const running = task({ ...args, resources: ['stage'] })
  const held = send(worker, 'work.claim', { project, slots: [{ skills: ['one'] }] }, 'reserve.first')
  assert.equal(held.leases[0].task, running)
  task({ ...args, resources: ['stage'], priority: 4 })
  const free = task({ ...args, priority: 3 })
  const tables = ['tasks', 'sessions', 'active_resources', 'reservations_live', 'ready_totals']
  const snapshot = () => tables.map((name) => db.query('SELECT * FROM ' + name))
  db.db.exec('DROP INDEX ready_skill; DROP INDEX ready_profile;')
  const before = snapshot()
  for (let n = 0; n < 2; n++) migrate(db, worker.org)
  assert.deepEqual(snapshot(), before)
  assert.deepEqual(
    send(worker, 'work.claim', { project, slots: [{ skills: ['one'] }] }, 'reserve.first'),
    held,
  )
  assert.deepEqual(
    claim([['one'], ['one']], { match: { suites: [pin] } }).leases.map((v: Row) => v.task),
    [free],
  )
  assert.equal(db.query('PRAGMA integrity_check')[0]!.integrity_check, 'ok')
})

test('after a large reservation the selector can find affordable work several pages later', () => {
  const { add, send, worker, project, owner } = setup()
  send(owner, 'policy.save', { expected: 0, values: { dailyCents: 12, dailyTokens: 115 } })
  const top = add('report', 4, 1, { cents: 5, tokens: 50 })[0]
  const next = add('report', 3, 80, { cents: 4, tokens: 30 })[0]
  const third = add('report', 2, 80, { cents: 2, tokens: 25 })[0]
  const fourth = add('report', 1, 80, { cents: 1, tokens: 10 })[0]
  const input = { project, slots: Array.from({ length: 4 }, () => ({ skills: ['report'] })) }
  const jobs = send(worker, 'work.claim', input)
  assert.deepEqual(jobs.leases.map((l: Row) => l.task).sort(), [top, next, third, fourth].sort())
})
