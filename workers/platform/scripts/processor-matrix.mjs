// Hosted steps through a compiled Worker, an actual Durable Object and
// alarms in workerd. Synthetic data and identity stay in test/runtime.
import { strict as assert } from 'node:assert'
import { setTimeout as wait } from 'node:timers/promises'
import { Poggle, digestJson } from '../sdk/client.mjs'
import { http, runtime, org } from '../test/runtime.mjs'
const [runs = 16, parallel = 8] = process.argv.slice(2).map(Number)
assert.ok(
  [runs, parallel].every((x) => Number.isSafeInteger(x) && x > 0) &&
    runs <= 250 &&
    parallel <= Math.min(runs, 16),
)
const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
const { send, grant } = http(m)
const request = { count: 0, bytes: 0, notes: 0, proofs: 0 }
const transport = async (url, init) => {
  const payload = JSON.parse(init.body)
  request.count++
  request.bytes += Buffer.byteLength(init.body)
  for (const { op } of payload.commands ?? [payload]) {
    if (op === 'note') request.notes++
    if (op === 'attestation') request.proofs++
  }
  const response = await m.dispatchFetch(url, { ...init, redirect: 'manual' })
  const data = await response.arrayBuffer()
  request.bytes += data.byteLength
  return new Response(data, { status: response.status, headers: response.headers })
}
const delta = (before) => Object.fromEntries(Object.keys(request).map((k) => [k, request[k] - before[k]]))
try {
  const { id: project } = await send('project.create', {
    name: 'Payout review',
    goal: 'Add each ledger and a matching bonus equal to its largest payout.',
  })
  await send('policy.save', { expected: 0, values: { builtinsPerDay: 48 * runs, humanReview: false } })
  const steps = [],
    truth = new Map()
  async function add(name, answer, requires, notes, kind) {
    const suite = 'approved-' + name
    await send('suite.publish', {
      project,
      slug: suite,
      name: suite,
      expected: 0,
      cases: [{ key: 'reference', expected: answer }],
    })
    const builtin = { v: 1, input: notes ? 'sources' : 'results', kind }
    steps.push({
      ref: name,
      suite,
      builtin,
      requires,
      notes,
      title: name,
      acceptance: 'Exact match to independently calculated balance',
      tokens: 0,
      cents: 0,
      attempts: 1,
      review: false,
    })
    truth.set(name, answer)
    return name
  }
  // 16*2 source operations, 12 partial joins, 3 consolidation joins,
  // and one final result. 16 sources, 47 dependency edges, 48 receipts.
  const groups = Array.from({ length: 12 }, () => [])
  for (let i = 0; i < 16; i++) {
    const n = 43 + 7 * i,
      base = i * 13 - 49
    const body = JSON.stringify(Array.from({ length: n }, (_, v) => base + v * 2))
    const { id } = await send('note.save', { project, expected: 0, title: 'Payouts ' + i, body })
    groups[(2 * i) % 12].push(await add('value' + i, n * (base + n - 1), [], [id], 'sum'))
    groups[(2 * i + 1) % 12].push(await add('bonus' + i, base + 2 * (n - 1), [], [id], 'max'))
  }
  const combine = async (name, parents) =>
    add(
      name,
      parents.reduce((x, k) => x + truth.get(k), 0),
      parents,
      undefined,
      'sum',
    )
  const partial = []
  for (const [i, parents] of groups.entries()) partial.push(await combine('partial' + i, parents))
  const totals = []
  for (let i = 0; i < 3; i++) totals.push(await combine('region' + i, partial.slice(4 * i, 4 * i + 4)))
  const final = await combine('final', totals)
  assert.equal(steps.length, 48)
  const digestByRef = new Map()
  for (const [step, output] of truth) digestByRef.set(step, await digestJson({ output }))
  const spec = await send('workflow.save', {
    project,
    expected: 0,
    definition: { name: 'Automatic check', limit: runs, parallel, trigger: { kind: 'manual' }, steps },
  })
  await send('workflow.state', { action: 'activate', id: spec.id, expected: 1, confirm: spec.digest })
  const { secret, grant: g } = await grant(project, 'Financial reviewer', ['read'])
  const client = new Poggle({
    org,
    project,
    actor: g.actor,
    token: secret,
    fetch: transport,
    timeoutMs: 60000,
  })
  await client.focus({ limit: 1 })
  const launched = [],
    timings = []
  let next = 0,
    polls = 0,
    checked = 0
  const start = performance.now()
  const lane = async () => {
    while (next < runs) {
      const i = next++
      const when = performance.now()
      const start = { id: spec.id, revision: 1, occurrence: 'close.cycle.' + i }
      const [r, retry] = await Promise.all([
        send('workflow.start', start),
        send('workflow.start', start, 'demo.verifier'),
      ])
      assert.equal(r.id, retry.id)
      assert.ok(!!r.existing !== !!retry.existing)
      launched.push(r.id)
      // No runner claims, triggers or submissions. Read progress, do not
      // advance the clock. A failed or stuck step fails this exercise.
      for (;;) {
        await wait(Math.min(parallel * 100, 1000))
        polls++
        const a = await send('workflow.run', { id: r.id, limit: 48 })
        if (a.state === 'complete') {
          assert.equal(a.usage.tokens + a.usage.cents, 0)
          assert.ok(a.items.every((t) => t.sessions === 1 && t.state === 'accepted'))
          break
        }
        assert.ok(
          performance.now() - when < 180000 &&
            !a.items.some((t) => ['blocked', 'cancelled'].includes(t.state)),
          JSON.stringify(a.items.map((t) => [t.step, t.state])),
        )
      }
      timings.push(performance.now() - when)
      const inspection = await client.checkWorkflow(r.id, {
        digest: spec.digest,
        replay: true,
        requireChecks: true,
      })
      assert.equal(inspection.replayed, 48)
      for (const result of inspection.results) {
        assert.equal(result.grade, 'pass')
        assert.equal(result.output, digestByRef.get(result.step))
        checked++
      }
    }
  }
  await Promise.all(Array.from({ length: parallel }, lane))
  const elapsed = (performance.now() - start) / 1000
  assert.equal(new Set(launched).size, runs)
  assert.equal(checked, 48 * runs)
  assert.equal(request.proofs, checked)
  assert.equal(request.notes, 16 * runs)
  const ws = await send('workspace')
  assert.equal(ws.processors.used, checked)
  const options = { digest: spec.digest, requireChecks: true, replay: true }
  const before = { ...request }
  const proof = await client.checkWorkflow(launched[0], options)
  const together = delta(before)
  const individualStart = { ...request }
  for (const r of proof.results)
    assert.equal((await client.replayBuiltin(r.run, { digest: spec.digest, task: r.task })).replayed, true)
  const separate = delta(individualStart)
  assert.equal(together.proofs, 48)
  assert.equal(together.notes, 16)
  assert.ok(together.count < separate.count && together.bytes < separate.bytes)
  timings.sort((a, b) => a - b)
  const percentile = (p) => Math.round(timings[Math.ceil(p * timings.length) - 1])
  console.log(
    JSON.stringify(
      {
        environment: 'isolated workerd, test identity, alarm clock, no model',
        runs,
        parallel,
        steps: checked,
        duplicateStarts: runs,
        polls,
        verified: checked,
        replayed: checked,
        control: digestByRef.get(final),
        modelTokens: 0,
        seconds: +elapsed.toFixed(3),
        stepsPerSecond: +(checked / elapsed).toFixed(2),
        runMs: { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) },
        oneRun: { separate, together },
      },
      null,
      2,
    ),
  )
} finally {
  await m.dispose()
}
