import test from 'node:test'
import assert from 'node:assert/strict'
import { compareCollection, interval as m, type Receipt, type ReceiptList } from '../shared/collection'
import { base as end, LocalDB } from './database'
import { Telemetry } from '../src/telemetry'

const a = 'a'.repeat(43),
  b = 'b'.repeat(43)
const observed = (n: number, digest: string | null = a, delay = 3000): Receipt => [
  end - n * m,
  digest,
  end - (n - 1) * m + delay,
]
const wait = (n: number): Receipt => [end - n * m, null, null]
const check = (local: Receipt[], central: Receipt[], checked = end + 30000) =>
  compareCollection(
    checked,
    60,
    { end, rows: local },
    { end, truncated: false, rows: central },
    central.length,
  )

test('a gap in recorded minutes is distinct from a lost acknowledgement, changed bytes and a quiet period', () => {
  const none = check([], [])
  assert.equal(none.status, 'empty')
  assert.equal(none.counts.unobserved, 60)
  assert.equal(none.p95DelayMs, null)
  const confirmed = check([observed(2), observed(51, a, 64000)], [observed(51), observed(2)])
  assert.equal(confirmed.status, 'matched')
  assert.equal(confirmed.counts.unobserved, 58)
  assert.equal(confirmed.counts.matched, 2)
  assert.equal(confirmed.p95DelayMs, 64000)
  const r = check(
    [observed(1), observed(2), wait(3), wait(4), observed(5), observed(6), observed(8), observed(9)],
    [observed(3), observed(5, b), observed(6), observed(6, b), observed(7), observed(8, null), observed(9)],
  )
  assert.equal(r.status, 'review')
  assert.equal(r.omitted, 0)
  assert.equal(r.discrepancies, 5)
  assert.equal(r.outstanding, 3)
  assert.deepEqual(
    r.problems.map((p) => p.state),
    ['missing', 'different', 'duplicate', 'unpaired', 'invalid', 'settling', 'acknowledging', 'waiting'],
  )
  assert.equal(r.counts.unobserved, 51)
  assert.equal(r.counts.matched, 1)
  assert.equal(r.local, 8)
  assert.equal(r.central, 7)
  assert.ok(!JSON.stringify(r).includes(a) && !JSON.stringify(r).includes(b))
  const outage = check(
    Array.from({ length: 60 }, (_, i) => wait(i + 1)),
    [],
  )
  assert.equal(outage.status, 'waiting')
  assert.equal(outage.problems.length, 12)
  assert.equal(outage.omitted, 48)
})
test('snapshots have one range, safe timestamps and a complete receipt list', () => {
  const row = observed(2)
  const source: ReceiptList = { end, rows: [row] }
  const sink = { ...source, truncated: false }
  for (const local of [
    undefined,
    { ...source, end: end - m },
    { end, rows: [row, row] },
    { end, rows: [observed(0)] },
    { end, rows: [observed(61)] },
    { end, rows: [observed(2, '')] },
    { end, rows: [observed(2, a, -1)] },
    { end, rows: [observed(2, null)] },
  ])
    assert.equal(compareCollection(end, 60, local, sink, 1).status, 'unavailable')
  for (const central of [
    undefined,
    { ...sink, truncated: true },
    { ...sink, end: end - m },
    { ...sink, rows: [] },
    { ...sink, rows: [observed(2, '[redacted]')] },
    { ...sink, rows: [observed(2, a, 3 * m)] },
  ])
    assert.equal(compareCollection(end, 60, source, central, 1).status, 'unavailable')
  assert.equal(compareCollection(end, 60, source, sink, 0).status, 'unavailable')
  assert.throws(() => compareCollection(end, 30, source, sink, 1))
})
test('a new outbox reader samples only the requested closed minutes, including pending windows', () => {
  const db = new LocalDB()
  const t = new Telemetry(db, 'organization')
  const call = { operation: 'read', channel: 'agent', status: 200, calls: 1, replays: 0, ms: 5 } as const
  for (const i of [61, 60, 1, 0]) t.record(call, end - m * i)
  db.query(
    'UPDATE metric_queue SET receipt=?,delivered=? WHERE start=?',
    a,
    end - m * 59 + 7000,
    end - m * 60,
  )
  assert.deepEqual(t.receipts(end, 60, end), { end, rows: [wait(1), observed(60, a, 7000)] })
  assert.equal(t.receipts(end, 360, end)?.rows.length, 3)
  assert.equal(t.receipts(end, 1440, end + 2 * m)?.rows.length, 3)
  for (const [at, minutes] of [
    [end + m, 60],
    [end - 3 * m, 60],
    [end - 1, 60],
    [end, 61],
  ] as const)
    assert.equal(t.receipts(at, minutes, end), undefined)
})
