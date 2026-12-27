import { test } from 'node:test'
import assert from 'node:assert/strict'
import { base, fixture, LocalDB, person, agent } from './database'
import { Engine } from '../src/engine'
import { receiptDigest, Telemetry } from '../src/telemetry'
import { operation, type AccessBinding } from '../src/interfaces'
import { monitorAudience } from '../src/incident-schema'
import {
  defaults,
  kinds,
  interval as m,
  objectives,
  replayRule,
  windowReading,
  type Bucket,
  type Rule,
  type Incidents,
} from '../shared/objectives'
import type { Principal } from '../src/model'

function host() {
  const owner = person(),
    admin = { ...person('peer'), role: 'admin' as const }
  const db = new LocalDB(),
    engine = new Engine(db, owner.org)
  let seq = 0
  const write = (op: string, input: any, at = base, actor: Principal = owner, key = 'operator_' + ++seq) =>
    engine.execute(actor, { op, input, key }, at)
  const view = (input = {}, at = base) =>
    engine.execute(owner, { op: 'incidents', input }, at).data as Incidents
  const save = (rule: Rule, expected = 0, at = base) =>
    write('objective.save', { action: 'save', rule, expected }, at).data
  const see = (i: number, bins: Bucket[], facts: Record<string, number> = {}) =>
    engine.inspectWindow(base + i * m, bins, facts, base + (i + 1) * m)
  return { owner, admin, db, engine, write, save, view, see }
}
const traffic = (errors: number, calls = 100, channel = 'mcp', late = 0): Bucket => ({
  channel,
  calls,
  errors,
  denied: 0,
  conflicts: 0,
  histogram: [0, 0, 0, 0, 0, calls - late, late, 0, 0, 0],
})
test('rate conditions respect exact boundaries, denominator, channel, sample quality and consecutive complete UTC minutes', () => {
  const { engine, save, see, view, write, owner } = host()
  const rule = { ...defaults('errors'), channel: 'mcp' as const }
  assert.equal(save(rule).since, base)
  assert.throws(() => engine.inspectWindow(base, [], {}, base + m - 1), { code: 'window_open' })
  assert.equal(windowReading(rule, base, [{ ...traffic(1), denied: 1, conflicts: 4 }], {}).state, 'breach')
  assert.equal(windowReading(rule, base, [traffic(1)], {}).state, 'clear')
  assert.equal(windowReading(defaults('slow'), base, [traffic(0, 100, 'agent', 5)], {}).state, 'clear')
  assert.equal(windowReading(defaults('slow'), base, [traffic(0, 100, 'agent', 6)], {}).state, 'breach')
  assert.equal(windowReading(defaults('denied'), base, [{ ...traffic(0), denied: 11 }], {}).state, 'breach')
  see(0, [traffic(100, 100, 'agent'), { ...traffic(100), operation: 'monitor' }])
  assert.equal(view().rules[0]?.track?.last.state, 'insufficient')
  see(1, [traffic(2)])
  see(2, [traffic(3, 10)])
  see(3, [traffic(3)])
  see(5, [traffic(5)])
  assert.deepEqual(view().open, [])
  assert.equal(see(6, [traffic(7)]).length, 1)
  const opened = view().open[0]!
  assert.equal(opened.opened, base + 7 * m)
  assert.equal(opened.first.n, 7)
  assert.equal(opened.revision, 1)
  assert.equal(see(6, [traffic(7)]).length, 0)
  assert.equal(see(5, [traffic(100)]).length, 0)
  assert.deepEqual(view().open, [opened])
  const ack = { action: 'acknowledge', id: opened.id, expected: 1 }
  const key = 'receipt_ack'
  write('incident.answer', ack, base + 7 * m, owner, key)
  assert.equal(write('incident.answer', ack, base + 7 * m, owner, key).replayed, true)
  assert.throws(() => write('incident.answer', ack, base + 7 * m), { code: 'conflict' })
  assert.throws(
    () => write('incident.answer', { action: 'resolve', id: opened.id, expected: 2, reason: 'confirmed' }),
    { code: 'automatic_recovery' },
  )
  see(7, [traffic(17)])
  see(8, [traffic(0)])
  see(10, [traffic(0)])
  see(11, [])
  see(12, [traffic(0)])
  assert.equal(view().open[0]?.peak.n, 17)
  assert.equal(view().open[0]?.breaches, 2)
  assert.equal(see(13, [traffic(1)]).length, 1)
  const r = view()
  assert.equal(r.open.length, 0)
  assert.equal(r.history[0]?.ending, 'recovered')
  assert.equal(r.history[0]?.acknowledger, owner.actor)
  assert.equal(r.history[0]?.final?.at, base + 14 * m)
  assert.equal(r.history[0]?.final?.n, 1)
})
test('a manager can inspect an incident without projecting any of its data to employees, project feeds or agents', () => {
  const { save, see, owner, admin, engine, write, db, view } = host()
  for (const bad of [
    { ...defaults('errors'), limit: 10000 },
    { ...defaults('slow'), deadline: 175 },
    { ...defaults('reviews'), sustained: 2 },
    { kind: 'errors', limit: 10 },
    { kind: 'unknown', limit: 1, url: 'private' },
    { kind: 'not-a-signal', limit: 1 },
  ])
    assert.throws(() => save(bad as Rule), { code: 'invalid_input' })
  const rule = defaults('mismatch')
  for (const actor of [person('peer'), agent('outside', 'prj_a'), { ...owner, browser: false }]) {
    assert.throws(() => write('objective.save', { action: 'save', rule, expected: 0 }, base, actor), {
      status: 403,
    })
    assert.throws(() => engine.execute(actor, { op: 'incidents' }, base), { code: 'manager_required' })
  }
  assert.throws(() => engine.execute({ ...owner, actor: monitorAudience }, { op: 'events' }, base), {
    status: 403,
  })
  save(rule)
  assert.throws(() => save(rule), { code: 'conflict' })
  see(0, [], { mismatch: 1 })
  const one = view().open[0]!
  const events = (a: Principal, input = {}) =>
    engine.execute(a, { op: 'events', input }, base + m).data.items
  assert.equal(events(owner).length, 2)
  assert.equal(events(admin)[0].kind, 'incident.opened')
  assert.deepEqual(events(person('peer')), [])
  assert.deepEqual(events(agent('bot', 'prj_a')), [])
  assert.deepEqual(events(admin, { project: 'prj_a' }), [])
  assert.deepEqual(db.query('SELECT * FROM activity_bins'), [])
  assert.throws(
    () => write('incident.answer', { action: 'resolve', id: one.id, expected: 1, reason: 'review' }),
    { code: 'acknowledge_first' },
  )
  assert.throws(() => save(rule, 1), { code: 'incident_open' })
  write(
    'incident.answer',
    { action: 'acknowledge', id: one.id, expected: 1 },
    base + 2 * m,
    admin,
    'peer_acknowledge',
  )
  assert.throws(
    () =>
      engine.execute(
        { ...admin, role: 'member' },
        { op: 'receipt', input: { key: 'peer_acknowledge' } },
        base + 2 * m,
      ),
    { code: 'not_found' },
  )
  see(2, [], { mismatch: 9 })
  see(3, [], { matched: 80 })
  assert.throws(
    () => write('incident.answer', { action: 'resolve', id: one.id, expected: 2, reason: 'review' }),
    { code: 'conflict' },
  )
  assert.equal(view().open[0]?.version, 3)
  write(
    'incident.answer',
    { action: 'resolve', id: one.id, expected: 3, reason: 'corrected' },
    base + 5 * m,
  )
  const closed = view({ id: one.id }).focus!
  assert.equal(closed.reason, 'corrected')
  assert.equal(closed.ending, 'resolved')
  assert.equal(closed.acknowledger, admin.actor)
  assert.equal(closed.closer, owner.actor)
  assert.equal(closed.peak.n, 9)
  see(2, [], { mismatch: 9 })
  assert.equal(view().open.length, 0)
  see(5, [], { mismatch: 11 })
  assert.notEqual(view().open[0]?.id, one.id)
  assert.equal(operation('objective.save'), 'monitor')
  assert.equal(operation('incident.answer'), 'monitor')
  assert.equal(operation('incidents'), 'monitor')
})

test('a lost Admetos acknowledgement, restarts and stale retries cannot reopen a resolved incident', async () => {
  const { engine, db, owner, save, view, write } = host()
  const org = owner.org
  const report = new Telemetry(db, org)
  // A rule enabled mid-minute covers only later, whole windows.
  const result = save(defaults('failed'), 0, base + 31000)
  assert.equal(result.since, base + m)
  const record = (i: number, n: number) =>
    db.query("INSERT INTO metric_signals VALUES(?,'failed',?)", base + i * m, n)
  record(0, 12)
  record(1, 5)
  const packets: any[] = []
  let offline = true
  const service = {
    async metrics(frame: any) {
      packets.push(frame)
      const { id, org, start, bins, signals } = frame
      if (offline && start === base + m) throw Error('ack missing')
      return { ok: true, value: { id, digest: receiptDigest(org, id, start, bins, signals) } }
    },
  } as AccessBinding
  const start = base + 2 * m
  await report.flush(service, start, (at, bins, facts) => engine.inspectWindow(at, bins, facts, start))
  const one = view().open[0]!
  assert.equal(one.peak.n, 5)
  assert.equal(report.status().attempts, 1)
  write('incident.answer', { id: one.id, expected: 1, action: 'acknowledge' }, start + 1)
  write('incident.answer', { id: one.id, expected: 2, action: 'resolve', reason: 'review' }, start + 2)
  offline = false
  const reboot = new Engine(db, org)
  const fresh = new Telemetry(db, org)
  const retry = start + m
  await fresh.flush(service, retry, (at, bins, facts) => reboot.inspectWindow(at, bins, facts, retry))
  assert.deepEqual(packets[1], packets[2])
  assert.equal(packets.length, 4)
  assert.deepEqual(packets[3].signals, {
    incidentsOpened: 1,
    incidentsAcknowledged: 1,
    incidentsResolved: 1,
  })
  assert.ok(!JSON.stringify(packets).includes(one.id))
  assert.ok(!JSON.stringify(packets).includes(owner.actor))
  assert.equal(view().open.length, 0)
  assert.equal(view().history.length, 1)
  assert.equal(fresh.status().pending, 0)
})
test('disabling a rule requires the current incident, preserves the ending and advances its revision', () => {
  const { save, see, view, write, engine } = host()
  const rule = defaults('expired')
  save(rule)
  const stop = (incident: unknown = null) =>
    write('objective.save', { action: 'disable', kind: rule.kind, expected: 1, incident }, base + 4 * m)
  see(0, [], { expired: 4 })
  const a = view().open[0]!
  assert.throws(() => stop(), { code: 'incident_changed' })
  see(1, [], { expired: 3 })
  assert.throws(() => stop({ id: a.id, expected: 1 }), { code: 'incident_changed' })
  assert.equal(stop({ id: a.id, expected: 2 }).data.version, 2)
  see(4, [], { expired: 7 })
  assert.equal(view().open.length, 0)
  assert.equal(view().history[0]?.ending, 'disabled')
  assert.equal(view().history[0]?.final, null)
  save(rule, 2, base + 6 * m)
  see(5, [], { expired: 7 })
  assert.equal(view().open.length, 0)
  for (let i = 6; i <= 10; i++) {
    see(i, [], { expired: 3 })
    const r = view().open[0]!
    assert.equal(r.revision, 3)
    if (i === 10) break
    write('incident.answer', { id: r.id, action: 'acknowledge', expected: 1 }, base + (i + 1) * m)
    write(
      'incident.answer',
      { id: r.id, action: 'resolve', reason: 'review', expected: 2 },
      base + (i + 1) * m + 1,
    )
  }
  const page = view({ limit: 2 })
  const next = view({ before: page.cursor, limit: 3 })
  assert.equal(next.cursor, undefined)
  assert.deepEqual(
    [...page.history, ...next.history].map((i) => i.seq),
    [5, 4, 3, 2, 1],
  )
  engine.maintain(base + 91 * 86400000)
  assert.equal(view().history.length, 0)
  assert.equal(view().open.length, 1)
})
test('a waiting reviewer or unconfirmed receipt has an alarm even with no dashboard traffic', () => {
  const f = fixture()
  const job = f.task()
  const [lease] = f.leases(job)
  assert.equal(f.submit(lease).state, 'review')
  const oldest = f.db.query('SELECT updated FROM tasks WHERE id=?', job)[0]!.updated
  const before = oldest + 100
  const inspect = () => f.engine.execute(f.owner, { op: 'incidents' }, before + 20 * m).data as Incidents
  for (const kind of ['reviews', 'lag'] as const)
    f.engine.execute(
      f.owner,
      {
        op: 'objective.save',
        key: 'monitor_' + kind,
        input: { action: 'save', expected: 0, rule: { kind, limit: kind === 'lag' ? 3 : 10 } },
      },
      before,
    )
  assert.equal(f.engine.nextExpiry(), base + 4 * m)
  assert.equal(f.engine.inspectGauges(base + 4 * m - 1).changes.length, 0)
  const changed = f.engine.inspectGauges(base + 4 * m)
  assert.equal(changed.due, oldest + 10 * m)
  assert.equal(changed.changes.length, 1)
  assert.equal(inspect().open[0]?.kind, 'lag')
  f.db.query("UPDATE metric_queue SET receipt='yes',delivered=? WHERE start=?", base + 4 * m, base)
  assert.equal(f.engine.inspectGauges(base + 4 * m + 1).changes.length, 1)
  assert.equal(inspect().history[0]?.ending, 'recovered')
  // The transition itself is a new, unacknowledged minute. It also has a deadline.
  assert.equal(f.engine.nextExpiry(), base + 8 * m)
  assert.equal(f.engine.inspectGauges(base + 8 * m).changes.length, 1)
  assert.equal(f.engine.inspectGauges(oldest + 10 * m - 1).changes.length, 0)
  assert.equal(f.engine.inspectGauges(oldest + 10 * m).changes.length, 1)
  assert.equal(inspect().open.find((r) => r.kind === 'reviews')?.first.n, 10)
  const task = f.db.query('SELECT result,version FROM tasks WHERE id=?', job)[0]!
  f.engine.execute(
    f.reviewer,
    {
      op: 'work.review',
      key: 'independent_review',
      input: {
        task: job,
        run: task.result,
        expected: task.version,
        decision: 'accept',
        reason: 'Reproduced the result',
      },
    },
    oldest + 10 * m + 50,
  )
  f.engine.inspectGauges(oldest + 11 * m)
  assert.equal(inspect().history[0]?.kind, 'reviews')
  assert.equal(inspect().history[0]?.final?.n, 0)
})
test('daily gauges count reservations, never take an unset limit for recovery and wake at UTC rollover', () => {
  const { engine, save, write, db, view } = host()
  save(defaults('tokens'))
  assert.equal(view().rules[0]?.track?.last.state, 'unset')
  const policy = (dailyTokens: number, expected: number) =>
    write('policy.save', { expected, values: { dailyTokens } }, base + 10 * m + expected)
  policy(1000, 0)
  db.query("INSERT INTO usage VALUES('2026-12-24',780,0)")
  db.query("UPDATE reservations_live SET tokens=20 WHERE scope=''")
  assert.equal(engine.inspectGauges(base + 11 * m).due, Date.UTC(2026, 11, 25))
  assert.equal(view().open[0]?.first.n, 800)
  policy(0, 1)
  assert.equal(engine.inspectGauges(base + 12 * m).changes.length, 0)
  assert.equal(view().open[0]?.ending, null)
  policy(1000, 2)
  assert.equal(engine.inspectGauges(base + 13 * m).changes.length, 0)
  assert.equal(engine.inspectGauges(Date.UTC(2026, 11, 25)).changes.length, 1)
  assert.equal(view().history[0]?.final?.n, 20)
  assert.equal(engine.inspectGauges(Date.UTC(2026, 11, 25) + 1).due, null)
})
test('preview and detector agree over holes, insufficient traffic and exact latency edges', () => {
  const { see, save, view } = host()
  const rule = defaults('slow')
  save(rule)
  const series = []
  const trace = [6, 6, 5, 5, null, 9, null, 6, 9, 3, 1, 2, 8, 7, 0]
  for (const [i, n] of trace.entries()) {
    if (n == null) continue
    const bins = [traffic(0, i === 10 ? 4 : 100, 'agent', n)]
    see(i, bins)
    series.push({ name: String(base + i * m), objectives: bins })
  }
  const replay = replayRule(rule, series, base + trace.length * m)
  const { open, history } = view()
  assert.equal(replay.measured, 12)
  assert.deepEqual(replay.coverage, {
    eligible: 8,
    possible: 59,
    longest: 4,
    small: 1,
    silent: 0,
    missing: 47,
  })
  const opposite = replayRule({ ...rule, channel: 'browser' }, series, base + trace.length * m)
  assert.deepEqual(opposite.coverage, {
    eligible: 0,
    possible: 59,
    longest: 0,
    small: 0,
    silent: 13,
    missing: 47,
  })
  assert.equal(replayRule({ ...rule, sustained: 5 }, series, base + trace.length * m).coverage.eligible, 0)
  assert.equal(replay.opens, open.length + history.length)
  assert.equal(replay.recoveries, history.length)
  assert.equal(replay.opens, 2)
  assert.equal(replay.recoveries, 1)
  assert.equal(replay.results.length, 60)
  assert.equal(
    replayRule(
      rule,
      series.map(({ name }) => ({ name })),
      base + trace.length * m,
    ).measured,
    0,
  )
  for (const kind of kinds) {
    const rule = defaults(kind)
    assert.equal(host().save(rule).version, 1)
    assert.ok(objectives[kind].title)
  }
})
