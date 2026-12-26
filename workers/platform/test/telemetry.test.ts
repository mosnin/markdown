import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { base, LocalDB } from './database'
import { Telemetry, minute, receiptDigest } from '../src/telemetry'
import type { AccessBinding, Bin } from '../src/interfaces'

const org = 'org_private'
test('a missing, mismatched or wrong-window receipt never clears the telemetry outbox', async () => {
  const db = new LocalDB()
  let t = new Telemetry(db, org)
  const basic = { operation: 'read', channel: 'agent', status: 200, calls: 1, replays: 0, ms: 2 } as const
  const start = t.record({ ...basic }, base) - minute
  t.record({ ...basic, status: 401 }, base + 1)
  t.record(
    { ...basic, operation: 'dispatch', calls: 4, errors: 1, denied: 1, conflicts: 1, replays: 1, ms: 51 },
    base + 2,
  )
  const frames: Array<{ id: string; org: string; start: number; bins: Bin[] }> = []
  const sink: Pick<AccessBinding, 'metrics'> = {
    async metrics(frame) {
      frames.push(frame)
      if (frames.length === 1) throw new Error('interrupted')
      const { id, org, start, bins } = frame
      const digest = receiptDigest(org, id, start, bins)
      if (frames.length === 2) return { ok: true, value: { id, digest: 'wrong' } }
      if (frames.length === 3) return { ok: true, value: { id: 'other', digest } }
      return { ok: true, value: { id, digest } }
    },
  }
  await t.flush(sink as AccessBinding, start + minute - 1)
  assert.equal(frames.length, 0)
  for (let i = 0; i < 3; i++) {
    const due = t.status().next
    assert.ok(due != null)
    const report = await t.flush(sink as AccessBinding, due)
    assert.equal(report.pending, 1)
    assert.equal(report.lastDelivery, null)
    assert.equal(report.next, due + (5000 << i))
    assert.equal(db.query('SELECT * FROM metric_bins').length, 2)
    t = new Telemetry(db, org)
  }
  const report = await t.flush(sink as AccessBinding, t.status().next!)
  assert.equal(report.pending, 0)
  assert.equal(report.lastDigest?.length, 43)
  assert.equal(db.query('SELECT * FROM metric_bins').length, 0)
  for (const f of frames) assert.deepEqual(f, frames[0])
  const [dispatch, read] = frames[0]!.bins
  assert.equal(dispatch!.calls, 4)
  assert.equal(dispatch!.peak, 51)
  assert.equal(dispatch!.elapsed, 204)
  assert.equal(dispatch!.histogram[2], 4)
  assert.equal(read!.denied, 1)
  assert.equal(read!.calls, 2)
  await t.flush(sink as AccessBinding, base + 8 * 86400000)
  assert.equal(t.status().lastDigest, null)
})

test('the sender digest matches the published Admetos aggregate encoding', () => {
  const bins: Bin[] = [
    {
      channel: 'mcp',
      operation: 'plan',
      calls: 10,
      denied: 1,
      conflicts: 2,
      errors: 1,
      replays: 1,
      elapsed: 750,
      peak: 200,
      histogram: [4, 1, 4, 1, 0, 0, 0, 0, 0, 0],
    },
  ]
  const hash = (v: string) => createHash('sha256').update(v).digest('base64url')
  const expected = hash(
    hash('poggle/workspace/v1/' + org) +
      '\n' +
      JSON.stringify({
        service: 'poggle',
        version: 1,
        window: 'a'.repeat(32),
        start: base,
        interval: 60000,
        unit: 'ms',
        bounds: [25, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000],
        bins,
      }),
  )
  const shuffled = [Object.assign({ calls: 10, extra: 'exclude' }, bins[0]!)]
  assert.equal(receiptDigest(org, 'a'.repeat(32), base, shuffled), expected)
})
