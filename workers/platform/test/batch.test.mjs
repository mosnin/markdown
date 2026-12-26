import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runtime, http, org } from './runtime.mjs'
import { Poggle, assignmentBrief, runWave } from '../sdk/client.mjs'

test('concurrent inputs and evidence share transport, preserve every check and isolate a wrong expectation', async (t) => {
  const edge = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => edge.dispose())
  const api = http(edge)
  const project = (
    await api.send('project.create', { name: 'Compact packets', goal: 'Preserve context and checks' })
  ).id
  await api.send('suite.publish', {
    project,
    slug: 'basic',
    name: 'Arithmetic',
    expected: 0,
    cases: [{ key: 'sum', expected: 8 }],
  })
  const notes = []
  for (let i = 0; i < 4; i++)
    notes.push((await api.send('note.save', { project, title: 'Source ' + i, body: '8', expected: 0 })).id)
  const tasks = notes.map((note, i) => ({
    title: 'Count ' + i,
    brief: 'Verify independently.',
    acceptance: 'Count every unit',
    notes: [note],
    suite: 'basic',
    resources: ['check:' + i],
  }))
  await api.send('work.plan', { project, tasks })
  const agent = await api.grant(project),
    batches = []
  const client = new Poggle({
    token: agent.secret,
    actor: agent.grant.actor,
    org,
    project,
    fetch: async (url, o) => {
      const payload = JSON.parse(o.body)
      if (payload.commands) batches.push(payload.commands.map((x) => x.op))
      return edge.dispatchFetch(url, { ...o, redirect: 'manual' })
    },
  })
  const ready = Promise.withResolvers()
  let computed = 0
  const wave = await runWave(client, {
    slots: [{}, {}, {}, {}],
    confirm: true,
    perform: async (job, ctx) => {
      const p = ctx.brief()
      assert.deepEqual(p, assignmentBrief(job))
      assert.ok(!JSON.stringify(p).includes(job.session))
      assert.deepEqual(p.standard, ['basic', 1])
      assert.deepEqual(p.exclusive, job.resources)
      assert.equal(p.acceptance, job.acceptance)
      assert.equal(p.brief, job.brief)
      assert.throws(() => ctx.noteAt(-1), { code: 'unknown_input' })
      const n = await ctx.noteAt(0)
      if (++computed === 4) ready.resolve()
      await ready.promise
      return {
        action: 'submit',
        progress: 'Counted.',
        artifact: { output: Number(n.body) },
        usage: { cents: 0, tokens: 0 },
      }
    },
  })
  assert.equal(wave.jobs.length, 4)
  assert.ok(wave.jobs.every((j) => j.checked && j.current && j.verdict === 'pass' && !j.accepted))
  assert.deepEqual(batches, [
    Array(4).fill('note'),
    Array(4).fill('work.step'),
    [...Array(4).fill('attestation'), 'proof.key'],
  ])
  const [one, two] = wave.jobs
  const checks = await client.evidenceMany([
    { run: one.run, expect: { task: one.task } },
    { run: two.run, expect: { task: one.task } },
    { run: 'run_unavailable' },
    { run: two.run, expect: { grade: 'pass' } },
  ])
  assert.deepEqual(
    checks.map((r) => r.status),
    ['fulfilled', 'rejected', 'rejected', 'fulfilled'],
  )
  assert.equal(checks[1].reason.code, 'evidence_mismatch')
  assert.equal(checks[2].reason.code, 'not_found')
  assert.ok(checks[0].value.claims.current)
  assert.equal(checks[3].value.record.task, two.task)
  const bad = await client.evidenceMany([{ run: one.run }], { pin: 'wrong' })
  assert.equal(bad[0].reason.code, 'invalid_attestation')
})

test('one lost reply replays exact reports once, with independent receipts, usage, errors and preflight journaling', async (t) => {
  const edge = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => edge.dispose())
  const api = http(edge)
  const project = (
    await api.send('project.create', { name: 'Journals', goal: 'Each response has a receipt.' })
  ).id
  await api.send('work.plan', {
    project,
    tasks: Array.from({ length: 4 }, (_, i) => ({
      title: 'Deliver ' + i,
      acceptance: 'Share a contribution.',
    })),
  })
  const agent = await api.grant(project)
  const journal = [],
    bodies = []
  const client = new Poggle({
    token: agent.secret,
    actor: agent.grant.actor,
    org,
    project,
    onWrite: (meta) => journal.push(meta),
    fetch: async (url, o) => {
      const commands = JSON.parse(o.body).commands
      if (!commands || commands[0].op !== 'work.step')
        return edge.dispatchFetch(url, { ...o, redirect: 'manual' })
      assert.equal(journal.length, 4)
      bodies.push(o.body)
      const reply = await edge.dispatchFetch(url, { ...o, redirect: 'manual' })
      if (bodies.length === 1) {
        await reply.text()
        throw Error('Network lost after commit')
      }
      const rows = (await reply.clone().json()).data.results
      assert.deepEqual(
        rows.map((r) => r.replayed),
        [true, undefined, true],
      )
      return reply
    },
  })
  const { leases } = await client.claim({ slots: [{}, {}, {}, {}] }, { key: 'claim-batch' })
  const items = leases.map(({ task, session }, i) => ({
    key: 'report-case-' + i,
    input: {
      task,
      session,
      action: 'submit',
      progress: 'Ready',
      artifact: { output: i },
      usage: { tokens: 1, cents: 0 },
    },
  }))
  items[1].input.session = leases[0].session
  items[2].input.artifact.output = NaN
  const response = await client.reportMany(items)
  assert.equal(journal.length, 4)
  assert.equal(bodies.length, 2)
  assert.equal(bodies[0], bodies[1])
  assert.deepEqual(
    response.map((x) => x.status),
    ['fulfilled', 'rejected', 'rejected', 'fulfilled'],
  )
  assert.equal(response[1].reason.key, items[1].key)
  assert.equal(response[2].reason.code, 'invalid_number')
  for (const i of [0, 3]) {
    assert.equal(response[i].value.task, leases[i].task)
    assert.deepEqual((await client.receipt(items[i].key)).result, response[i].value)
  }
  for (const i of [1, 2]) await assert.rejects(client.receipt(items[i].key), { code: 'not_found' })
  await assert.rejects(client.reportMany([items[0], items[0]]), { code: 'duplicate_key' })
  const records = await client.read('runs')
  assert.equal(records.items.length, 2)
})
