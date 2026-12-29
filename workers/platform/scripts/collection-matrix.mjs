// Offline. Use the actual SQL outbox, restarts and receipt checks with a
// separately maintained observation log and a synthetic central receiver.
// Optional Systems Pro packets supply the outage and workload calendar.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { base, LocalDB } from '../test/database.ts'
import { Telemetry, minute } from '../src/telemetry.ts'
import { compareCollection } from '../shared/collection.ts'
const pins = {
  'systems.route.protocol.v1': 'd287ac567f32a8d7232fccd1e302a83498eed2e8bea52e3f351e03f60d822a61',
  'systems.route.challenge.v1': '8b6ce8501f40248c90f32d534a2f7817608cd259ab509a55515dc14f1a12ab11',
}
const source = process.argv[2] ? readFileSync(process.argv[2]) : null
const input = source
  ? JSON.parse(source)
  : {
      schema: 'local',
      rates: [5, 12],
      profiles: ['stepDown', 'splitPulse'],
      burstStarts: [5, 41],
      burstLength: 6,
      outages: [
        { start: 3, lengths: [2, 7] },
        { start: 25, lengths: [4, 8] },
        { start: 43, lengths: [2, 12] },
      ],
    }
if (source) {
  assert.ok(Object.hasOwn(pins, input.schema))
  assert.equal(createHash('sha256').update(source).digest('hex'), pins[input.schema])
}
const calendar = (slots) =>
  slots.length
    ? (slots[0].starts ?? [slots[0].start]).flatMap((start) =>
        slots[0].lengths.flatMap((n) => calendar(slots.slice(1)).map((s) => [[start, start + n], ...s])),
      )
    : [[]]
const plans = calendar(
  input.outages ?? [
    { start: input.outageStart, lengths: input.outageLengths },
    { starts: input.secondStarts, lengths: input.secondLengths },
  ],
)
const now = performance.now()
const stats = {
  hours: 0,
  calls: 0,
  observations: 0,
  unique: 0,
  attempts: 0,
  reuploads: 0,
  deliveryLosses: 0,
  restarts: 0,
  comparisons: 0,
  minuteDecisions: 0,
  delayed: 0,
  maxOutbox: 0,
  settled: 0,
  withheld: 0,
}
const org = 'org_synthetic'
const sha = (v) => createHash('sha256').update(v).digest('base64url')
const partition = sha('poggle/workspace/v1/' + org)
async function exercise(rate, profile, burst, outages) {
  const index = stats.hours++
  const db = new LocalDB()
  try {
    let meter = new Telemetry(db, org)
    // Store facts by time independently of SQL. An acknowledgement reaches
    // Poggle only when the receiver actually returns the matching digest.
    const recorded = new Map(),
      ack = new Map(),
      store = new Map()
    const missed = new Set()
    const start = base + index * 120 * minute
    const checkpoint = (t, minutes) => {
      const end = Math.floor(t / minute) * minute
      const local = meter.receipts(end, minutes, t)
      const included = ([slot]) => slot >= end - minutes * minute && slot < end
      const central = Array.from(store.values()).filter(included).reverse()
      const report = compareCollection(
        t,
        minutes,
        local,
        { end, rows: central, truncated: false },
        central.length,
      )
      const inputs = Array.from(recorded).filter(included)
      const expected = inputs.filter(([s]) => ack.has(s))
      const sorted = expected.map(([s]) => ack.get(s) - s - minute).sort((a, b) => a - b)
      assert.equal(report.local, inputs.length)
      assert.equal(report.central, central.length)
      assert.equal(report.counts.matched, expected.length)
      assert.equal(report.counts.waiting, inputs.length - central.length)
      assert.equal(report.counts.acknowledging, central.length - expected.length)
      assert.equal(report.counts.unobserved, minutes - inputs.length)
      assert.equal(report.discrepancies, 0)
      assert.equal(report.p95DelayMs, sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null)
      assert.equal(report.maxDelayMs, sorted.at(-1) ?? null)
      assert.equal(
        report.status,
        inputs.length !== expected.length ? 'waiting' : inputs.length ? 'matched' : 'empty',
      )
      stats.comparisons++
      stats.minuteDecisions += minutes
      if (report.outstanding) stats.delayed++
      return report
    }
    for (let n = 0; n < 74; n++) {
      const online = !outages.some(([a, b]) => a <= n && n < b)
      const slot = start + n * minute
      const t = n < 60 ? slot + minute + 1700 : start + (n - 59) * 3600000 + 60 * minute + 1700
      if (n < 60 && (index + 3 * n) % 11 !== 0) {
        const q = profile === 'splitPulse' ? (n % 8 < 3 ? 20 : 8) : n < 28 ? 15 : 7
        const calls = q * rate + (burst <= n && n < burst + input.burstLength ? 51 : 0)
        const channel = ['agent', 'browser', 'mcp', 'product', 'system'][n % 5]
        const sample = {
          operation: 'read',
          channel,
          calls,
          ms: online ? 12 : 1500,
          status: online ? 200 : 503,
          replays: 0,
        }
        meter.record(sample, slot + 1234)
        recorded.set(slot, calls)
        stats.calls += calls
        stats.observations++
      }
      if ((n + index) % 13 === 0) {
        meter = new Telemetry(db, org)
        stats.restarts++
      }
      const summary = await meter.flush(
        {
          async metrics(q) {
            stats.attempts++
            if (!online) throw Error('synthetic outage')
            assert.equal(q.bins[0].calls, recorded.get(q.start))
            assert.equal(q.org, org)
            const payload = JSON.stringify({
              service: 'poggle',
              version: 1,
              window: q.id,
              start: q.start,
              interval: 60000,
              unit: 'ms',
              bounds: [25, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000],
              bins: q.bins,
            })
            const digest = sha(partition + '\n' + payload)
            if (store.has(q.start)) {
              assert.equal(store.get(q.start)[1], digest)
              stats.reuploads++
            } else {
              store.set(q.start, [q.start, digest, t])
              stats.unique++
            }
            // Lose some acknowledgements after durable receipt, not the data.
            if (((q.start - start) / minute + index) % 9 === 0 && !missed.has(q.start)) {
              missed.add(q.start)
              stats.deliveryLosses++
              throw Error('synthetic acknowledgement interruption')
            }
            ack.set(q.start, t)
            return { ok: true, value: { id: q.id, digest } }
          },
        },
        t,
      )
      stats.maxOutbox = Math.max(stats.maxOutbox, summary.pending)
      assert.equal(summary.pending, recorded.size - ack.size)
      if (n < 60) {
        checkpoint(t, 60)
        if (n % 3 === 2) checkpoint(t, 1440)
      } else if (summary.pending === 0) {
        const final = checkpoint(t, 1440)
        assert.equal(final.status, 'matched')
        stats.settled++
        // An offline test copy with one missing retained receipt cannot
        // preserve a clean verdict after the one-minute race allowance.
        const checked = t + 2 * minute
        const end = Math.floor(checked / minute) * minute
        const rows = Array.from(store.values()).slice(1)
        const changed = compareCollection(
          checked,
          1440,
          meter.receipts(end, 1440, checked),
          { end, rows, truncated: false },
          rows.length,
        )
        assert.equal(changed.status, 'review')
        assert.equal(changed.counts.missing, 1)
        stats.withheld++
        break
      }
    }
    assert.equal(ack.size, recorded.size)
  } finally {
    db.db.close()
  }
}
for (const rate of input.rates)
  for (const profile of input.profiles)
    for (const burst of input.burstStarts)
      for (const outages of plans) await exercise(rate, profile, burst, outages)
if (source) assert.equal(stats.hours, input.histories ?? 144)
assert.equal(stats.settled, stats.hours)
assert.equal(stats.withheld, stats.hours)
assert.equal(stats.observations, stats.unique)
assert.equal(stats.reuploads, stats.deliveryLosses)
console.log(
  JSON.stringify({
    synthetic: true,
    calendar: input.schema,
    ...stats,
    elapsedMs: Math.round(performance.now() - now),
  }),
)
