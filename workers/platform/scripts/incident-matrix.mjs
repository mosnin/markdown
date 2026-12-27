// Local only. Generate hourly traffic, use an independent rolling-window
// oracle and compare the same history with both the SQL engine and UI replay.
// Optional Systems Pro packets provide the calendar, never user records.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { LocalDB, person, base } from '../test/database.ts'
import { Engine } from '../src/engine.ts'
import { interval, replayRule } from '../shared/objectives.ts'

const packets = {
  'systems.route.protocol.v1': 'd287ac567f32a8d7232fccd1e302a83498eed2e8bea52e3f351e03f60d822a61',
  'systems.route.challenge.v1': '8b6ce8501f40248c90f32d534a2f7817608cd259ab509a55515dc14f1a12ab11',
}
const material = process.argv[2] ? readFileSync(process.argv[2]) : null
const input = material
  ? JSON.parse(material)
  : {
      schema: 'local',
      rates: [8, 12],
      profiles: ['stepDown', 'splitPulse'],
      burstStarts: [4, 30],
      burstLength: 6,
      outages: [
        { start: 10, lengths: [1, 3] },
        { start: 23, lengths: [2, 4] },
        { start: 40, lengths: [3, 7] },
      ],
    }
const sha256 = material ? createHash('sha256').update(material).digest('hex') : null
if (material) assert.equal(sha256, packets[input.schema], 'Unexpected Systems Pro calendar version')
function choices(slots) {
  if (!slots.length) return [[]]
  const [first, ...later] = slots
  return (first.starts ?? [first.start]).flatMap((begin) =>
    first.lengths.flatMap((n) => choices(later).map((rest) => [[begin, begin + n], ...rest])),
  )
}
const sets = choices(
  input.outages ?? [
    { start: input.outageStart, lengths: input.outageLengths },
    { starts: input.secondStarts, lengths: input.secondLengths },
  ],
)
const histories = []
for (const rate of input.rates)
  for (const profile of input.profiles)
    for (const burst of input.burstStarts)
      for (const outages of sets) histories.push({ rate, profile, burst, outages })
if (material) assert.equal(histories.length, input.histories ?? 144)

const channels = ['browser', 'agent', 'product', 'mcp', 'system']
const types = ['errors', 'denied', 'slow']
const patterns = ['complete', 'gap', 'thin', 'flaky']
const metrics = {},
  actor = person(),
  ms = () => Math.round(performance.now() - began)
let hours = 0,
  unique = 0,
  observed = 0,
  retried = 0,
  reopened = 0,
  restarts = 0,
  queries = 0,
  calls = 0,
  periods = 0,
  decisions = 0
const began = performance.now()
// Three independent service measures on identical known traffic. Missing
// samples and a low denominator are deliberately different phenomena.
function fixture(h, index, pattern, channel) {
  return Array.from({ length: 60 }, (_, i) => {
    const outage = h.outages.find(([a, b]) => i >= a && i < b)
    const pulse = i === h.burst || i === h.burst + input.burstLength - 1
    const low = pattern === 'thin' && (i % 8 === 2 || i === h.outages[0][0])
    const gap =
      (pattern === 'gap' && (i === h.outages[0][0] || i === h.outages.at(-1)[1])) ||
      (pattern === 'flaky' && ((index * 7 + i * 5) % 13 < 2 || i % 19 === 4))
    const profile = h.profile === 'splitPulse' ? (i % 8 < 3 ? 20 : 8) : i < 28 ? 15 : 7
    const total = low ? 12 : profile * h.rate + (i >= h.burst && i < h.burst + input.burstLength ? 51 : 0)
    const denied = outage || pulse ? Math.ceil(total / 8) : Math.floor(total / 80)
    const conflicts = Math.floor(total / 50)
    const valid = total - denied - conflicts
    const errors = outage || pulse ? Math.ceil(valid / 8) : Math.floor(valid / 100)
    const slow = outage || pulse ? Math.ceil(total / 6) : Math.floor(total / 20)
    const start = base + i * interval
    const expectations = [
      [errors, valid, 0.01],
      [denied, total, 0.1],
      [slow, total, 0.05],
    ].map(([n, d, x]) => (!gap && d >= 20 ? (n > Math.floor(d * x) ? 1 : 0) : -1))
    const noisy = {
      calls: 50000,
      denied: 0,
      errors: 50000,
      conflicts: 0,
      histogram: [0, 0, 0, 0, 0, 0, 0, 0, 0, 50000],
    }
    const bins = [
      {
        operation: 'work',
        channel,
        calls: total,
        denied,
        conflicts,
        errors,
        histogram: [0, 0, 0, 0, 0, total - slow, slow, 0, 0, 0],
      },
      { ...noisy, operation: 'monitor', channel },
      { ...noisy, operation: 'work', channel: channel === 'agent' ? 'mcp' : 'agent' },
    ]
    return { start, gap, outage, expectations, bins, total }
  })
}
const results = (n, p) =>
  (metrics[n + '-' + p] ??= {
    consecutive: n,
    pattern: p,
    outages: 0,
    detected: 0,
    startDelay: 0,
    transient: 0,
    opened: 0,
    recovered: 0,
    activeAtEnd: 0,
  })
const oracle = (rows, k, n) => {
  const states = rows.map((r) => r.expectations[k])
  const run = (i, bit, len) => i + 1 >= len && states.slice(i + 1 - len, i + 1).every((b) => b === bit)
  let live = false
  return rows.map((r, i) => {
    if (r.gap) return { live, action: 'none' }
    const action = live
      ? run(i, 0, 2)
        ? 'recover'
        : states[i] === 1
          ? 'repeat'
          : 'none'
      : run(i, 1, n)
        ? 'open'
        : 'none'
    if (action === 'open') live = true
    if (action === 'recover') live = false
    return { live, action }
  })
}
function exercise(h, index, pattern, n, rows, channel) {
  const db = new LocalDB()
  let engine = new Engine(db, actor.org)
  const rules = types.map((kind, k) => ({
    kind,
    limit: [100, 1000, 500][k],
    channel,
    minimum: 20,
    sustained: n,
    recovery: 2,
    ...(k === 2 ? { deadline: 1000 } : {}),
  }))
  const references = rules.map((_, k) => oracle(rows, k, n))
  const series = rows
    .filter((r) => !r.gap)
    .map(({ start, bins }) => ({ name: String(start), objectives: bins }))
  const tally = results(n, pattern)
  for (const [k, rule] of rules.entries()) {
    engine.execute(
      actor,
      {
        op: 'objective.save',
        input: { action: 'save', expected: 0, rule },
        key: 'set_' + rule.kind + '_rule',
      },
      base,
    )
    const preview = replayRule(rule, series, base + 60 * interval)
    const expected = references[k]
    const opens = expected.filter((e) => e.action === 'open').length
    const recoveries = expected.filter((e) => e.action === 'recover').length
    assert.equal(preview.opens, opens)
    assert.equal(preview.recoveries, recoveries)
    periods += expected.length
    tally.opened += opens
    tally.recovered += recoveries
    tally.activeAtEnd += Number(expected.at(-1).live)
    for (const [start, end] of h.outages) {
      tally.outages++
      const first = expected.slice(start, end).findIndex((e) => e.live)
      if (first !== -1) {
        tally.detected++
        tally.startDelay += first + 1
      }
    }
    for (const [i, r] of preview.results.entries()) {
      assert.equal(r.change, expected[i].action)
      if (r.change === 'open' && !rows[i].outage) tally.transient++
      const code = r.sample?.state === 'clear' ? 0 : r.sample?.state === 'breach' ? 1 : -1
      assert.equal(code, rows[i].expectations[k])
    }
  }
  for (const [i, row] of rows.entries()) {
    if (i === 28) {
      engine = new Engine(db, actor.org)
      restarts++
    }
    if (row.gap) continue
    const { start, bins } = row
    const events = engine.inspectWindow(start, bins, {}, start + interval)
    calls += row.total
    unique++
    decisions += rules.length
    const expected = references.map((x) => x[i].action).filter((t) => t === 'open' || t === 'recover')
    assert.equal(events.length, expected.length)
    observed += events.length
    if ((i + index) % 5 === 0 || expected.length) {
      // Retry the same immutable frame, then send one older frame out of order.
      reopened += engine.inspectWindow(start, bins, {}, start + interval + 1).length
      retried++
      if (i > 1 && !rows[i - 2].gap) {
        reopened += engine.inspectWindow(
          start - 2 * interval,
          rows[i - 2].bins,
          {},
          start + interval + 2,
        ).length
        retried++
      }
    }
  }
  for (const [k, { kind }] of rules.entries()) {
    const ledger = db.query('SELECT opened,ended FROM incidents WHERE kind=? ORDER BY seq', kind)
    const times = (what) =>
      references[k].flatMap((v, i) => (v.action === what ? [base + (i + 1) * interval] : []))
    assert.deepEqual(
      ledger.map((r) => r.opened),
      times('open'),
    )
    assert.deepEqual(
      ledger.flatMap((r) => (r.ended ? [r.ended] : [])),
      times('recover'),
    )
  }
  queries += db.statements
  db.db.close()
  hours++
}
for (const [index, h] of histories.entries()) {
  const channel = channels[index % channels.length]
  for (const pattern of patterns) {
    const rows = fixture(h, index, pattern, channel)
    for (const n of [1, 2, 3, 5]) exercise(h, index, pattern, n, rows, channel)
  }
  if ((index + 1) % 16 === 0) console.error(index + 1, 'of', histories.length, 'histories', ms(), 'ms')
}
assert.equal(reopened, 0)
const report = Object.values(metrics).map(({ startDelay, ...r }) => ({
  ...r,
  meanDetectionMinutes: r.detected ? +(startDelay / r.detected).toFixed(2) : null,
}))
assert.equal(
  observed,
  report.reduce((n, m) => n + m.opened + m.recovered, 0),
)
assert.ok(report.find((r) => r.pattern === 'complete' && r.consecutive === 2).transient === 0)
console.log(
  JSON.stringify(
    {
      schema: input.schema,
      sha256,
      histories: histories.length,
      hours,
      unique,
      syntheticCalls: calls,
      observed,
      retried,
      duplicateTransitions: reopened,
      restarts,
      queries,
      decisions,
      previewChecks: periods,
      elapsedMs: ms(),
      tokens: 0,
      report,
    },
    null,
    2,
  ),
)
