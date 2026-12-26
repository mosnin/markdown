// Logical writes use SQLite total_changes. This is a local storage and
// fault simulation, independent of Cloudflare latency and paid row metering.
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { fixture, agent } from '../test/database'
import { canonical, digest, type Row } from '../src/model'
const count = Number(process.argv[2] || 2048),
  fanout = Number(process.argv[3] || 32)
assert.ok(Number.isSafeInteger(count) && count >= 32 && count <= 50000)
assert.ok(Number.isInteger(fanout) && fanout >= 1 && fanout <= 32)
function populate(n: number) {
  const f = fixture()
  const { owner, project, db, send } = f
  const consumers = Array.from({ length: n }, (_, i) => {
    const who = agent('pga_' + (i + 1).toString(16).padStart(32, '0'), project)
    who.permissions = ['read', 'deliver']
    const { id } = send(owner, 'stream.configure', {
      name: 'Consumer ' + i,
      action: 'create',
      destination: 'consumer',
      topics: ['work', 'changes'],
      project,
      agent: who.actor,
    })
    return { who, id, seen: new Set<string>(), confirmed: [] as string[], head: null as null | string }
  })
  const delta = () => Number(db.query('SELECT total_changes() n')[0]!.n)
  // total_changes includes FTS5 shadow tables, whose merge boundaries
  // depend on randomized IDs. Measure actual queue wakeups independently.
  let wakes = 0
  db.db.function('record_wake', () => ++wakes)
  db.db.exec(`CREATE TEMP TRIGGER count_wakes AFTER UPDATE ON main.streams
    BEGIN SELECT record_wake(); END`)
  const initial = delta()
  const start = performance.now()
  const refs = Array.from(
    { length: count },
    (_, i) =>
      send(owner, 'note.save', { project, expected: 0, title: 'Report ' + i, body: 'Stage ' + i })
        .id as string,
  )
  const elapsed = Math.round(performance.now() - start)
  const writes = delta() - initial
  db.db.exec('DROP TRIGGER count_wakes')
  return { f, consumers, refs, writes, elapsed, delta, wakes }
}
const baseline = populate(0)
const { f, consumers, refs, writes, elapsed, delta, wakes } = populate(fanout)
assert.equal(baseline.wakes, 0)
assert.equal(wakes, fanout, 'An occupied queue only needs a single wake-up')
const { send, tick } = f
let retries = 0,
  redelivered = 0,
  acks = 0,
  repliesLost = 0,
  batches = 0
const started = performance.now(),
  initial = delta()
for (let offset = 0; offset < count; offset += 16) {
  const expected = refs.slice(offset, offset + 16)
  for (const c of consumers) {
    const { who, id } = c
    const take = () => send(who, 'stream.dispatch', { id, action: 'take' })
    let r = take()
    assert.equal(r.digest, digest(canonical(r.batch)))
    assert.deepEqual(
      r.batch.events.map((e: Row) => e.ref),
      expected,
    )
    const accept = ({ batch }: Row) => {
      for (const e of batch.events) {
        if (c.seen.has(e.id)) {
          redelivered++
          continue
        }
        c.seen.add(e.id)
        c.confirmed.push(e.ref)
      }
    }
    accept(r)
    const key = 'confirm.' + ++batches
    if (batches % 19 === 0 || batches % 23 === 0) {
      retries++
      if (batches % 19 === 0) {
        send(who, 'stream.dispatch', {
          id,
          ticket: r.ticket,
          digest: r.digest,
          action: 'fail',
          reason: 'unknown',
        })
        tick(3200)
      } else tick(61000)
      const again = take()
      assert.equal(again.digest, r.digest)
      assert.notEqual(again.ticket, r.ticket)
      r = again
      accept(r)
    }
    const payload = {
      action: 'confirm',
      id,
      ticket: r.ticket,
      digest: r.digest,
      accepted: r.batch.events.map((x: Row) => x.id),
    }
    const response = send(who, 'stream.dispatch', payload, key)
    assert.equal(response.receipt.previous, c.head)
    const { head, ...record } = response.receipt
    assert.equal(head, digest(canonical(record)))
    c.head = head
    acks += expected.length
    if (batches % 29 === 0) {
      repliesLost++
      assert.deepEqual(send(who, 'stream.dispatch', payload, key), response)
    }
  }
}
for (const c of consumers) {
  assert.deepEqual(c.confirmed, refs)
  const state = send(c.who, 'stream', { id: c.id, limit: 1 })
  assert.equal(state.head, c.head)
  assert.equal(state.pending, false)
  assert.equal(state.delivered, count)
}
const total = (performance.now() - started) / 1000
console.log(
  JSON.stringify(
    {
      local: true,
      count,
      fanout,
      baseline: { ms: baseline.elapsed, changes: baseline.writes },
      publishing: { ms: elapsed, changes: writes, wakes, extraChanges: writes - baseline.writes },
      delivery: {
        batches,
        acks,
        retries,
        repliesLost,
        redelivered,
        duplicatesApplied: 0,
        missing: 0,
        seconds: total,
        rowsChanged: delta() - initial,
        confirmedPerSecond: Math.round(acks / total),
      },
    },
    null,
    2,
  ),
)
