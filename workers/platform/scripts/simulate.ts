// Deterministic faults, synthetic actors and generated evidence. No live calls.
import { performance } from 'node:perf_hooks'
import { strict as assert } from 'node:assert'
import { base, LocalDB, agent, person } from '../test/database'
import { Engine } from '../src/engine'
import { unblocked } from '../src/work'
import { Problem, type Row, type Principal } from '../src/model'

const count = Number(process.argv[2] ?? 2000)
const fleet = Number(process.argv[3] ?? 128)
const width = Number(process.argv[4] ?? 4)
const pool = Number(process.argv[5] ?? 0)
assert.ok(Number.isSafeInteger(pool) && pool >= 0 && pool <= 100000)
assert.ok(count >= 100 && count <= 50000 && count % 100 === 0)
assert.ok(fleet >= 2 && width > 0 && width <= 16 && width * fleet <= 5000)
const db = new LocalDB()
const owner = person(),
  auditor = person('reviewer')
let engine = new Engine(db, owner.org),
  n = 0,
  time = base
const samples: Record<string, number[]> = {}
const start = performance.now()
function send(actor: Principal, op: string, input: Row = {}, key = 'request.' + ++n) {
  const begin = performance.now()
  const res = engine.execute(actor, { op, input, key }, time).data
  ;(samples[op] ??= []).push(performance.now() - begin)
  return res
}
send(owner, 'policy.save', {
  expected: 0,
  values: {
    maxActive: fleet * width,
    maxPerActor: width,
    humanReview: false,
    dailyCents: count * 2,
    dailyTokens: count * 200,
    leaseSeconds: 30,
  },
})
const project = send(owner, 'project.create', {
  name: 'Acceptance stress',
  goal: 'Examine pinned proof and cost bounds.',
  maxActive: fleet * width,
  budgetCents: count * 2,
}).id
const workers = Array.from({ length: fleet }, (_, i) => agent('agent_' + i, project))
const slots = Array.from({ length: width }, (_, i) => ({
  name: 'slot ' + i,
  skills: width === 1 ? ['cpu', 'db'] : i % 2 ? ['cpu'] : ['db'],
}))
const suite = 'acceptance'
send(owner, 'suite.publish', {
  name: 'Result check',
  slug: suite,
  project,
  expected: 0,
  cases: [{ key: 'correct', expected: 'ready' }],
})
const taskIds = new Map<string, number>()
for (let batch = 0; batch < count / 100; batch++) {
  const plan = Array.from({ length: 100 }, (_, i) => ({
    title: 'Work ' + (batch * 100 + i),
    acceptance: 'Evidence says ready',
    ref: 'job' + i,
    ...(pool ? { resources: ['area-' + ((batch * 25 + Math.floor(i / 4) + (i % 4)) % pool)] } : {}),
    priority: i % 5,
    skill: i % 3 === 2 ? 'db' : i % 3 === 1 ? 'cpu' : undefined,
    requires: i % 4 ? ['job' + (i - 1)] : [],
    suite,
    review: i % 10 === 0,
    tokens: 200,
    cents: 2,
    attempts: 5,
  }))
  const result = send(owner, 'work.plan', JSON.parse(JSON.stringify({ project, tasks: plan })))
  result.tasks.forEach((row: Row, i: number) => taskIds.set(row.id, batch * 100 + i))
}
const plannedAt = performance.now()
let cycle = 0,
  accepted = 0,
  expires = 0,
  stale = 0,
  interrupted = 0,
  returns = 0,
  failing = 0,
  holds = 0,
  duplicate = 0,
  reviewed = 0,
  idle = 0,
  cost = 0,
  tokens = 0,
  checkpoint = 0,
  leases = 0
let maxConcurrency = 0,
  leaseBytes = 0,
  fullBytes = 0,
  briefBytes = 0
const seen = new Set<string>()
while (accepted < count) {
  cycle++
  assert.ok(
    cycle < Math.max(100, Math.ceil(count / Math.min(pool || Infinity, fleet * width)) * 20),
    'no progress',
  )
  const locked = new Set<string>()
  const checkFocus = () => {
    const exact = db.query(
      `SELECT count(*) n FROM tasks t WHERE project=? AND state='queued' AND ${unblocked} AND attempts<max_attempts AND ready_at<=?`,
      project,
      time,
    )[0]!.n
    assert.equal(send(workers[0]!, 'focus').ready, exact, 'Availability summary drift')
  }
  checkFocus()
  const live = new Map<string, { worker: Principal; l: Row }>()
  for (const worker of workers) {
    const key = 'acquire.' + cycle + '.' + worker.name
    const input = { project, slots }
    const batch = send(worker, 'work.claim', input, key)
    if (!batch.leases.length) {
      idle++
      continue
    }
    if (leases % 13 === 0) {
      assert.deepEqual(send(worker, 'work.claim', input, key), batch)
      duplicate++
    }
    for (const l of batch.leases as Row[]) {
      if (pool) {
        assert.equal(l.resources.length, 1)
        assert.ok(!locked.has(l.resources[0]), 'Resource overlap')
        locked.add(l.resources[0])
      }
      assert.ok(!live.has(l.task), 'no duplicate work in active fleet')
      assert.equal(
        l.prerequisites.every((p: string[]) => p[1]?.startsWith('run_')),
        true,
      )
      live.set(l.task, { worker, l })
      leases++
      leaseBytes += Buffer.byteLength(JSON.stringify(l))
    }
  }
  maxConcurrency = Math.max(maxConcurrency, live.size)
  assert.ok(live.size > 0)
  const lost: Array<{ worker: Principal; l: Row }> = []
  for (const [task, { worker, l }] of live) {
    const i = taskIds.get(task)!
    const first = !seen.has(task)
    seen.add(task)
    const input = {
      task,
      session: l.session,
      progress: 'Saved an intermediate conclusion.',
      next: 'Verify the result.',
      usage: { cents: 0, tokens: 20 },
    }
    if (first && i % 11 === 0) {
      send(worker, 'work.step', { ...input, action: 'checkpoint' })
      tokens += 20
      checkpoint++
    }
    if (first && i % 29 === 0) {
      lost.push({ worker, l })
      expires++
      continue
    }
    if (first && i % 31 === 0) {
      const handoff = send(worker, 'work.step', { ...input, action: 'handoff' })
      assert.equal(handoff.state, 'queued')
      interrupted++
      tokens += i % 11 ? 20 : 0
      continue
    }
    const bad = first && i % 43 === 0
    const held = first && !bad && i % 47 === 0
    const payload = {
      ...input,
      action: 'submit',
      artifact: held ? { outputs: { other: 'unknown' } } : { output: bad ? 'wrong' : 'ready' },
      usage: { cents: 1, tokens: 97 },
    }
    const key = 'complete.' + l.session
    const result = send(worker, 'work.step', payload, key)
    tokens += first && i % 11 === 0 ? 77 : 97
    cost++
    if (i % 17 === 0) {
      assert.deepEqual(send(worker, 'work.step', payload, key), result)
      duplicate++
    }
    if (bad || held) {
      assert.equal(result.state, 'blocked')
      assert.equal(result.verdict, bad ? 'fail' : 'hold')
      if (bad) failing++
      else holds++
      send(owner, 'work.revise', {
        id: task,
        action: 'reopen',
        expected: result.version,
        reason: 'Repair after inspection',
      })
      continue
    }
    assert.equal(result.verdict, 'pass')
    if (result.state === 'review') {
      const deny = first && i % 70 === 0
      const decision = send(auditor, 'work.review', {
        task,
        expected: result.version,
        run: result.run,
        decision: deny ? 'return' : 'accept',
        reason: 'Compared exact result with requirement.',
      })
      reviewed++
      if (deny) {
        assert.equal(decision.state, 'queued')
        returns++
        continue
      }
      assert.equal(decision.state, 'accepted')
    } else assert.equal(result.state, 'accepted')
    accepted++
  }
  checkFocus()
  time += 31000
  // Recreate the engine at a barrier, as after worker eviction.
  if (cycle % 2 === 0) engine = new Engine(db, owner.org)
  for (let i = 0; i < lost.length; i += 100) engine.maintain(time)
  for (const { worker, l } of lost) {
    assert.throws(
      () => send(worker, 'work.step', { task: l.task, session: l.session, action: 'heartbeat' }),
      (e: unknown) => e instanceof Problem && e.code === 'lease_lost',
    )
    stale++
  }
}
for (const id of taskIds.keys()) {
  if (briefBytes > 100000) break
  briefBytes += Buffer.byteLength(JSON.stringify(send(workers[0]!, 'brief', { id })))
  fullBytes += Buffer.byteLength(JSON.stringify(send(workers[0]!, 'task', { id })))
}
const elapsed = performance.now() - start
const result = send(owner, 'workspace')
assert.equal(result.counts.accepted, count)
assert.equal(db.query('SELECT count(*) n FROM ready_totals')[0]!.n, 0)
assert.equal(result.budget.active, 0)
assert.equal(db.query('SELECT count(*) n FROM active_resources')[0]!.n, 0)
assert.equal(
  db.query('SELECT count(*) n FROM reservations_live WHERE active<>0 OR tokens<>0 OR cents<>0')[0]!.n,
  0,
)
assert.equal(result.budget.used.cents, cost)
assert.equal(result.budget.used.tokens, tokens)
assert.equal(stale, expires)
assert.equal(db.query('PRAGMA foreign_key_check').length, 0)
assert.equal(
  db.query(
    "SELECT count(*) n FROM tasks t LEFT JOIN runs r ON r.id=t.result WHERE r.verdict IS NULL OR r.verdict<>'pass'",
  )[0]!.n,
  0,
)
assert.equal(
  db.query(
    "SELECT count(*) n FROM tasks t LEFT JOIN reviews v ON v.run=t.result WHERE needs_review=1 AND (v.decision IS NULL OR v.decision<>'accept')",
  )[0]!.n,
  0,
)
const round = (x: number) => Math.round(x * 1000) / 1000
const counters = Object.fromEntries(
  Object.entries(samples).map(([op, x]) => {
    x.sort((a, b) => a - b)
    const q = (p: number) => round(x[Math.floor((x.length - 1) * p)]!)
    return [op, { n: x.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) }]
  }),
)
console.log(
  JSON.stringify(
    {
      system:
        'Single-process SQLite with simulated workers and a controlled clock. No model runs, network or production latency.',
      count,
      fleet,
      width,
      pool,
      cycle,
      maxConcurrency,
      accepted,
      leases,
      checkpoint,
      expires,
      stale,
      interrupted,
      returns,
      failing,
      holds,
      duplicate,
      reviewed,
      idle,
      tokens,
      cost,
      elapsedMs: Math.round(elapsed),
      planMs: Math.round(plannedAt - start),
      acceptedPerSecond: round((count * 1000) / elapsed),
      meanLeaseBytes: Math.round(leaseBytes / leases),
      briefToFullBytes: round(briefBytes / fullBytes),
      statements: db.statements,
      rowsReturned: db.reads,
      latencyMs: counters,
    },
    null,
    2,
  ),
)
