// Closed graph exercise with 48 tasks per occurrence. Each leaf totals
// pinned ledger entries. Each join calculates from signed, current parents.
// The reviewer fixture can authorize a retry. No live identity or model.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { Poggle, runWorkflow } from '../sdk/client.mjs'
import { http, org, runtime } from '../test/runtime.mjs'
const [runs = 16, parallel = 8, width = 8] = process.argv.slice(2).map(Number)
assert.ok([runs, parallel, width].every((n) => Number.isSafeInteger(n) && n >= 1))
assert.ok(runs <= 250 && parallel <= Math.min(runs, 16) && width <= 16)
const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
const { send, grant } = http(m)
const sum = (values) => values.reduce((a, b) => a + b, 0)
const elapsed = (ms) => Math.round(ms * 100) / 100
const q = (a, p) => elapsed(a.toSorted((a, b) => a - b)[Math.ceil(a.length * p) - 1])
const counters = { requests: 0, checks: 0, tx: 0, rx: 0 }
const costs = []
const transport = async (url, opts) => {
  const start = performance.now()
  const request = JSON.parse(opts.body)
  counters.requests++
  counters.tx += Buffer.byteLength(opts.body)
  counters.checks += (request.commands ?? [request]).filter((c) => c.op === 'attestation').length
  const r = await m.dispatchFetch(url, { ...opts, redirect: 'manual' })
  const bytes = await r.arrayBuffer()
  counters.rx += bytes.byteLength
  costs.push(performance.now() - start)
  return new Response(bytes, { status: r.status, headers: r.headers })
}
try {
  const { id: project } = await send('project.create', {
    name: 'Ledger reconciliation',
    goal: 'Reconcile every line against the approved totals.',
    maxActive: parallel * width,
  })
  await send('policy.save', {
    expected: 0,
    values: { humanReview: false, maxPerActor: width, maxActive: parallel * width, leaseSeconds: 300 },
  })
  const outside = (
    await send('work.plan', {
      project,
      tasks: [{ title: 'Unrelated urgent job', priority: 4, acceptance: 'Keep outside every batch.' }],
    })
  ).tasks[0].id
  const steps = [],
    expected = new Map()
  const save = async (ref, truth, requires = [], notes = []) => {
    const title = (notes.length ? 'Ledger ' : 'Combine ') + ref
    const suite = 'ref-' + ref
    await send('suite.publish', {
      project,
      slug: suite,
      expected: 0,
      name: title,
      cases: [{ key: 'sum', expected: truth }],
    })
    steps.push({
      ref,
      title,
      suite,
      review: false,
      notes,
      requires,
      acceptance: 'The sum matches the independently calculated reference.',
    })
    expected.set(ref, truth)
  }
  const groups = Array.from({ length: 15 }, () => [])
  for (let i = 0; i < 32; i++) {
    const count = i + 24,
      first = i - 17
    const note = await send('note.save', {
      title: 'Ledger ' + i,
      project,
      expected: 0,
      body: JSON.stringify(Array.from({ length: count }, (_, n) => first + n)),
    })
    const ref = 'ledger' + i
    await save(ref, (count * (2 * first + count - 1)) / 2, [], [note.id])
    groups[i % groups.length].push(ref)
  }
  for (const [i, names] of groups.entries())
    await save('segment' + i, sum(names.map((k) => expected.get(k))), names)
  const segments = groups.map((_, i) => 'segment' + i)
  const truth = sum(segments.map((k) => expected.get(k)))
  await save('grand', truth, segments)
  assert.equal(steps.length, 48)
  const spec = await send('workflow.save', {
    project,
    expected: 0,
    definition: { name: 'Check every ledger', limit: runs, parallel, trigger: { kind: 'manual' }, steps },
  })
  await send('workflow.state', { id: spec.id, action: 'activate', expected: 1, confirm: spec.digest })
  const clients = []
  for (let i = 0; i < parallel; i++) {
    const { secret, grant: g } = await grant(project, 'Reconciler ' + i, ['work', 'read'])
    clients.push(
      new Poggle({ project, org, token: secret, actor: g.actor, fetch: transport, timeoutMs: 60000 }),
    )
  }
  const ids = new Set(),
    calls = new Map(),
    signatures = new Set(),
    timings = []
  let bad = 0,
    retries = 0,
    verified = 0,
    waves = 0,
    readbacks = 0,
    duplicateStarts = 0,
    next = 0
  const one = async (client, n) => {
    const start = performance.now()
    const args = { id: spec.id, revision: 1, occurrence: 'ledger.round.' + n }
    const starts = await Promise.all([
      send('workflow.start', args),
      send('workflow.start', args, 'demo.verifier'),
      send('workflow.start', args, 'demo.reviewer'),
    ])
    assert.equal(new Set(starts.map((s) => s.id)).size, 1)
    assert.equal(starts.filter((s) => !s.existing).length, 1)
    duplicateStarts += starts.length - 1
    const id = starts[0].id
    assert.ok(!ids.has(id))
    ids.add(id)
    const handlers = Object.fromEntries(
      steps.map((s) => [
        s.ref,
        async (job, ctx) => {
          const tries = (calls.get(job.task) ?? 0) + 1
          calls.set(job.task, tries)
          assert.equal(job.workflow.id, id)
          let output
          if (!s.notes.length) {
            const parents = await Promise.all(job.prerequisites.map((_, i) => ctx.prerequisiteAt(i)))
            assert.deepEqual(
              parents.map((x) => x.record.requirement.workflow.step).sort(),
              s.requires.toSorted(),
            )
            assert.ok(
              parents.every(
                (x) => x.record.requirement.workflow.instance === id && x.claims.grade === 'pass',
              ),
            )
            output = sum(parents.map((p) => p.record.artifact.output))
            readbacks += parents.length
          } else output = sum(JSON.parse((await ctx.noteAt(0)).body))
          assert.equal(output, expected.get(s.ref))
          if (s.ref === 'ledger0' && tries === 1 && n % 5 === 0) {
            output++
            bad++
          }
          return {
            action: 'submit',
            artifact: { output },
            progress: 'Computed the subtotal from exact inputs.',
            usage: { tokens: 0, cents: 0 },
          }
        },
      ]),
    )
    const options = {
      id,
      digest: spec.digest,
      slots: Array.from({ length: width }, () => ({})),
      steps: handlers,
      requireChecks: true,
    }
    let result = await runWorkflow(client, options)
    waves += result.waves.length
    if (n % 5 === 0) {
      assert.equal(result.state, 'running')
      const progress = await client.read('workflow.run', { id, limit: 48 })
      assert.equal(progress.items[0].state, 'blocked')
      assert.equal(progress.items.at(-1).unmet, 15)
      const task = await send('task', { id: progress.items[0].id })
      const proof = await client.evidence(task.result, { expect: { grade: 'fail', accepted: false } })
      assert.equal(proof.record.artifact.output, expected.get('ledger0') + 1)
      await send('work.revise', {
        id: task.id,
        expected: task.version,
        action: 'reopen',
        reason: 'Confirmed offset in test record. Permit one corrected calculation.',
      })
      retries++
      result = await runWorkflow(client, options)
      waves += result.waves.length
    }
    assert.equal(result.reason, 'complete', JSON.stringify(result.waves.at(-1)))
    assert.equal(result.proof.checked, 48)
    assert.equal(result.proof.accepted, 48)
    assert.equal(result.proof.occurrence, args.occurrence)
    for (const item of result.proof.results) {
      assert.ok(!signatures.has(item.run))
      signatures.add(item.run)
    }
    verified += result.proof.checked
    timings.push(performance.now() - start)
  }
  const start = performance.now()
  await Promise.all(
    clients.map(async (c) => {
      while (next < runs) await one(c, next++)
    }),
  )
  const duration = performance.now() - start
  const f = await send('workflow', { id: spec.id, limit: 1 })
  assert.equal(f.started, runs)
  assert.equal(f.state, 'exhausted')
  assert.equal(f.running, 0)
  assert.equal((await send('task', { id: outside })).state, 'queued')
  assert.equal(calls.size, 48 * runs)
  assert.equal(verified, 48 * runs)
  assert.equal(signatures.size, 48 * runs)
  assert.equal(sum([...calls.values()]), verified + bad)
  assert.equal(readbacks, 47 * runs)
  assert.equal(bad, retries)
  assert.equal(retries, Math.ceil(runs / 5))
  console.log(
    JSON.stringify(
      {
        runtime: 'local workerd',
        externalModels: 0,
        fixture: 'integer ledger totals',
        runs,
        parallel,
        width,
        steps: steps.length,
        truth,
        verified,
        rejected: bad,
        retries,
        readbacks,
        duplicateStarts,
        waves,
        unrelatedClaimed: 0,
        ms: elapsed(duration),
        verifiedStepsPerSecond: elapsed((verified * 1000) / duration),
        runMs: { median: q(timings, 0.5), p95: q(timings, 0.95) },
        sdk: { ...counters, medianMs: q(costs, 0.5), p95Ms: q(costs, 0.95) },
      },
      null,
      2,
    ),
  )
} finally {
  await m.dispose()
}
