// Real local workerd, real task graph, synthetic arithmetic. The reader is
// a separate read-only grant. No customer data, hosted inference or traffic.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { runtime, http, org } from '../test/runtime.mjs'
import {
  Poggle,
  runWave,
  deliveryPlan,
  verifyDeliveries,
} from '../generated/site/skills/poggle/scripts/poggle.mjs'
const [count = 32, width = 12, baseline = count] = process.argv.slice(2).map(Number)
assert.ok([count, width, baseline].every(Number.isSafeInteger))
assert.ok(count >= 2 && count <= 512 && width > 1 && width <= 24 && baseline >= 0 && baseline <= count)
const m = await runtime({ artifact: process.env.EDGE_BUNDLE ?? 'dist/index.js' })
try {
  const api = http(m)
  const { id: project } = await api.send('project.create', {
    name: 'Delivery checks',
    goal: 'Review all summaries',
    maxActive: 64,
  })
  await api.send('policy.save', {
    expected: 0,
    values: { humanReview: false, maxActive: 64, maxPerActor: 16, leaseSeconds: 600 },
  })
  const pin = (await api.send('proof.key')).keys[0].kid
  const metrics = {}
  let phase = 'setup'
  const fetch = async (url, options) => {
    const res = await m.dispatchFetch(url, { ...options, redirect: 'manual' })
    const body = await res.arrayBuffer()
    const row = (metrics[phase] ??= { requests: 0, tx: 0, rx: 0 })
    row.requests++
    row.tx += Buffer.byteLength(options.body ?? '')
    row.rx += body.byteLength
    return new Response(body, { status: res.status, headers: res.headers })
  }
  const clients = []
  for (let i = 0; i < 4; i++) {
    const g = await api.grant(project, 'Worker ' + i, ['read', 'work'])
    clients.push(new Poggle({ org, project, actor: g.grant.actor, token: g.secret, pin, fetch }))
  }
  const reader = await api.grant(project, 'Selection', ['read'])
  const jobs = new Map(),
    runs = new Map(),
    values = new Map(),
    labels = new Map()
  const nodes = {}
  const targets = []
  const slots = Array.from({ length: 16 }, () => ({}))
  let parents = []
  for (const [level, size] of [width, width, count].entries()) {
    const output = width ** level
    const suite = 'sum-' + level
    await api.send('suite.publish', {
      project,
      slug: suite,
      expected: 0,
      name: 'Sum ' + level,
      cases: [{ key: 'total', expected: output }],
    })
    const layer = []
    for (let j = 0; j < size; j += 100) {
      const tasks = Array.from({ length: Math.min(size - j, 100) }, (_, i) => ({
        title: 'Result ' + level + '-' + (j + i),
        acceptance: 'Sum every required value',
        requires: parents,
        review: false,
        suite,
        tokens: 8,
        cents: 0,
      }))
      const created = await api.send('work.plan', { project, tasks })
      for (const { id } of created.tasks) {
        labels.set(id, 'n' + labels.size)
        const name = labels.get(id)
        nodes[name] = {
          requires: parents.map((p) => labels.get(p)),
          uses: { records: 1, edges: parents.length, selected: Number(level === 2) },
        }
        jobs.set(id, parents)
        layer.push(id)
      }
    }
    const perform = async (job) => {
      const needed = jobs.get(job.task)
      assert.deepEqual(job.prerequisites.map(([t]) => t).sort(), [...needed].sort())
      const sum = level
        ? job.prerequisites.reduce((s, [task, run]) => {
            assert.equal(runs.get(task), run)
            return s + values.get(task)
          }, 0)
        : 1
      assert.equal(sum, output)
      values.set(job.task, sum)
      return {
        action: 'submit',
        progress: 'Added inputs',
        artifact: { output: sum },
        usage: { tokens: 0, cents: 0 },
      }
    }
    let completed = 0
    while (completed < size) {
      const waves = await Promise.all(
        clients
          .slice(0, Math.ceil((size - completed) / 16))
          .map((c) => runWave(c, { slots, perform, confirm: true })),
      )
      const submitted = waves.flatMap((w) => w.jobs)
      assert.ok(submitted.length)
      for (const r of submitted) {
        assert.ok(r.current && r.accepted && r.checked && !runs.has(r.task))
        runs.set(r.task, r.run)
        if (level === 2) targets.push({ task: r.task, run: r.run, version: r.version })
        completed++
      }
    }
    parents = layer
  }
  const plan = {
    format: 'poggle.delivery-plan/1',
    org,
    project,
    targets,
    review: 'project',
    reproduce: 'project',
    readLimit: 256,
  }
  const { fingerprint: planPin } = await deliveryPlan(plan)
  let evidence
  const reviews = {}
  for (const transport of ['api', 'mcp']) {
    const readerClient = () =>
      new Poggle({
        org,
        project,
        token: reader.secret,
        actor: reader.grant.actor,
        fetch,
        pin,
        transport,
        timeoutMs: 60000,
      })
    if (baseline) {
      const c = readerClient()
      phase = transport + '-separate'
      const start = performance.now()
      let checked = 0,
        edges = 0
      for (const { task, run } of targets.slice(0, baseline)) {
        const { report } = await c.exportResults(task, { run })
        checked += report.checked
        edges += report.edges
      }
      reviews[phase] = { selected: baseline, checked, edges, ms: Math.round(performance.now() - start) }
    }
    const c = readerClient()
    phase = transport + '-together'
    const start = performance.now()
    const { file, report } = await c.checkDeliveries(plan, { planPin })
    const ms = Math.round(performance.now() - start)
    assert.equal(report.status, 'checked')
    assert.equal(report.selected, count)
    assert.equal(report.checked, 2 * width + count)
    assert.equal(report.edges, width ** 2 + count * width)
    assert.equal(report.checked, runs.size)
    if (evidence) assert.equal(report.evidence, evidence)
    evidence = report.evidence
    const saved = await verifyDeliveries(file, plan, { org, project, pin, planPin })
    assert.equal(saved.status, 'historical')
    assert.equal(saved.evidence, evidence)
    const { checked, edges, selected, pages } = report
    reviews[phase] = { selected, checked, edges, pages, ms, bytes: Buffer.byteLength(JSON.stringify(file)) }
  }
  console.log(JSON.stringify({ count, width, baseline, metrics, reviews, nodes }))
} finally {
  await m.dispose()
}
