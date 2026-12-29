// Run against the packaged client and Wrangler bundle. All data is
// synthetic. The fixture directs every request to an isolated workerd.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  Poggle,
  runFleet,
  runWave,
  inspectFleet,
  checkFleet,
  approvedFleetOptions,
  fleetProfileDigest,
} from '../generated/site/skills/poggle/scripts/poggle.mjs'
import { http, org, runtime } from '../test/runtime.mjs'
const [total = 256, hosts = 4, width = 8, slowMs = 100] = process.argv.slice(2).map(Number)
const mode = process.env.FLEET_MODE ?? 'pool'
const route = process.env.FLEET_ROUTE ?? 'api'
const observe = process.env.FLEET_OBSERVE ?? 'separate'
const attached = observe === 'attached'
assert.ok(observe === 'separate' || (attached && route === 'api' && mode === 'pool'))
const evidence = attached ? { observe } : {}
const detailBytes = Number(process.env.FLEET_DETAIL_BYTES ?? 0)
assert.ok(Number.isSafeInteger(detailBytes) && detailBytes >= 0 && detailBytes <= 64000)
assert.ok(['api', 'mcp'].includes(route))
const roundTripMs = Number(process.env.FLEET_RTT ?? 0)
assert.ok(Number.isInteger(roundTripMs) && roundTripMs >= 0 && roundTripMs <= 1000)
assert.ok(['pool', 'waves'].includes(mode))
assert.ok([total, hosts, width, slowMs].every(Number.isSafeInteger))
assert.ok(
  total >= 8 &&
    total <= 50000 &&
    hosts >= 1 &&
    hosts <= 32 &&
    width > 0 &&
    width <= (mode === 'pool' ? 128 : 16) &&
    hosts * width <= 1024 &&
    slowMs >= 0 &&
    slowMs <= 3000,
)
// In the mixed run each host independently reviews one of eight standards.
// Contiguous blocks of a specialty force the selector beyond the head of
// the queue. Neighboring specialists share some capacity.
const mix = Number(process.env.FLEET_SKILLS ?? 0)
assert.ok(
  mix === 0 ||
    (mode === 'pool' &&
      Number.isInteger(mix) &&
      mix >= 2 &&
      mix <= 16 &&
      width >= mix &&
      hosts >= 8 &&
      total >= width),
)
const kind = (i) => (i ? 'ledger-' + i : 'ledger')
const groups = Array.from({ length: mix }, (_, i) => ({
  slots: Math.floor(width / mix) + Number(i < width % mix),
  skills: i % 2 || i + 1 === mix ? [kind(i)] : [kind(i), kind(i + 1)],
}))
const m = await runtime({ artifact: process.env.EDGE_BUNDLE ?? 'dist/index.js' })
const dir = await mkdtemp(join(tmpdir(), 'poggle-trial-'))
const { send, grant } = http(m)
const metrics = { requests: 0, attached: 0, commands: 0, claims: 0, checks: 0, reports: 0, tx: 0, rx: 0 }
const latency = [],
  elapsed = (ms) => Math.round(ms * 100) / 100
const quantile = (numbers, q) =>
  elapsed(numbers.toSorted((a, b) => a - b)[Math.ceil(q * numbers.length) - 1] ?? 0)
async function transport(url, opts) {
  const at = performance.now()
  const r = JSON.parse(opts.body)
  metrics.requests++
  metrics.tx += Buffer.byteLength(opts.body)
  // Count operations behind each transport, including MCP discovery.
  let commands = r.commands ?? [r]
  if (r.jsonrpc) {
    const { name, arguments: args } = r.params ?? {}
    const op =
      name === 'claim' ? 'work.claim' : name === 'report' ? 'work.step' : name === 'view' ? args.view : name
    commands =
      r.method !== 'tools/call'
        ? []
        : op === 'batch'
          ? args.input.queries.map((q) => ({ op: q.view }))
          : [{ op }]
  }
  for (const c of commands) {
    metrics.commands++
    if (c.op === 'work.step') metrics.reports++
    else if (c.op === 'work.claim') metrics.claims++
    else if (c.op === 'attestation') metrics.checks++
  }
  if (roundTripMs) await delay(Math.floor(roundTripMs / 2))
  const reply = await m.dispatchFetch(url, { ...opts, redirect: 'manual' })
  const body = await reply.arrayBuffer()
  if (new URL(url).pathname === '/api/v1/reports' && reply.ok) {
    assert.ok(attached)
    const { data } = JSON.parse(Buffer.from(body).toString())
    assert.equal(data.evidence.length, commands.length)
    for (const row of data.evidence) {
      assert.equal(row?.status, 200)
      assert.ok(!Object.hasOwn(row.data.record, 'artifact'))
      metrics.checks++
      metrics.attached++
      metrics.commands++
    }
    assert.equal(data.signing.status, 200)
    metrics.commands++
  }
  if (roundTripMs) await delay(Math.ceil(roundTripMs / 2))
  metrics.rx += body.byteLength
  latency.push(performance.now() - at)
  return new Response(body, { status: reply.status, headers: reply.headers })
}
try {
  const { id: project } = await send('project.create', {
    name: 'Daily reconciliation',
    goal: 'Reconcile every ledger entry.',
    maxActive: hosts * width,
  })
  await send('policy.save', {
    expected: 0,
    values: { maxActive: hosts * width, maxPerActor: width, leaseSeconds: 600, humanReview: false },
  })
  const pins = []
  const target = (i) => 1024 + ((i * 5) % 8) * 173
  for (let i = 0; i < 8; i++) {
    const slug = 'batch-' + i
    const { digest } = await send('suite.publish', {
      project,
      slug,
      expected: 0,
      name: 'Balance ' + i,
      cases: [{ key: 'total', expected: target(i) }],
    })
    pins.push({ slug, digest })
  }
  await send('suite.publish', {
    project,
    slug: 'off-policy',
    expected: 0,
    name: 'Other',
    cases: [{ key: 'off', expected: 0 }],
  })
  const template = {
    title: 'Calculate a ledger balance',
    acceptance: 'Return sum of signed entries',
    skill: 'ledger',
    tokens: 1,
    cents: 0,
    review: false,
  }
  const controls = (
    await send('work.plan', {
      project,
      tasks: [
        { title: 'No skill', acceptance: 'Keep unassigned', suite: pins[0].slug, priority: 4 },
        { ...template, suite: 'off-policy', priority: 4 },
        { ...template, suite: 'batch-0', skill: 'specialist', priority: 4 },
        { ...template, review: true, priority: 4 },
      ],
    })
  ).tasks
  const expected = new Map()
  let seed = 182736
  function random() {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed
  }
  for (let i = 0; i < total; i += 100) {
    const tasks = []
    const final = []
    for (let j = i; j < Math.min(total, i + 100); j++) {
      const entries = Array.from({ length: 23 }, () => (random() % 4095) - 2047)
      entries.splice(random() % 24, 0, target(j) - entries.reduce((s, n) => s + n, 0))
      const review = j % 37 === 0,
        corrupt = j % 31 === 0
      const skill = kind(Math.floor((j * mix) / total))
      tasks.push({ ...template, skill, suite: pins[j % 8].slug, brief: JSON.stringify(entries), review })
      final.push({
        state: corrupt ? 'blocked' : review ? 'review' : 'accepted',
        corrupt,
        slow: j % 16 === 0,
        truth: target(j),
        skill,
        suite: pins[j % 8].slug,
      })
    }
    const added = await send('work.plan', { project, tasks })
    added.tasks.forEach((t, index) => expected.set(t.id, final[index]))
  }
  const grants = []
  for (let i = 0; i < hosts; i++) grants.push(await grant(project, 'Worker ' + i, ['read', 'work']))
  const base = { org, project, transport: route, fetch: transport, timeoutMs: 60000, attempts: 1 }
  const { fingerprint: pin } = await new Poggle({ ...base, token: grants[0].secret }).doctor()
  for (const k of Object.keys(metrics)) metrics[k] = 0
  latency.length = 0
  const started = new Set(),
    observed = new Map(),
    runs = new Set()
  const tally = { accepted: 0, blocked: 0, review: 0 },
    busy = new Set()
  let peakCallbacks = 0,
    peakInFlight = 0
  const perform = async (job, ctx) => {
    const spec = expected.get(job.task)
    assert.ok(spec && !started.has(job.task))
    assert.equal(job.skill, spec.skill)
    started.add(job.task)
    busy.add(job.session)
    peakCallbacks = Math.max(peakCallbacks, busy.size)
    peakInFlight = Math.max(peakInFlight, started.size - observed.size)
    const entries = JSON.parse(job.brief)
    assert.ok(entries.length === 24 && entries.every(Number.isSafeInteger))
    const net = entries.reduce((s, n) => s + n, 0)
    assert.equal(net, spec.truth)
    if (slowMs && spec.slow) await delay(slowMs, undefined, { signal: ctx.signal })
    busy.delete(job.session)
    // Optional deterministic ledger attachment. Only the total is graded,
    // but the signature and the local digest must cover the whole result.
    const output = net + (spec.corrupt ? 1 : 0)
    const ledger = detailBytes
      ? job.brief.repeat(Math.ceil(detailBytes / job.brief.length)).slice(0, detailBytes)
      : null
    return {
      action: 'submit',
      progress: 'Reconciled 24 ledger lines.',
      artifact: ledger ? { outputs: { total: output, ledger } } : { output },
      usage: { tokens: 0, cents: 0 },
    }
  }
  function onOutcome(row) {
    const spec = expected.get(row.task)
    assert.ok(spec && !observed.has(row.task) && !runs.has(row.run))
    assert.equal(row.checked, true)
    assert.equal(row.accepted, spec.state === 'accepted')
    assert.equal(row.state, spec.state)
    observed.set(row.task, row.run)
    runs.add(row.run)
    tally[row.state]++
  }
  const start = performance.now()
  const report = await Promise.all(
    grants.map(async ({ secret: token }, i) => {
      const client = new Poggle({ ...base, token, pin })
      const slots = Array.from({ length: width }, () => ({ skills: ['ledger'] }))
      let options = { slots, match: { suites: pins }, perform, ...evidence }
      if (mix) {
        const suite = pins[i % 8]
        const plan = {
          type: 'poggle.fleet.v2',
          org,
          project,
          team: null,
          profile: 'ledger-v1',
          transport: route,
          ...evidence,
          suite,
          groups,
          maxJobs: total,
          maxWallMs: 3600000,
        }
        const approval = { profilePin: await fleetProfileDigest(plan) }
        const preview = await checkFleet(client, plan, approval)
        assert.equal(preview.observe, evidence.observe)
        assert.equal(preview.requested, Math.min(width, 16))
        assert.equal(
          preview.matched,
          preview.groups.reduce((n, g) => n + g.matched, 0),
        )
        const config = await approvedFleetOptions(client, plan, approval)
        options = {
          ...config,
          perform: async (job, ctx) => {
            assert.equal(expected.get(job.task)?.suite, suite.slug)
            return perform(job, ctx)
          },
        }
      }
      if (mode === 'waves') {
        let completed = 0
        for (let offset = 0; offset < total; offset += width) {
          const wave = await runWave(client, { ...options, confirm: true })
          if (!wave.jobs.length) break
          wave.jobs.forEach(onOutcome)
          completed += wave.jobs.length
        }
        return { completed }
      }
      const path = join(dir, 'host-' + i + '.sqlite')
      const result = await runFleet(client, {
        ...options,
        path,
        profile: 'ledger-v1',
        ...(process.env.REFILL_MS ? { refillMs: Number(process.env.REFILL_MS) } : {}),
        maxJobs: total,
        maxWallMs: 3600000,
        onOutcome,
      })
      assert.ok(!result.callbackFailed && !result.pending && !result.unconfirmed, JSON.stringify(result))
      assert.equal((await inspectFleet(path)).pending, 0)
      return { completed: result.completed, bytes: (await stat(path)).size }
    }),
  )
  const ms = performance.now() - start
  assert.equal(started.size, total)
  assert.equal(observed.size, total)
  assert.equal(runs.size, total)
  assert.equal(metrics.reports, total)
  assert.equal(metrics.checks, total)
  assert.equal(metrics.attached, attached ? total : 0)
  assert.equal(tally.blocked, Math.ceil(total / 31))
  assert.equal(tally.review, Math.ceil(total / 37) - Math.ceil(total / (31 * 37)))
  for (const { id } of controls) {
    const info = await send('brief', { id })
    assert.equal(info.state, 'queued')
  }
  console.log(
    JSON.stringify(
      {
        mode,
        route,
        observe,
        roundTripMs,
        detailBytes,
        ...(mix ? { groupsPerHost: mix, profileVersion: 2, standards: 8 } : {}),
        total,
        hosts,
        width,
        slowMs,
        refillMs: mode === 'pool' ? Number(process.env.REFILL_MS ?? 90) : null,
        elapsedMs: elapsed(ms),
        jobsPerSecond: elapsed((total * 1000) / ms),
        syntheticLedgerLines: total * 24,
        peakCallbacks,
        peakInFlight,
        tally,
        controls: controls.length,
        modelTokens: 0,
        metrics,
        p50Ms: quantile(latency, 0.5),
        p95Ms: quantile(latency, 0.95),
        perJob: {
          requests: elapsed(metrics.requests / total),
          bytes: Math.round((metrics.rx + metrics.tx) / total),
        },
        hostsCompleted: report.map((r) => r.completed),
        journalBytes: report.reduce((s, r) => s + (r.bytes || 0), 0),
      },
      null,
      2,
    ),
  )
} finally {
  await m.dispose()
  await rm(dir, { recursive: true, force: true })
}
