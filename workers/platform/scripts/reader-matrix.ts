// Model-free dispatch study. Use the production SQLite schema, migrations,
// authorizations and scheduler for every operation. A separate live study
// measures answer selection. These timings are local and exclude provider I/O.
import assert from 'node:assert/strict'
import { base, fixture } from '../test/database'
import { Engine } from '../src/engine'
import { readerBudget, readingPrice } from '../shared/reading'
import type { Row } from '../src/model'
import { windowFacts } from '../src/meter'

const small = process.argv.includes('--small')
const projects = small ? 2 : 8,
  parallel = small ? 4 : 16,
  steps = small ? 16 : 40
const total = projects * parallel * steps,
  cap = small ? 96 : 5000
const f = fixture()
const { owner, reviewer, send, db } = f
let engine = f.engine
const started = performance.now()
send(owner, 'policy.save', {
  expected: 0,
  values: { allowAgents: true, readersPerDay: cap, humanReview: false, maxPerActor: 4 },
})
const projectScopes: string[] = []
for (let p = 0; p < projects; p++) {
  const project = send(owner, 'project.create', {
    name: 'Testing group ' + p,
    goal: 'Review delivery outcomes.',
  }).id
  projectScopes.push(project)
  const note = send(owner, 'note.save', {
    project,
    expected: 0,
    title: 'Launch notes',
    body: 'Proposed Tuesday.\r\n🚢 Approved Friday.\nQueued Saturday.',
  })
  const d = send(owner, 'workflow.save', {
    project,
    expected: 0,
    definition: {
      name: 'Delivery evidence',
      limit: parallel,
      parallel,
      trigger: { kind: 'manual' },
      steps: Array.from({ length: steps }, (_, i) => ({
        title: 'Decision ' + i,
        ref: 'decision' + i,
        acceptance: 'Check the actual approval day.',
        reader: { v: 1, question: 'Which day was approved?', limit: 1 },
        attempts: 1,
        tokens: readerBudget.tokens,
        cents: readerBudget.cents,
        review: true,
        notes: [note.id],
      })),
    },
  })
  send(owner, 'workflow.state', {
    id: d.id,
    expected: d.version,
    confirm: d.digest,
    action: 'activate',
    approveReading: true,
  })
  for (let j = 0; j < parallel; j++)
    send(owner, 'workflow.start', { id: d.id, revision: d.revision, occurrence: 'batch.' + p + '.' + j })
}
const built = performance.now()
const read = (query: string, ...a: (string | number)[]) => db.query(query, ...a)[0]!
assert.equal(read('SELECT count(*) n FROM reader_jobs WHERE due IS NOT NULL').n, total)
assert.equal(read('SELECT coalesce(sum(n),0) n FROM ready_totals').n, 0)
const nextDay = Date.UTC(2026, 11, 25)
let now = base + 5000
const cuts = {
  started: 0,
  complete: 0,
  accepted: 0,
  returned: 0,
  stopped: 0,
  unknown: 0,
  expired: 0,
  noMatch: 0,
  damaged: 0,
  input: 0,
  output: 0,
  micros: 0,
  charged: 0,
  restarts: 0,
}
const expected = new Map<string, { cost: number; unknown: number }>()
const sessions = new Set<string>()
const durations: number[] = []
const baseline = db.statements
let rotations = 0
function cycle(end: number) {
  while (cuts.started < end) {
    const wave: { session: string; deadline: number; index: number; project: string }[] = []
    const start = performance.now()
    for (let slot = 0; slot < 4 && cuts.started < end; slot++) {
      const { dispatch } = engine.reserveReading(now)
      assert.ok(dispatch, 'a ready reader did not dispatch at ' + cuts.started)
      assert.ok(!sessions.has(dispatch.session))
      sessions.add(dispatch.session)
      const p = read('SELECT project FROM reader_pending WHERE session=?', dispatch.session)
      const input = engine.prepareReading(dispatch.session, now + 1)
      assert.deepEqual(JSON.parse(input.messages[1]!.content).records[1], [2, '🚢 Approved Friday.'])
      wave.push({ ...dispatch, index: cuts.started++, project: p.project })
    }
    if (wave.length === 4) assert.equal(engine.reserveReading(now).dispatch, undefined)
    assert.equal(read("SELECT active FROM reservations_live WHERE scope=''").active, wave.length)
    assert.equal(db.query('SELECT session FROM reader_pending').length, wave.length)
    if (++rotations % 23 === 0) {
      engine = new Engine(db, owner.org)
      cuts.restarts++
    }
    const day = new Date(now).toISOString().slice(0, 10)
    const expired = wave.filter((j) => j.index % 109 === 0)
    now += 500
    for (const item of [...wave].reverse()) {
      const { session, index, project } = item
      const key = day + '-' + project,
        ledger = expected.get(key) ?? { cost: 0, unknown: 0 }
      expected.set(key, ledger)
      if (index % 109 === 0 || index % 97 === 0) {
        cuts.unknown++
        cuts.stopped++
        ledger.unknown++
        if (index % 109 === 0) {
          cuts.expired++
          continue
        }
        engine.finishReading(session, { problem: 'reader_unavailable', sent: true }, now)
      } else {
        const prompt = 100 + (index % 1600),
          completion = 5 + (index % 12)
        cuts.input += prompt
        cuts.output += completion
        const price = readingPrice(prompt, completion)
        cuts.micros += price
        ledger.cost += price
        let content = '{"ids":[2]}'
        if (index % 37 === 0) {
          content = '{"ids":[]}'
          cuts.noMatch++
          cuts.stopped++
        } else if (index % 43 === 0) {
          content = '{"ids":[4]}'
          cuts.damaged++
          cuts.stopped++
        } else cuts.complete++
        const reply = {
          choices: [{ message: { content }, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: prompt,
            completion_tokens: completion,
            total_tokens: prompt + completion,
          },
        }
        engine.finishReading(session, { reply }, now)
        assert.equal(engine.finishReading(session, { reply }, now + 1).length, 0)
        if (content === '{"ids":[2]}' && (index % 4 === 0 || index % 19 === 0)) {
          const r = read(
            'SELECT t.id,t.state,t.version,t.result,r.body FROM runs r JOIN tasks t ON r.task=t.id WHERE r.session=?',
            session,
          )
          assert.equal(r.state, 'review')
          const decision = index % 19 === 0 ? 'return' : 'accept'
          const response = engine.execute(
            reviewer,
            {
              op: 'work.review',
              key: 'review.test.' + index,
              input: {
                task: r.id,
                run: r.result,
                expected: r.version,
                decision,
                reason: 'Inspected the source in context.',
                ...(decision === 'accept' ? { confirmedSelection: JSON.parse(r.body).output_digest } : {}),
              },
            },
            now + 1,
          )
          if (decision === 'accept') {
            assert.equal(response.data.state, 'accepted')
            cuts.accepted++
          } else {
            assert.equal(response.data.state, 'blocked')
            cuts.returned++
          }
        }
      }
    }
    if (expired.length) {
      now = expired[0]!.deadline
      engine = new Engine(db, owner.org)
      cuts.restarts++
      engine.maintain(now)
      for (const { session } of expired)
        assert.equal(engine.finishReading(session, { reply: {} }, now + 1).length, 0)
    }
    assert.equal(read('SELECT count(*) n FROM reader_pending').n, 0)
    assert.equal(read("SELECT active FROM reservations_live WHERE scope=''").active, 0)
    durations.push(performance.now() - start)
    now += 50
  }
}
cycle(cap)
assert.equal(engine.reserveReading(now).dispatch, undefined)
assert.equal(read('SELECT count(*) n FROM reader_jobs WHERE due IS NOT NULL').n, total - cap)
assert.equal(engine.nextExpiry(), nextDay)
assert.equal(engine.reserveReading(nextDay - 1).dispatch, undefined)
now = nextDay
cycle(total)
const stopped = performance.now()
assert.equal(read('SELECT count(*) n FROM reader_jobs WHERE due IS NOT NULL').n, 0)
assert.equal(read('SELECT count(*) n FROM reader_pending').n, 0)
assert.equal(read("SELECT count(*) n FROM tasks WHERE state='blocked'").n, cuts.stopped + cuts.returned)
assert.equal(read('SELECT count(*) n FROM sessions').n, total)
assert.equal(read('SELECT count(*) n FROM runs').n, cuts.complete)
assert.equal(read('SELECT count(*) n FROM expenses').n, total)
assert.equal(read("SELECT count(*) n FROM reviews WHERE decision='accept'").n, cuts.accepted)
assert.equal(
  read('SELECT sum(tokens) n FROM expenses').n,
  cuts.input + cuts.output + readerBudget.tokens * cuts.unknown,
)
for (const project of projectScopes) {
  const accounts = [...expected].filter(([key]) => key.endsWith(project))
  const cents = accounts.reduce((n, [, a]) => n + Math.ceil(a.cost / 10000) + a.unknown, 0)
  assert.equal(read('SELECT spent FROM projects WHERE id=?', project).spent, cents)
  cuts.charged += cents
}
const usage = read(
  'SELECT ' +
    ['started', 'complete', 'stopped', 'unknown', 'input', 'output', 'micros']
      .map((k) => 'sum(' + k + ') AS ' + k)
      .join(',') +
    ' FROM reader_usage',
)
for (const [key, value] of Object.entries(usage)) assert.equal(value, cuts[key as keyof typeof cuts], key)
const rollup: Row = {}
const frames = db.query('SELECT start FROM metric_snapshots')
for (const { start } of frames) {
  const facts = windowFacts(db, start)
  for (const [k, v] of Object.entries(facts)) rollup[k] = (rollup[k] ?? 0) + v
}
for (const [event, n] of Object.entries({
  readerStarted: total,
  readerCompleted: cuts.complete,
  readerBlocked: cuts.stopped - cuts.expired,
  readerTimeouts: cuts.expired,
  readerUnknown: cuts.unknown,
  readerApproved: cuts.accepted,
  readerReturned: cuts.returned,
  readerInputTokens: cuts.input,
  readerOutputTokens: cuts.output,
  readerNoMatch: cuts.noMatch,
  readerMicros: cuts.micros,
}))
  assert.equal(rollup[event] ?? 0, n, event)
durations.sort((a, b) => a - b)
const quantile = (q: number) => Math.round(durations[Math.ceil(q * durations.length) - 1]! * 100) / 100
console.log(
  JSON.stringify({
    mode: 'local SQLite · synthetic provider',
    projects,
    parallel,
    steps,
    total,
    cap,
    frames: frames.length,
    ...cuts,
    reserveMs: Math.round(built - started),
    dispatchAndReviewMs: Math.round(stopped - built),
    callsPerSecond: Math.floor((total * 1000) / (stopped - built)),
    wave4Ms: { p50: quantile(0.5), p95: quantile(0.95), p99: quantile(0.99), max: quantile(1) },
    statements: db.statements - baseline,
  }),
)
db.db.close()
