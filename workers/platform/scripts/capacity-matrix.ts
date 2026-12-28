// All inputs here are synthetic. The enumerator assigns individual minutes
// in definition order. It shares no search, interval or pruning code.
import { strict as assert } from 'node:assert'
import { type Calendar, type Pool, type Phase, forecast } from '../shared/calendar'
import { fixture } from '../test/database'
const initialSeed = process.argv.includes('--validation') ? 1701841 : 1271009
let seed = initialSeed
function n(max: number) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return Math.floor((seed / 4294967296) * max)
}
const reference = process.argv.includes('--structures')
const small = process.argv.includes('--small')
const trials = small ? 512 : reference ? 4096 : process.argv.includes('--validation') ? 1048576 : 262144
let probes = 0,
  known = 0,
  unknown = 0,
  possible = 0,
  tried = 0,
  missed = 0,
  busiest = 0,
  maxWork = 0,
  exact = 0
function minutes(m: Calendar) {
  return m.pools.map((p) =>
    Array.from(
      { length: m.withinMinutes },
      (_, t) => p.shifts.find((s) => s.start <= t && t < s.end)?.available ?? p.limit,
    ),
  )
}
function exactByMinute(m: Calendar) {
  const left = minutes(m),
    done: number[] = []
  let count = 0
  function visit(i: number): boolean {
    if (i === m.phases.length) return true
    const p = m.phases[i]
    start: for (let t = p.ready; t + p.duration <= p.due; t++) {
      count++
      if (p.after.some((j) => done[j] > t)) continue
      for (const k of p.needs) for (let u = t; u < t + p.duration; u++) if (!left[k][u]) continue start
      done[i] = t + p.duration
      for (const k of p.needs) for (let u = t; u < done[i]; u++) left[k][u]--
      if (visit(i + 1)) return true
      for (const k of p.needs) for (let u = t; u < done[i]; u++) left[k][u]++
    }
    return false
  }
  const fit = visit(0)
  maxWork = Math.max(maxWork, count)
  tried += count
  return fit
}
function crossCheck(m: Calendar, starts: number[]) {
  const left = minutes(m)
  for (const [i, p] of m.phases.entries()) {
    const s = starts[i]
    assert.ok(Number.isInteger(s) && s >= p.ready && s + p.duration <= p.due)
    for (const j of p.after) assert.ok(s >= starts[j] + m.phases[j].duration)
    for (let u = s; u < s + p.duration; u++) for (const k of p.needs) assert.ok(--left[k][u] >= 0)
  }
}
function generate(): Calendar {
  const withinMinutes = 3 + n(reference ? 4 : 6)
  const pools: Pool[] = Array.from({ length: 1 + n(4) }, (_, i) => {
    const limit = 1 + n(3),
      start = n(withinMinutes)
    return {
      id: 'p' + i,
      limit,
      shifts: n(2) ? [{ start, end: start + 1 + n(withinMinutes - start), available: n(limit) }] : [],
    }
  })
  const phases: Phase[] = []
  const jobs = 1 + n(reference ? 4 : 7)
  for (let i = 0; i < jobs; i++) {
    const ready = n(3) ? 0 : n(withinMinutes)
    phases.push({
      ref: 's' + i,
      stage: 'work',
      duration: 1 + n(3),
      ready,
      due: n(3) ? withinMinutes : ready + 1 + n(withinMinutes - ready),
      after: phases.flatMap((_, j) => (n(6) ? [] : [j])),
      needs: [...new Set([n(pools.length), ...(n(3) ? [] : [n(pools.length)])])],
    })
  }
  return { version: 1, withinMinutes, pools, phases }
}
const before = performance.now()
for (let i = 0; i < trials; i++) {
  const model = generate()
  const result = forecast(model)
  if (reference) {
    console.log(JSON.stringify({ model, status: result.status, starts: result.example?.starts }))
    continue
  }
  if (result.probes > model.phases.length * 3) exact++
  probes += result.probes
  busiest = Math.max(busiest, result.probes)
  const feasible = exactByMinute(model)
  possible += +feasible
  if (result.status === 'unresolved') {
    if (!unknown) console.error(JSON.stringify({ model, result, feasible }))
    unknown++
    missed += +feasible
    continue
  }
  known++
  if (feasible !== (result.status === 'fits')) throw Error(JSON.stringify({ i, model, result, feasible }))
  if (feasible) {
    crossCheck(model, result.example!.starts)
    assert.ok(result.example!.timing.finish >= result.lowerBound)
  }
}

function scale() {
  const { owner, send, project, db } = fixture()
  const steps = Array.from({ length: 48 }, (_, i) => ({
    ref: 's' + i,
    title: 'Check the record',
    acceptance: 'Verify the exact count',
    requires: i < 24 ? [] : Array.from({ length: 24 }, (_, j) => 's' + j),
    reproduce: true,
    resources: Array.from({ length: 12 }, (_, j) => 'shared/' + (i % 8) + '/' + j),
  }))
  const { id, digest, revision, version } = send(owner, 'workflow.save', {
    project,
    expected: 0,
    definition: {
      name: 'Capacity',
      limit: 250,
      parallel: 16,
      trigger: { kind: 'manual' },
      steps,
    },
  })
  send(owner, 'workflow.state', { id, action: 'activate', expected: version, confirm: digest })
  const scenario = { withinMinutes: 90, workers: 32, witnesses: 8, reviewers: 8 }
  const times: number[] = []
  const run = (detail: boolean) => send(owner, 'workflow.capacity', { id, revision, scenario, detail })
  const first = run(true)
  assert.ok(first.stamp)
  assert.equal(first.detail.model.phases.length, 144)
  const begin = db.statements
  const bytes: number[] = []
  for (let i = 0; i < (small ? 12 : 512); i++) {
    const t = performance.now()
    const report = run(false)
    times.push(performance.now() - t)
    assert.equal(report.finish, first.finish)
    assert.ok(report.stamp)
    bytes.push(Buffer.byteLength(JSON.stringify(report)))
  }
  const queries = (db.statements - begin) / times.length
  const r = send(owner, 'workflow.start', {
    id,
    revision,
    occurrence: 'verified-calendar-01',
    capacity: { scenario, at: first.at, stamp: first.stamp },
  })
  const saved = send(owner, 'workflow.capacity', { run: r.id, detail: true })
  assert.deepEqual(saved.detail, first.detail)
  times.sort((a, b) => a - b)
  const ms = (q: number) => +times[Math.floor(times.length * q)].toFixed(3)
  return {
    runs: times.length,
    phases: 144,
    dependencies: 576,
    targets: 96,
    finish: first.finish,
    medianMs: ms(0.5),
    p95Ms: ms(0.95),
    p99Ms: ms(0.99),
    queries,
    compactBytes: Math.max(...bytes),
    historyBytes: Buffer.byteLength(JSON.stringify(saved)),
  }
}
if (!reference)
  console.log(
    JSON.stringify(
      {
        schema: 1,
        seed: initialSeed,
        trials,
        known,
        unknown,
        possible,
        missed,
        exact,
        tried,
        maxWork,
        probes,
        busiest,
        elapsedMs: Math.round(performance.now() - before),
        maximumWorkflow: scale(),
      },
      null,
      2,
    ),
  )
