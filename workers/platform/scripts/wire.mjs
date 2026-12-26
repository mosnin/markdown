// Closed-loop load test through workerd, its service binding and the SDK.
// No production identities, secrets, model requests or customer records.
import { strict as assert } from 'node:assert'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import { Poggle, runWave, digestJson, assignmentBrief } from '../sdk/client.mjs'
import { http, org, runtime } from '../test/runtime.mjs'

const [total = 256, runners = 16, width = 4] = process.argv.slice(2).map(Number)
assert.ok([total, runners, width].every(Number.isSafeInteger))
assert.ok(total >= 16 && total <= 10000 && runners > 0 && runners <= 128 && width >= 1 && width <= 16)
const quantile = (a, q) =>
  Number(a.toSorted((x, y) => x - y)[Math.max(0, Math.ceil(a.length * q) - 1)].toFixed(2))
const tracked = new Map()
function count(name, ms, request, reply) {
  if (!tracked.has(name)) tracked.set(name, { times: [], tx: 0, rx: 0 })
  const t = tracked.get(name)
  t.times.push(ms)
  t.tx += Buffer.byteLength(request)
  t.rx += Buffer.byteLength(reply)
}
const server = await runtime({ artifact: process.env.EDGE_BUNDLE })
const api = http(server)
try {
  const project = (
    await api.send('project.create', {
      name: 'Reconcile',
      goal: 'Check observed sums against an independent ledger.',
      maxActive: runners * width,
    })
  ).id
  await api.send('policy.save', {
    expected: 0,
    values: { maxPerActor: width, maxActive: runners * width, humanReview: false, leaseSeconds: 300 },
  })
  const truth = new Map()
  const known = []
  for (let i = 0; i < 16; i++) {
    // The fixture uses the arithmetic-series identity for a second computation.
    const n = 8 + i,
      first = i * 2 + 3,
      expected = (n * (2 * first + n - 1)) / 2
    const rows = Array.from({ length: n }, (_, j) => first + j)
    const note = await api.send('note.save', {
      expected: 0,
      title: 'Ledger ' + i,
      project,
      body: JSON.stringify(rows),
    })
    const slug = 'amount-' + i
    const suite = await api.send('suite.publish', {
      expected: 0,
      project,
      slug,
      name: 'Expected sum ' + i,
      cases: [{ key: 'sum', expected }],
    })
    known.push({ note: note.id, suite: slug, digest: suite.digest, expected })
  }
  for (let offset = 0; offset < total; offset += 100) {
    const tasks = Array.from({ length: Math.min(100, total - offset) }, (_, j) => {
      const i = j + offset,
        row = known[i % known.length]
      return {
        title: 'Recompute transaction ' + i,
        acceptance: 'Sum all rows in the pinned ledger.',
        suite: row.suite,
        notes: [row.note],
        review: i % 17 === 0,
        tokens: 160,
        cents: 1,
      }
    })
    const planned = await api.send('work.plan', { project, tasks })
    planned.tasks.forEach((t, j) =>
      truth.set(t.id, { i: offset + j, ...known[(offset + j) % known.length] }),
    )
  }
  let dropped = 0,
    inflight = 0,
    peak = 0
  const drop = new Set()
  const clients = []
  for (let i = 0; i < runners; i++) {
    const grant = await api.grant(project, 'Host ' + i, ['read', 'work'])
    const fetch = async (url, options) => {
      const { body, signal } = options
      const item = JSON.parse(body)
      const op =
        item.op ||
        ({ note: 'note.batch', 'work.step': 'report.batch' }[item.commands?.[0]?.op] ?? 'evidence')
      const start = performance.now()
      inflight++
      peak = Math.max(peak, inflight)
      try {
        const result = await server.dispatchFetch(url, { ...options, signal, redirect: 'manual' })
        const reply = await result.text()
        count(op, performance.now() - start, body, reply)
        const missing = (item.commands ?? [item]).filter(
          (x) =>
            x.input?.action === 'submit' &&
            truth.get(x.input.task)?.i % 73 === 0 &&
            !drop.has(x.input.task),
        )
        if (result.ok && missing.length) {
          for (const x of missing) drop.add(x.input.task)
          dropped += missing.length
          throw Error('Dropped test reply after commit')
        }
        return new Response(reply, { status: result.status, headers: result.headers })
      } finally {
        inflight--
      }
    }
    clients.push(
      new Poggle({ token: grant.secret, actor: grant.grant.actor, org, project, fetch, timeoutMs: 60000 }),
    )
  }
  const rejected = new Set(),
    accepted = new Map(),
    runs = new Set()
  let waves = 0,
    confirmed = 0,
    reviews = 0,
    executions = 0
  const slots = Array.from({ length: width }, (_, i) => ({ name: 'slot-' + i }))
  const leaseSamples = []
  const perform = async (job, ctx) => {
    executions++
    const selected = truth.get(job.task)
    assert.equal(job.notes[0][0], selected.note)
    const note = await ctx.note(selected.note)
    const total = JSON.parse(note.body).reduce((x, y) => x + y, 0)
    if (leaseSamples.length < 40) leaseSamples.push(job)
    const incorrect = selected.i % 29 === 0 && !rejected.has(job.task)
    if (selected.i % 19 === 0) await ctx.checkpoint('Reconciled the input.', 'Check for adjustments.')
    return {
      action: 'submit',
      progress: 'Calculated from ledger rows.',
      artifact: { output: incorrect ? total - 1 : total },
      usage: { tokens: 0, cents: 0 },
    }
  }
  const start = performance.now()
  while (accepted.size < total) {
    const responses = await Promise.all(clients.map((c) => runWave(c, { slots, perform, confirm: true })))
    waves++
    const jobs = responses.flatMap((r) => r.jobs)
    assert.ok(jobs.length > 0, 'Stalled fleet')
    for (const job of jobs) {
      assert.ok(job.checked && job.current, 'Missing confirmation ' + JSON.stringify(job))
      assert.ok(!runs.has(job.run))
      runs.add(job.run)
      confirmed++
      const item = truth.get(job.task)
      if (item.i % 29 === 0 && !rejected.has(job.task)) {
        assert.equal(job.verdict, 'fail')
        assert.equal(job.state, 'blocked')
        assert.equal(job.accepted, false)
        rejected.add(job.task)
        await api.send('work.revise', {
          action: 'reopen',
          id: job.task,
          expected: job.version,
          reason: 'Recheck against the independent total.',
        })
        continue
      }
      assert.equal(job.verdict, 'pass')
      assert.equal(job.accepted, item.i % 17 !== 0)
      if (item.i % 17 === 0) {
        assert.equal(job.state, 'review')
        const record = await api.send('run', { id: job.run }, 'demo.reviewer')
        assert.equal(record.artifact.output, item.expected)
        await api.send(
          'work.review',
          {
            task: job.task,
            run: job.run,
            expected: job.version,
            decision: 'accept',
            reason: 'Fixture reproduced the total.',
          },
          'demo.reviewer',
        )
        reviews++
      }
      assert.ok(!accepted.has(job.task))
      accepted.set(job.task, job.run)
    }
  }
  const elapsed = performance.now() - start
  const wire = {}
  for (const [name, { times, tx, rx }] of tracked)
    wire[name] = {
      requests: times.length,
      tx,
      rx,
      p50: quantile(times, 0.5),
      p95: quantile(times, 0.95),
      p99: quantile(times, 0.99),
    }
  assert.equal(confirmed, total + rejected.size)
  assert.equal(executions, confirmed)
  assert.equal(reviews, Math.ceil(total / 17))
  assert.equal(dropped, Math.ceil(total / 73))
  assert.equal(rejected.size, Math.ceil(total / 29))
  const summary = await api.send('workspace')
  assert.equal(summary.budget.active, 0)
  // Reconcile the ledger for every operation after the timed interval. Never
  // infer a decision from a successful request or just the returned grade.
  const list = Array.from(accepted)
  for (let i = 0; i < list.length; i += runners) {
    await Promise.all(
      list.slice(i, i + runners).map(async ([task, run], j) => {
        const item = truth.get(task)
        await clients[j].evidence(run, {
          expect: {
            grade: 'pass',
            current: true,
            accepted: true,
            independent: item.i % 17 === 0,
            task,
            suite: item.suite,
            suite_digest: item.digest,
            output_digest: await digestJson({ output: item.expected }),
          },
        })
      }),
    )
  }
  const context = {}
  let encode
  try {
    encode = createRequire(import.meta.url)('gpt-tokenizer/encoding/o200k_base').encode
  } catch {}
  for (const lease of leaseSamples) {
    const [brief, task] = await clients[0].readMany([
      { op: 'brief', input: { id: lease.task } },
      { op: 'task', input: { id: lease.task } },
    ])
    for (const [name, record] of Object.entries({ model: assignmentBrief(lease), lease, brief, task })) {
      const str = JSON.stringify(record)
      const stat = (context[name] ??= { sizes: [], counts: [] })
      stat.sizes.push(Buffer.byteLength(str))
      if (encode) stat.counts.push(encode(str).length)
    }
  }
  for (const [name, { sizes, counts }] of Object.entries(context))
    context[name] = {
      n: sizes.length,
      medianBytes: quantile(sizes, 0.5),
      medianTokens: encode ? quantile(counts, 0.5) : null,
    }
  console.log(
    JSON.stringify(
      {
        system:
          'Local workerd HTTP, SQLite Durable Object, fixture identity and reviews, real JSON calculations and ES256 receipts. No model or production traffic. Timed SDK traffic excludes provisioning and final audit.',
        runners,
        width,
        total,
        peak,
        waves,
        executions,
        dropped,
        rejected: rejected.size,
        reviewed: reviews,
        confirmed,
        accepted: accepted.size,
        audited: list.length,
        elapsedMs: Math.round(elapsed),
        acceptedPerSecond: Number(((1000 * total) / elapsed).toFixed(2)),
        wire,
        tokenizer: encode ? 'o200k_base' : null,
        context,
      },
      null,
      2,
    ),
  )
} finally {
  await server.dispose()
}
