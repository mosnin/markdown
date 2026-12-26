import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { base, fixture, LocalDB } from './database'
import { Telemetry, minute, receiptDigest } from '../src/telemetry'
import { observations, operation, type AccessBinding, type Bin } from '../src/interfaces'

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

test('mixed batches retain operation, outcome and replay multiplicity without inputs', () => {
  const report = observations(
    {
      channel: 'agent',
      name: '',
      items: [
        { op: operation('work.claim'), status: 200, replayed: true },
        { op: operation('work.claim'), status: 409 },
        { op: operation('work.claim'), status: 429 },
        { op: operation('work.step'), status: 503 },
        { op: operation('work.review'), status: 403 },
        { op: operation('verify'), status: 200 },
        { op: operation('provided-private-string'), status: 400 },
      ],
    },
    200,
    123,
  )
  assert.deepEqual(
    report.map((x) => [x.operation, x.calls, x.denied, x.conflicts, x.errors, x.replays, x.ms]),
    [
      ['dispatch', 3, 0, 2, 0, 1, 123],
      ['progress', 1, 0, 0, 1, 0, 123],
      ['review', 1, 1, 0, 0, 0, 123],
      ['verify', 1, 0, 0, 0, 0, 123],
      ['other', 1, 0, 1, 0, 0, 123],
    ],
  )
  assert.equal(operation('maintenance'), 'maintenance')
  assert.equal(operation('workflow.start'), 'workflow')
  assert.equal(operation('library.transfer'), 'library')
  assert.equal(operation('receipt'), 'proof')
  assert.equal(
    observations({ name: 'grants', channel: 'browser', items: [{ op: 'read', status: 200 }] }, 403, 4)[0]!
      .denied,
    1,
  )
})
test('only committed outcomes count, even on idempotent repeats. Zero usage is distinct from absent usage.', async () => {
  const { db, suite, send, owner, reviewer, worker, task, leases, submit, project } = fixture()
  const meter = new Telemetry(db, owner.org)
  suite()
  const id = task({ suite: 'quality' })
  const lease = leases(id)[0]
  assert.equal(meter.live(base).active, 1)
  const shared = { task: id, session: lease.session, progress: 'Inspected a sample' }
  send(worker, 'work.step', {
    ...shared,
    action: 'checkpoint',
    next: 'Compare to original',
    usage: { tokens: 80, cents: 4 },
  })
  // This request accounts usage before grading. A failure must roll it back.
  assert.throws(() =>
    send(worker, 'work.step', { ...shared, action: 'submit', usage: { tokens: 500, cents: 7 } }),
  )
  assert.deepEqual(meter.live(base).used, { tokens: 80, cents: 4 })
  const input = {
    ...shared,
    action: 'submit',
    artifact: { output: 'verified' },
    usage: { tokens: 120, cents: 6 },
  }
  const result = send(worker, 'work.step', input, 'meter.once')
  assert.deepEqual(send(worker, 'work.step', input, 'meter.once'), result)
  const review = {
    task: id,
    expected: result.version,
    decision: 'accept',
    reason: 'Inspected exact output',
    run: result.run,
  }
  assert.throws(() => send(owner, 'work.review', review))
  assert.equal(meter.live(base).review, 1)
  send(reviewer, 'work.review', review)
  const other = task({ suite: 'quality' })
  submit(leases(other)[0], 'rejected')
  const third = task({ suite: 'quality' })
  const last = leases(third)[0]
  send(worker, 'work.step', {
    ...input,
    task: third,
    session: last.session,
    usage: { tokens: 0, cents: 0 },
  })
  const { signals, ...live } = meter.live(base)
  assert.deepEqual(live.used, { tokens: 120, cents: 6 })
  assert.equal(live.review, 1)
  assert.equal(live.blocked, 1)
  assert.equal(live.active, 0)
  assert.deepEqual(signals, {
    planned: 3,
    claims: 3,
    passed: 2,
    failed: 1,
    reviewEntries: 2,
    blocks: 1,
    reviewAccepted: 1,
    submissions: 3,
    missingUsage: 1,
    tokens: 120,
    cents: 6,
  })
  assert.equal(meter.status().pending, 1)
  let tries = 0
  const sink: Pick<AccessBinding, 'metrics'> = {
    async metrics(frame) {
      const { org, id, start, bins, signals: totals } = frame
      assert.deepEqual(totals, signals)
      assert.deepEqual(bins, [])
      assert.equal(JSON.stringify(frame).includes(project), false)
      const digest = receiptDigest(org, id, start, bins, tries++ ? totals : { ...totals, claims: 4 })
      return { ok: true, value: { id, digest } }
    },
  }
  assert.equal((await meter.flush(sink as AccessBinding, base + minute)).pending, 1)
  assert.equal((await meter.flush(sink as AccessBinding, base + minute + 5000)).pending, 0)
  assert.equal(tries, 2)
  assert.deepEqual(meter.live(base).signals, {})
})

test('a legacy minute remains byte-compatible while the next minute freezes facts durably', async () => {
  const { db, owner, task, tick } = fixture()
  const first = new Telemetry(db, owner.org)
  first.record({ channel: 'agent', calls: 1, operation: 'read', status: 200, ms: 6, replays: 0 }, base)
  task()
  // v1 queues existed before the enrollment trigger. No marker means v1.
  db.query('DELETE FROM metric_snapshots WHERE start=?', base)
  tick(minute)
  task()
  const frames: Parameters<AccessBinding['metrics']>[0][] = []
  const sink: Pick<AccessBinding, 'metrics'> = {
    async metrics(frame) {
      frames.push(frame)
      const { org, id, start, bins, signals } = frame
      if (frames.length === 2) throw Error('Network interrupted after storing the aggregate')
      return { ok: true, value: { id, digest: receiptDigest(org, id, start, bins, signals) } }
    },
  }
  assert.equal((await first.flush(sink as AccessBinding, base + 2 * minute)).pending, 1)
  assert.equal(frames[0]!.signals, undefined)
  assert.deepEqual(frames[1]!.signals, { planned: 1 })
  assert.equal(db.query('SELECT frozen FROM metric_snapshots')[0]!.frozen, '{"planned":1}')
  const resumed = new Telemetry(db, owner.org)
  assert.equal((await resumed.flush(sink as AccessBinding, base + 2 * minute + 5000)).pending, 0)
  assert.deepEqual(frames[1], frames[2])
  assert.equal(db.query('SELECT start FROM metric_snapshots').length, 0)
})
