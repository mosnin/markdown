import { test, before, after } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { http, org, runtime } from './runtime.mjs'
import { Poggle, runWave, digestJson } from '../sdk/client.mjs'

let m, api, project, runner
before(async () => {
  m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  api = http(m)
  project = (await api.send('project.create', { name: 'Measured work', goal: 'Compare tested outputs' })).id
  runner = await api.grant(project, 'Ledger runner', ['read', 'work', 'plan', 'verify'])
  await api.send('policy.save', {
    expected: 0,
    values: { allowPlanning: true, maxPerActor: 8, maxActive: 20, leaseSeconds: 60 },
  })
  await api.send('suite.publish', {
    project,
    name: 'Total',
    slug: 'total',
    expected: 0,
    cases: [{ key: 'sum', expected: 42 }],
  })
})
after(async () => {
  await m?.dispose()
})
const send = (url, opts) => m.dispatchFetch(url, { ...opts, redirect: 'manual' })
const client = (options = {}) => new Poggle({ token: runner.secret, project, org, fetch: send, ...options })
const id = () => crypto.randomUUID()
const accept = { title: 'Recount sales', acceptance: 'Return the exact sum in USD', suite: 'total' }
const output = (n) => ({
  action: 'submit',
  progress: 'Computed the sum from the pinned note.',
  usage: { tokens: 18, cents: 2 },
  artifact: { output: n },
})

test('scope pins protect a runner during credential rotation and crossed workspaces', async () => {
  const c = client()
  const f = await c.focus()
  assert.equal(f.actor, runner.grant.actor)
  assert.equal(c.actor, f.actor)
  assert.ok(!JSON.stringify(c).includes(runner.secret))
  await assert.rejects(client({ org: 'org_wrong' }).focus(), { code: 'workspace_changed' })
  await assert.rejects(client({ project: 'prj_elsewhere' }).focus(), { code: 'scope_changed' })
  await assert.rejects(client({ actor: 'agent:wrong' }).focus(), { code: 'scope_changed' })
  const other = await api.grant(project, 'Independent')
  let credential = runner.secret
  const x = client({ token: () => credential })
  await x.focus()
  credential = other.secret
  await assert.rejects(x.claim({}, { key: id() }), { code: 'scope_changed' })
  await assert.rejects(c.plan([accept]), { code: 'key_required' })
  assert.equal((await c.read('work')).items.length, 0)
})

test('an interrupted response commits once, recovers a durable receipt and drains cursor pages', async () => {
  const attempts = [],
    writes = []
  let fail = true
  const c = client({
    onWrite: (meta) => writes.push(meta),
    fetch: async (url, opts) => {
      const res = await send(url, opts)
      if (JSON.parse(opts.body).op === 'work.plan') {
        attempts.push([opts.body, opts.headers['idempotency-key']])
        if (fail) {
          fail = false
          await res.text()
          throw Error('transport dropped')
        }
      }
      return res
    },
  })
  const start = await c.focus(),
    key = id()
  const one = await c.plan([accept], { key })
  assert.equal(attempts.length, 2)
  assert.deepEqual(attempts[0], attempts[1])
  assert.equal(writes.length, 1)
  assert.equal(writes[0].hash, await digestJson(JSON.parse(attempts[0][0])))
  assert.deepEqual((await c.receipt(key)).result, one)
  assert.equal((await c.read('work')).items.length, 1)
  await assert.rejects(c.plan([{ ...accept, title: 'New task' }], { key }), { code: 'key_reused' })
  const { jobs } = await runWave(c, { confirm: true, perform: () => output(42) })
  assert.equal(jobs[0].task, one.tasks[0].id)
  assert.equal(jobs[0].verdict, 'pass')
  assert.equal(jobs[0].state, 'review')
  assert.equal(jobs[0].checked, true)
  assert.equal(jobs[0].accepted, false)
  const pages = []
  for await (const page of c.changes(start.cursor, { limit: 1 })) pages.push(page)
  assert.ok(pages.length >= 4)
  assert.ok(pages.every((p, i) => !i || p.cursor > pages[i - 1].cursor))
  assert.equal(pages.at(-1).more, false)
  const current = await c.evidence(jobs[0].run)
  await assert.rejects(c.evidence(jobs[0].run, { expect: { accepted: true } }), {
    code: 'evidence_mismatch',
  })
  await assert.rejects(c.evidence(jobs[0].run, { pin: 'wrong' }), { code: 'invalid_attestation' })
  await api.send(
    'work.review',
    {
      task: jobs[0].task,
      expected: jobs[0].version,
      decision: 'accept',
      reason: 'Reproduced the total.',
      run: jobs[0].run,
    },
    'demo.reviewer',
  )
  const verified = await c.evidence(jobs[0].run, {
    pin: current.fingerprint,
    expect: { grade: 'pass', task: one.tasks[0].id, independent: true, current: true, accepted: true },
  })
  assert.notEqual(verified.claims.decision_digest, current.claims.decision_digest)
})
test('bounded parallel wave renews, reads pinned inputs, ties failures to a record and blocks executor exceptions', async () => {
  const note = await api.send('note.save', { expected: 0, project, title: 'Sales', body: '[17,25]' })
  const c = client()
  const candidates = await c.plan(
    [
      { ...accept, notes: [note.id], skill: 'arithmetic' },
      { ...accept, skill: 'bad' },
      { ...accept, skill: 'throws' },
    ],
    { key: id() },
  )
  let renewals = 0,
    active = 0,
    maxActive = 0
  const pooled = client({
    fetch: async (url, opts) => {
      if (JSON.parse(opts.body).input?.action === 'heartbeat') renewals++
      return send(url, opts)
    },
  })
  const slots = ['arithmetic', 'bad', 'throws'].map((skill) => ({ skills: [skill] }))
  const wave = await runWave(pooled, {
    slots,
    confirm: true,
    heartbeatMs: 1000,
    perform: async (job, ctx) => {
      active++
      maxActive = Math.max(active, maxActive)
      try {
        assert.equal(job.task, candidates.tasks[job.slot].id)
        if (job.slot === 2) throw Error('never reveal this exception')
        if (job.slot === 1) return output(4)
        await assert.rejects(ctx.note('other'), { code: 'unknown_input' })
        const n = await ctx.note(note.id)
        const sample = JSON.parse(n.body)
        ctx.usage({ tokens: 2, cents: 1 })
        await ctx.checkpoint('Two rows located.', 'Recalculate.')
        await delay(1250)
        assert.equal(ctx.remaining().tokens, job.limits.tokens - 2)
        return output(sample.reduce((x, y) => x + y, 0))
      } finally {
        active--
      }
    },
  })
  assert.ok(maxActive >= 2)
  assert.equal(wave.jobs.length, 3)
  assert.ok(renewals >= 1)
  for (const r of wave.jobs) assert.equal(r.error, undefined)
  assert.deepEqual(
    wave.jobs.map((j) => j.state),
    ['review', 'blocked', 'blocked'],
  )
  assert.equal(wave.jobs[1].verdict, 'fail')
  assert.equal(wave.jobs[1].checked, true)
  const task = await c.read('task', { id: wave.jobs[2].task })
  assert.ok(!JSON.stringify(task).includes('never reveal'))
  assert.equal(task.checkpoints[0].kind, 'block')
  const job = wave.jobs[0]
  await api.send(
    'work.review',
    {
      task: job.task,
      run: job.run,
      expected: job.version,
      decision: 'accept',
      reason: 'Verified independently.',
    },
    'demo.reviewer',
  )
  const next = (await c.plan([{ ...accept, requires: [job.task] }], { key: id() })).tasks[0]
  const successor = await runWave(c, {
    task: next.id,
    perform: async (_, ctx) => {
      const previous = await ctx.prerequisite(job.task)
      return output(previous.record.artifact.output)
    },
  })
  assert.equal(successor.jobs[0].verdict, 'pass')
  await api.send('note.save', { project, id: note.id, expected: 1, title: 'Sales', body: '[18,25]' })
  await assert.rejects(c.evidence(job.run, { expect: { current: true } }), { code: 'evidence_mismatch' })
  await assert.rejects(c.evidence(successor.jobs[0].run, { expect: { current: true } }), {
    code: 'evidence_mismatch',
  })
})

test('a superseded lease interrupts the runner and cannot submit', async () => {
  const c = client()
  const id1 = (await c.plan([accept], { key: id() })).tasks[0].id
  let stopped = false
  const wave = await runWave(c, {
    task: id1,
    heartbeatMs: 1000,
    maxRunMs: 4500,
    perform: async (job, ctx) => {
      const r = await api.send('work.revise', {
        id: job.task,
        expected: job.version,
        action: 'revise',
        changes: { acceptance: 'Recalculate with the latest source.' },
        reason: 'Source changed',
      })
      assert.ok(r)
      await new Promise((resolve) =>
        ctx.signal.addEventListener(
          'abort',
          () => {
            stopped = true
            resolve()
          },
          { once: true },
        ),
      )
      return output(42)
    },
  })
  assert.equal(stopped, true)
  assert.equal(wave.jobs[0].error, 'lease_lost')
  assert.equal((await c.read('task', { id: id1 })).proofs.length, 0)
})
test('a rate limit with a long retry deadline is surfaced to the scheduler', async () => {
  let calls = 0
  const c = client({
    fetch: async () => {
      calls++
      return Response.json(
        { error: { code: 'rate_limited' } },
        { status: 429, headers: { 'retry-after': '60' } },
      )
    },
  })
  await assert.rejects(c.focus(), { code: 'rate_limited', afterSeconds: 60 })
  assert.equal(calls, 1)
})

test('the client command path accepts one JSON input, verifies conditions and never echoes credentials', async () => {
  const { runCommand } = await import('../sdk/poggle.mjs')
  const c = client(),
    key = id()
  const request = JSON.stringify({
    key,
    input: { urn: 'urn:admetos:operate:task:sample', revision: '5', suite: 'total', output: 42 },
  })
  const write = await runCommand(c, ['write', 'verify'], [request])
  assert.equal(write.verdict, 'pass')
  const permit = await runCommand(
    c,
    ['expect', write.run_id],
    [
      JSON.stringify({
        grade: 'pass',
        current: true,
        source: 'urn:admetos:operate:task:sample',
        revision: '5',
        output_digest: await digestJson({ output: 42 }),
      }),
    ],
  )
  assert.equal(permit.signature, 'verified')
  assert.equal(permit.accepted, false)
  assert.ok(!JSON.stringify(permit).includes(runner.secret))
  await assert.rejects(runCommand(c, ['expect', write.run_id], ['{"accepted":true}']), {
    code: 'evidence_mismatch',
  })
  await assert.rejects(runCommand(c, ['write', 'verify'], ['{}']), { code: 'key_and_input_required' })
  await assert.rejects(runCommand(c, ['read', 'note'], ['[']), { code: 'invalid_json' })
  await assert.rejects(runCommand(c, ['expect', write.run_id], ['{}']), { code: 'conditions_required' })
})
