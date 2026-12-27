// Local workerd and the release kit. Synthetic data only. Each reduction
// uses the outputs of the exact accepted runs named in its assignment.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import { http, org, runtime } from '../test/runtime.mjs'
import {
  Poggle,
  runWave,
  digestJson,
  verifyResultFile,
  resultSummary,
} from '../generated/site/skills/poggle/scripts/poggle.mjs'

const width = Number(process.argv[2] ?? 8)
const delayMs = Number(process.argv[3] ?? 0)
assert.ok(Number.isInteger(delayMs) && delayMs >= 0 && delayMs <= 500)
assert.ok(Number.isInteger(width) && width >= 2 && width <= 16)
const nodes = width ** 3 + width ** 2 + width + 1
const service = await runtime({ artifact: process.env.EDGE_BUNDLE })
try {
  const api = http(service)
  const { id: project } = await api.send('project.create', {
    name: 'Reconcile',
    goal: 'Compute a verified sum across each partition.',
    maxActive: 64,
  })
  await api.send('policy.save', {
    expected: 0,
    values: { humanReview: false, maxActive: 64, maxPerActor: 16, leaseSeconds: 300 },
  })
  const version = {
    title: 'Counts',
    body: JSON.stringify(Array.from({ length: 24 }, (_, i) => i + 1)),
    project,
  }
  const source = await api.send('note.save', { ...version, expected: 0 })
  const totals = new Map(),
    verified = new Map(),
    clients = []
  const requests = {}
  let phase = 'plan'
  const fetch = async (url, options) => {
    if (delayMs && phase.startsWith('archive-'))
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    const res = await service.dispatchFetch(url, { ...options, redirect: 'manual' })
    const metric = (requests[phase] ??= { count: 0, requestBytes: 0, responseBytes: 0 })
    metric.count++
    metric.requestBytes += Buffer.byteLength(options.body ?? '')
    const data = await res.text()
    metric.responseBytes += Buffer.byteLength(data)
    return new Response(data || null, { status: res.status, headers: res.headers })
  }
  for (let index = 0; index < 4; index++) {
    const grant = await api.grant(project, 'Reducer ' + index, ['read', 'work'])
    clients.push(new Poggle({ org, project, actor: grant.grant.actor, token: grant.secret, fetch }))
  }
  const grant = await api.grant(project, 'Inspection', ['read'])
  // Obtain the fixture key through an independent signed-in operator.
  const pin = (await api.send('proof.key')).keys[0].kid
  const reader = (transport) =>
    new Poggle({ org, project, token: grant.secret, actor: grant.grant.actor, fetch, pin, transport })
  const expectedChildren = new Map()
  const slots = Array.from({ length: 16 }, () => ({}))
  let previous = []
  const start = performance.now()
  for (let level = 0; level <= 3; level++) {
    const expected = ((24 * 25) / 2) * width ** level
    const suite = 'sum-' + level
    await api.send('suite.publish', {
      project,
      expected: 0,
      slug: suite,
      name: 'Layer ' + level,
      cases: [{ key: 'total', expected }],
    })
    const count = width ** (3 - level)
    const current = []
    for (let pos = 0; pos < count; pos += 100) {
      const planned = Array.from({ length: Math.min(100, count - pos) }, (_, j) => {
        const i = pos + j
        return {
          title: 'Reconcile partition ' + level + '-' + i,
          acceptance: 'Sum the partition.',
          suite,
          review: false,
          notes: level ? [] : [source.id],
          requires: previous.slice(i * width, (i + 1) * width),
          tokens: 64,
          cents: 1,
        }
      })
      const plan = await api.send('work.plan', { project, tasks: planned })
      for (const [j, row] of plan.tasks.entries()) {
        current.push(row.id)
        expectedChildren.set(row.id, planned[j].requires)
      }
    }
    phase = 'execute'
    async function perform(job, ctx) {
      const seen = job.prerequisites
      assert.deepEqual(seen.map(([t]) => t).sort(), [...expectedChildren.get(job.task)].sort())
      let values
      if (level)
        values = seen.map(([t, run]) => {
          assert.equal(verified.get(t), run)
          return totals.get(t)
        })
      else values = JSON.parse((await ctx.note(source.id)).body)
      const output = values.reduce((x, y) => x + y, 0)
      assert.equal(output, expected)
      totals.set(job.task, output)
      return {
        action: 'submit',
        progress: 'Summed the assigned inputs.',
        artifact: { output },
        usage: { tokens: 0, cents: 0 },
      }
    }
    let accepted = 0
    while (accepted < count) {
      const attempts = await Promise.all(
        clients
          .slice(0, Math.ceil((count - accepted) / slots.length))
          .map((c) => runWave(c, { slots, perform, confirm: true })),
      )
      const jobs = attempts.flatMap((r) => r.jobs)
      assert.ok(jobs.length)
      for (const j of jobs) {
        assert.ok(j.checked && j.current && j.accepted && j.verdict === 'pass' && !verified.has(j.task))
        verified.set(j.task, j.run)
        accepted++
      }
    }
    previous = current
  }
  const finished = performance.now()
  assert.equal(verified.size, nodes)
  const [task] = previous,
    run = verified.get(task)
  const output = totals.get(task)
  const outputDigest = await digestJson({ output })
  phase = 'trace'
  const trace = await reader('api').read('graph.trace', { root: { kind: 'task', id: task }, limit: 8 })
  const summaries = []
  for (const transport of ['api', 'mcp']) {
    phase = transport
    const then = performance.now()
    const result = await reader(transport).checkChain(task, {
      run,
      at: trace.cursor,
      outputDigest,
      maxTasks: nodes,
    })
    assert.equal(result.checked, nodes)
    assert.equal(result.edges, nodes - 1)
    assert.equal(result.passed, nodes)
    summaries.push({ ...result, ms: Math.round(performance.now() - then) })
  }
  assert.equal(summaries[0].digest, summaries[1].digest)
  const archives = []
  let snapshot
  for (const mode of ['api', 'mcp', ...(delayMs ? ['serial-api'] : [])]) {
    const baseline = mode === 'serial-api'
    const transport = baseline ? 'api' : mode
    phase = 'archive-' + mode
    const started = performance.now()
    const { file, report } = await reader(transport).exportResults(task, {
      run,
      maxTasks: nodes,
      includeOutput: true,
      ...(baseline ? { parallel: 1, pageSize: 12 } : {}),
      outputDigest,
    })
    const saved = performance.now()
    const archive = await verifyResultFile(file, {
      task,
      project,
      org,
      pin,
      run,
      outputDigest,
      maxTasks: nodes,
      requireOutput: true,
    })
    const read = performance.now()
    assert.equal(report.status, 'historical')
    assert.deepEqual(archive, report)
    assert.equal(archive.checked, nodes)
    assert.equal(archive.edges, nodes - 1)
    assert.equal(archive.digest, summaries[0].digest)
    assert.deepEqual(file.artifact, { output })
    archives.push({
      transport,
      mode,
      delayMs,
      pages: file.pages.length,
      bytes: Buffer.byteLength(JSON.stringify(file)),
      exportMs: Math.round(saved - started),
      offlineMs: Math.round(read - saved),
    })
    if (transport === 'api') snapshot = { file, report }
  }
  phase = 'invalidate'
  const changed = await api.send('note.save', { ...version, expected: 1, id: source.id, body: '[1,2,3]' })
  assert.equal(changed.affected, nodes)
  await assert.rejects(reader('api').checkChain(task, { run, at: trace.cursor, maxTasks: nodes }), {
    code: 'snapshot_changed',
  })
  await assert.rejects(reader('mcp').checkChain(task, { run, maxTasks: nodes }), { code: 'graph_mismatch' })
  assert.deepEqual(
    await verifyResultFile(snapshot.file, { task, project, org, pin, run, outputDigest, maxTasks: nodes }),
    snapshot.report,
  )
  await assert.rejects(
    reader('api').recheckResults(snapshot.file, task, { run, maxTasks: nodes, outputDigest }),
    { code: 'graph_mismatch' },
  )
  const brief = { checked: nodes, passed: nodes, edges: nodes - 1, output, digest: summaries[0].digest }
  let tokens = null
  try {
    const encode = createRequire(import.meta.url)('gpt-tokenizer/encoding/o200k_base').encode
    tokens = {
      encoding: 'o200k_base',
      brief: encode(JSON.stringify(brief)).length,
      trace: encode(JSON.stringify(trace)).length,
      archive: encode(JSON.stringify(resultSummary(snapshot.report))).length,
    }
  } catch {}
  console.log(
    JSON.stringify(
      {
        width,
        nodes,
        inputs: width ** 3 * 24,
        outputs: output,
        planAndWorkMs: Math.round(finished - start),
        chainApiMs: summaries[0].ms,
        chainMcpMs: summaries[1].ms,
        verified: nodes,
        reopened: changed.affected,
        requests,
        archives,
        tokens,
        modelCalls: 0,
      },
      null,
      2,
    ),
  )
} finally {
  await service.dispose()
}
