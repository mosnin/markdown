// End-to-end workerd exercise with synthetic ledgers. One shared predecessor,
// a versioned note per partition and two rulesets. Inject known failures, holds
// and undecided work. No external calls, live grants or inference.
import { strict as assert } from 'node:assert'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { runtime, http, org } from '../test/runtime.mjs'
import { Poggle, runCommand, runWave } from '../generated/site/skills/poggle/scripts/poggle.mjs'

const count = Number(process.argv[2] ?? 128),
  delay = Number(process.argv[3] ?? 0)
assert.ok(Number.isInteger(count) && count >= 16 && count <= 8192 && count % 16 === 0)
assert.ok(Number.isInteger(delay) && delay >= 0 && delay <= 150)
const service = await runtime({ artifact: process.env.EDGE_BUNDLE })
const dir = await mkdtemp(join(tmpdir(), 'poggle-grades-'))
const counters = {}
let phase = 'setup'
const fetch = async (url, opts) => {
  const m = (counters[phase] ??= { requests: 0, received: 0, sent: 0 })
  m.requests++
  m.sent += Buffer.byteLength(opts.body ?? '')
  if (delay && phase.startsWith('compare')) await new Promise((resolve) => setTimeout(resolve, delay))
  const r = await service.dispatchFetch(url, { ...opts, redirect: 'manual' })
  const body = await r.text()
  m.received += Buffer.byteLength(body)
  return new Response(body || null, { status: r.status, headers: r.headers })
}
const output = {}
try {
  const api = http(service)
  const { id: project } = await api.send('project.create', {
    name: 'Reconciliation',
    goal: 'Compare ledgers with the approved control.',
    maxActive: 64,
  })
  await api.send('policy.save', {
    expected: 0,
    values: { humanReview: false, maxPerActor: 16, maxActive: 64, leaseSeconds: 300 },
  })
  const pin = (await api.send('proof.key')).keys[0].kid
  const make = (g, transport = 'api') =>
    new Poggle({ org, project, transport, pin, actor: g.grant.actor, token: g.secret, fetch })
  const clients = []
  for (let i = 0; i < 4; i++)
    clients.push(make(await api.grant(project, 'Partition ' + i, ['read', 'work'])))
  const inspector = await api.grant(project, 'Verification', ['read'])
  const notes = []
  for (let i = 0; i < 8; i++) {
    const rows = Array.from({ length: 20 + i }, (_, j) => j + i)
    const confirmed = rows.reduce((x, n) => x + n, 0)
    notes.push(
      await api.send('note.save', {
        project,
        expected: 0,
        title: 'Balance ' + i,
        body: JSON.stringify({ rows, confirmed, label: 'Internal ledger α' }),
      }),
    )
  }
  const control = 'EUR'
  const usage = { tokens: 0, cents: 0 }
  await api.send('suite.publish', {
    project,
    expected: 0,
    name: 'Currency',
    slug: 'currency',
    cases: [{ key: 'unit', expected: control }],
  })
  const {
    tasks: [root],
  } = await api.send('work.plan', {
    project,
    tasks: [
      {
        title: 'Fix the reporting currency',
        acceptance: 'Use the approved unit.',
        review: false,
        suite: 'currency',
      },
    ],
  })
  const {
    leases: [lease],
  } = await clients[0].claim({ task: root.id }, { key: crypto.randomUUID() })
  const prior = await clients[0].report(
    {
      task: root.id,
      session: lease.session,
      action: 'submit',
      progress: 'Approved unit',
      artifact: { output: control },
      usage,
    },
    { key: crypto.randomUUID() },
  )
  assert.equal(prior.state, 'accepted')
  const editions = {}
  const criterion = (id, check, weight = 1, gate = true) => ({
    id,
    check,
    name: id,
    description: 'Check ' + id,
    weight,
    gate,
  })
  for (const slug of ['currency-total', 'interpretation']) {
    const criteria = [
      criterion('sum', {
        type: 'matches_input',
        source: 'output',
        pointer: '/sum',
        from: 'note',
        at: '/confirmed',
      }),
      criterion('currency', { type: 'contains', source: 'result', value: control }),
      criterion('unit', { type: 'json_equals', source: 'output', pointer: '/unit', value: control }, 8),
      criterion('final', { type: 'excludes', source: 'output', value: 'draft' }, 8, false),
    ]
    if (slug === 'interpretation') criteria.push(criterion('meaning', { type: 'semantic' }))
    const rubric = { id: 'balance', name: 'Balance', version: 1, threshold: 90, criteria }
    const version = await api.send('suite.publish', {
      project,
      expected: 0,
      name: 'Check ' + slug,
      slug,
      cases: [{ key: 'settle', must: true, grader: { kind: 'agent_core', rubric } }],
    })
    editions[slug] = version.digest
  }
  const planned = new Map()
  const start = performance.now()
  const kinds = ['failure', 'hold', 'review']
  for (let i = 0; i < count; i += 100) {
    const tasks = Array.from({ length: Math.min(100, count - i) }, (_, j) => {
      const k = i + j,
        kind = kinds[k % 16] ?? 'pass'
      return {
        title: 'Reconcile ' + k,
        acceptance: 'Sum all assigned rows.',
        review: kind === 'review',
        suite: kind === 'hold' ? 'interpretation' : 'currency-total',
        notes: [notes[k % 8].id],
        requires: [root.id],
        tokens: 64,
        cents: 1,
      }
    })
    const result = await api.send('work.plan', { project, tasks })
    for (const [j, t] of result.tasks.entries())
      planned.set(t.id, { kind: kinds[(i + j) % 16] ?? 'pass', suiteDigest: editions[tasks[j].suite] })
  }
  phase = 'execute'
  const then = performance.now()
  const slots = Array.from({ length: 16 }, () => ({}))
  const checks = [],
    jobs = new Set()
  async function perform(job, ctx) {
    assert.equal(job.prerequisites[0][1], prior.run)
    assert(!jobs.has(job.task))
    jobs.add(job.task)
    const { rows } = JSON.parse((await ctx.note(job.notes[0][0])).body)
    const sum = rows.reduce((total, n) => total + n, 0) + (planned.get(job.task).kind === 'failure' ? 1 : 0)
    return {
      action: 'submit',
      progress: 'Added all rows.',
      usage,
      artifact: { output: { unit: control, sum } },
    }
  }
  while (checks.length < count) {
    const waves = await Promise.all(
      clients
        .slice(0, Math.ceil((count - checks.length) / 16))
        .map((c) => runWave(c, { slots, perform, confirm: true })),
    )
    const rows = waves.flatMap((w) => w.jobs)
    assert.ok(rows.length)
    for (const j of rows) {
      const { kind, suiteDigest } = planned.get(j.task)
      assert.ok(j.current && j.checked && j.run, JSON.stringify(j))
      assert.equal(j.accepted, kind === 'pass')
      checks.push({ task: j.task, run: j.run, suiteDigest, requireAccepted: false })
    }
  }
  assert.equal(jobs.size, count)
  output.planMs = Math.round(then - start)
  output.executeMs = Math.round(performance.now() - then)
  function validate(r, c) {
    const { kind } = planned.get(c.task)
    assert.equal(r.run, c.run)
    assert.equal(r.task, c.task)
    assert.equal(r.accepted, kind === 'pass')
    assert.equal(r.grade, kind === 'failure' ? 'fail' : kind === 'hold' ? 'hold' : 'pass')
    assert.equal(r.assessment, kind === 'failure' ? 'fail' : kind === 'hold' ? 'review' : 'pass')
    assert.equal(r.score, kind === 'failure' ? 94.4 : kind === 'hold' ? null : 100)
    assert.equal(r.inputs, 2)
    assert.ok(r.expires > Date.now())
    return r.packetDigest
  }

  const expected = new Map()
  const sample = checks.slice(0, 64)
  const measure = async (name, fn) => {
    phase = name
    const t = performance.now()
    const result = await fn()
    counters[name].ms = Math.round(performance.now() - t)
    return result
  }
  for (const transport of ['api', 'mcp']) {
    const reader = make(inspector, transport)
    if (transport === 'mcp') await reader.read('focus', { limit: 1 })
    // Match concurrency and checks when comparing individual and grouped calls.
    for (const method of ['individual', 'batch']) {
      await measure('compare-' + transport + '-' + method, async () => {
        for (let i = 0; i < sample.length; i += 16) {
          const group = sample.slice(i, i + 16)
          const replies =
            method === 'individual'
              ? await Promise.all(
                  group.map(async ({ run, ...expect }) => (await reader.checkRubric(run, expect)).report),
                )
              : (await reader.checkRubrics(group)).map((row) => {
                  if (row.status === 'rejected') throw row.reason
                  return row.value
                })
          replies.forEach((r, j) => {
            const digest = validate(r, group[j])
            if (expected.has(r.run)) assert.equal(digest, expected.get(r.run))
            expected.set(r.run, digest)
          })
        }
      })
    }
    await measure('full-' + transport, async () => {
      for (let i = 0; i < checks.length; i += 64) {
        const group = checks.slice(i, i + 64)
        const replies = await reader.checkRubrics(group)
        assert.equal(replies.length, group.length)
        for (const [j, row] of replies.entries()) {
          if (row.status === 'rejected') throw row.reason
          const digest = validate(row.value, group[j])
          if (transport === 'api') expected.set(row.value.run, digest)
          else assert.equal(digest, expected.get(row.value.run))
        }
      }
    })
  }
  const reader = make(inspector)
  phase = 'cli'
  const summary = await runCommand(reader, ['check-rubrics'], [JSON.stringify({ checks: sample })])
  const n = sample.length / 16
  assert.deepEqual(
    [summary.passed, summary.failed, summary.held, summary.pending, summary.unavailable],
    [13 * n, n, n, n, 0],
  )
  assert(!JSON.stringify(summary).includes(control))
  output.summary = summary
  try {
    const encode = createRequire(import.meta.url)('gpt-tokenizer/encoding/o200k_base').encode
    output.summaryTokens = encode(JSON.stringify(summary)).length
  } catch {}
  for (const kind of [...kinds, 'pass']) {
    const { run, ...exp } = checks.find((c) => planned.get(c.task).kind === kind)
    const path = join(dir, kind + '.json')
    const r = await runCommand(reader, ['export-rubric', run, path], [JSON.stringify(exp)])
    const sha = createHash('sha256')
      .update(await readFile(path))
      .digest('hex')
    assert.equal(sha, expected.get(run))
    assert.equal(sha, r.packetDigest)
    if (process.env.AGENT_CORE_PRO) {
      const p = spawnSync(
        process.env.PYTHON ?? 'python3',
        [
          '-B',
          join(process.env.AGENT_CORE_PRO, 'agent_core.py'),
          'grade',
          path,
          '--sha256',
          sha,
          '--judge',
          'deterministic',
          '--ci',
        ],
        { encoding: 'utf8' },
      )
      assert.equal(p.status, kind === 'failure' ? 1 : kind === 'hold' ? 3 : 0, p.stderr)
      const actual = JSON.parse(p.stdout)
      assert.equal(actual.packet_sha256, sha)
      assert.equal(actual.verdict, r.assessment)
      assert.equal(actual.score, r.score)
      output.reference = (output.reference ?? 0) + 1
    }
  }
  phase = 'reopen'
  const reopened = await api.send('note.save', {
    id: notes[0].id,
    expected: 1,
    title: 'Balance 0',
    project,
    body: '{"confirmed":1,"rows":[1]}',
  })
  const stale = await reader.checkRubrics(sample)
  const invalid = stale.filter((r) => r.status === 'rejected')
  assert.equal(invalid.length, sample.length / 8)
  for (const item of invalid) assert.equal(item.reason.code, 'evidence_mismatch')
  output.reopened = reopened.affected
  output.stoppedInSample = invalid.length
  console.log(
    JSON.stringify(
      { count, sample: sample.length, delay, verified: expected.size, ...output, counters, modelCalls: 0 },
      null,
      2,
    ),
  )
} finally {
  await service.dispose()
  await rm(dir, { recursive: true, force: true })
}
