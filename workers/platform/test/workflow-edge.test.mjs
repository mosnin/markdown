import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { runtime, http, org } from './runtime.mjs'
import { runCommand } from '../sdk/poggle.mjs'
import { Poggle, runWorkflow } from '../sdk/client.mjs'
const step = {
  title: 'Check {{run}}',
  ref: 'lookup',
  acceptance: 'Return exact reference.',
  suite: 'accept',
  tokens: 200,
  cents: 5,
  review: false,
}
const submit = (output = 'checked') => ({
  action: 'submit',
  progress: 'Ran the verifier.',
  usage: { cents: 1, tokens: 12 },
  artifact: { output },
})
async function setup(t) {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => m.dispose())
  const { send, grant, headers, command } = http(m)
  const project = (
    await send('project.create', { name: 'Invoice recovery', goal: 'Check reviewed invoices.' })
  ).id
  await send('policy.save', {
    expected: 0,
    values: { allowPlanning: true, humanReview: false, maxPerActor: 16 },
  })
  await send('suite.publish', {
    project,
    name: 'Reference test',
    slug: 'accept',
    expected: 0,
    cases: [{ key: 'line', expected: 'checked' }],
  })
  const { grant: g, secret } = await grant(project, 'Invoice worker', ['read', 'work', 'plan'])
  const client = new Poggle({
    project,
    org,
    token: secret,
    actor: g.actor,
    fetch: (url, opts) => m.dispatchFetch(url, { ...opts, redirect: 'manual' }),
  })
  const template = async (definition = {}) => {
    const d = await send('workflow.save', {
      project,
      expected: 0,
      definition: {
        name: 'Invoice check',
        limit: 2,
        steps: [step],
        trigger: { kind: 'manual' },
        ...definition,
      },
    })
    await send('workflow.state', { id: d.id, expected: 1, action: 'activate', confirm: d.digest })
    return d
  }
  const read = (d) => send('workflow', { id: d.id })
  const tool = async (name, args) => {
    const r = await m.dispatchFetch('https://admetos.si/mcp/apps/poggle', {
      method: 'POST',
      headers: headers(secret),
      body: JSON.stringify({
        id: 2,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    })
    const result = (await r.json()).result
    assert.equal(!!result.isError, false, JSON.stringify(result))
    return JSON.parse(result.content[0].text)
  }
  return { send, command, client, secret, project, read, template, tool }
}
test('Cloudflare · a bound executor drives a parallel graph, verifies 21 signed records and rejects drift', async (t) => {
  const { send, client, template, project, command, secret } = await setup(t)
  const ordinary = (
    await send('work.plan', {
      project,
      tasks: [{ title: 'Higher priority, other work', priority: 4, acceptance: 'Unrelated' }],
    })
  ).tasks[0]
  const note = await send('note.save', {
    project,
    expected: 0,
    title: 'Reviewed baseline',
    body: 'checked',
  })
  const roots = Array.from({ length: 20 }, (_, i) => ({ ...step, notes: [note.id], ref: 'branch' + i }))
  const d = await template({
    steps: [...roots, { ...step, ref: 'merge', requires: roots.map((s) => s.ref) }],
  })
  const run = await send('workflow.start', { id: d.id, revision: 1, occurrence: 'december.invoice' })
  const { id } = run
  assert.equal(
    (await command('work.claim', { project, workflow: { id, digest: '0'.repeat(64) } }, secret)).status,
    409,
  )
  await assert.rejects(
    () => client.checkWorkflow(id),
    (e) => e.code === 'workflow_unconfirmed',
  )
  const options = {
    id,
    digest: d.digest,
    slots: Array.from({ length: 12 }, () => ({})),
    requireChecks: true,
  }
  await assert.rejects(
    () => runWorkflow(client, { ...options, steps: {} }),
    (e) => e.code === 'executor_required',
  )
  const visited = new Set()
  const steps = Object.fromEntries(
    roots.map((s) => [
      s.ref,
      async (job, ctx) => {
        assert.equal(job.workflow.step, s.ref)
        assert.equal(visited.has(job.task), false)
        visited.add(job.task)
        return submit((await ctx.noteAt(0)).body)
      },
    ]),
  )
  steps.merge = async (job, ctx) => {
    assert.equal(visited.size, 20)
    assert.equal(job.prerequisites.length, 20)
    const checks = await Promise.all([
      ...job.prerequisites.map((_, i) => ctx.prerequisiteAt(i)),
      ctx.prerequisiteAt(5),
    ])
    assert.ok(checks.every((r) => r.record.artifact.output === 'checked'))
    checks[5].record.artifact.output = 'mutated'
    assert.equal(checks[20].record.artifact.output, 'checked')
    return submit()
  }
  await assert.rejects(
    () => runWorkflow(client, { ...options, steps, pin: 'untrusted' }),
    (e) => e.code === 'invalid_attestation',
  )
  assert.equal(visited.size, 0)
  const result = await runWorkflow(client, { ...options, steps })
  assert.equal(result.reason, 'complete', JSON.stringify(result.waves.at(-1)))
  assert.equal(result.proof.checked, 21)
  assert.equal(result.proof.independent, 0)
  assert.equal(result.proof.results.length, 21)
  const readBack = client.read.bind(client)
  client.read = async (op, input, opts) => {
    const row = await readBack(op, input, opts)
    if (op === 'workflow') row.definition.steps[0].title = 'Different title'
    return row
  }
  await assert.rejects(client.checkWorkflow(id, { digest: d.digest }), {
    code: 'workflow_revision_mismatch',
  })
  client.read = readBack
  const proof = await runCommand(
    client,
    ['workflow', id],
    [Buffer.from(JSON.stringify({ digest: d.digest, requireChecks: true }))],
  )
  assert.equal(proof.signatures, 21)
  assert.equal(proof.checked, 21)
  assert.equal(proof.results, undefined)
  assert.equal(proof.digest, d.digest)
  assert.deepEqual(
    result.waves.map((w) => w.jobs.length),
    [12, 8, 1],
  )
  assert.equal((await send('task', { id: ordinary.id })).state, 'queued')
  assert.equal((await client.read('workflow.run', { id })).usage.cents, 21)
  await assert.rejects(
    () => client.checkWorkflow(id, { digest: '1'.repeat(64) }),
    (e) => e.code === 'workflow_unconfirmed',
  )
  await send('note.save', {
    project,
    id: note.id,
    expected: 1,
    title: 'Reviewed baseline',
    body: 'changed',
  })
  await assert.rejects(
    () => client.checkWorkflow(id),
    (e) => e.code === 'workflow_unconfirmed',
  )
  const status = await client.read('workflow.run', { id })
  assert.equal(status.state, 'cancelled')
  assert.equal(status.counts.cancelled, 21)
})
test('Cloudflare · MCP, Node and manual callers converge on one occurrence and wait for independent review', async (t) => {
  const { client, send, template, tool } = await setup(t)
  const d = await template({
    trigger: { kind: 'manual', agents: true },
    steps: [{ ...step, review: true, brief: 'Verify {{input}}' }],
  })
  assert.equal((await tool('view', { view: 'workflows', input: { state: 'active' } })).items[0].id, d.id)
  assert.equal((await tool('view', { view: 'workflow', input: { id: d.id } })).can.start, true)
  const workflow = { id: d.id, revision: d.revision, occurrence: 'invoice.017', input: 'receipt 17' }
  const calls = await Promise.all([
    tool('plan', { workflow, key: 'request.invoice.17' }),
    client.startWorkflow(workflow, { key: 'invoice_17' }),
    send('workflow.start', workflow),
  ])
  assert.equal(new Set(calls.map((a) => a.id)).size, 1)
  const { id } = calls[0]
  const item = await tool('view', { view: 'workflow.run', input: { id } })
  assert.equal(item.items.length, 1)
  const result = await runWorkflow(client, {
    id,
    digest: d.digest,
    steps: {
      lookup: async (job) => {
        assert.equal(job.brief, 'Verify receipt 17')
        return submit()
      },
    },
  })
  assert.equal(result.reason, 'review')
  assert.equal(result.accepted, 0)
  const task = await send('task', { id: item.items[0].id })
  await send(
    'work.review',
    {
      task: task.id,
      run: task.result,
      decision: 'accept',
      reason: 'Reviewed the actual reference.',
      expected: task.version,
    },
    'demo.reviewer',
  )
  const proof = await client.checkWorkflow(id, { digest: d.digest, requireChecks: true })
  assert.equal(proof.independent, 1)
  assert.equal(proof.accepted, 1)
})
test('Cloudflare · a real Durable Object alarm starts a due workflow without a polling client', async (t) => {
  const { template, read, client } = await setup(t)
  const a = await template({
    trigger: { kind: 'interval', minutes: 5, first: Date.now() + 1700 },
    limit: 1,
  })
  await wait(2450)
  const f = await read(a)
  assert.equal(f.state, 'exhausted', JSON.stringify(f))
  assert.equal(f.items.length, 1)
  const r = await runWorkflow(client, {
    id: f.items[0].id,
    digest: a.digest,
    steps: { lookup: async () => submit() },
  })
  assert.equal(r.proof.accepted, 1)
  assert.equal((await read(a)).started, 1)
})
test('Cloudflare · a decision based on human review is counted separately and a late cancellation invalidates the graph', async (t) => {
  const { send, template, client } = await setup(t)
  const d = await template({
    steps: [
      {
        ...step,
        suite: undefined,
        review: true,
        source: 'urn:admetos:orbit:issue:issue42',
        resources: ['review-desk'],
      },
    ],
  })
  const { id } = await send('workflow.start', {
    id: d.id,
    revision: d.revision,
    occurrence: 'manual.decision.012',
  })
  const result = await runWorkflow(client, {
    id,
    digest: d.digest,
    steps: { lookup: async () => submit() },
  })
  assert.equal(result.reason, 'review')
  const pending = await client.read('workflow.run', { id })
  const task = await send('task', { id: pending.items[0].id })
  await send(
    'work.review',
    {
      task: task.id,
      expected: task.version,
      run: task.result,
      decision: 'accept',
      reason: 'Confirmed the reference.',
    },
    'demo.reviewer',
  )
  const proof = await client.checkWorkflow(id, { digest: d.digest })
  assert.equal(proof.checked, 0)
  assert.equal(proof.independent, 1)
  await assert.rejects(client.checkWorkflow(id, { digest: d.digest, requireChecks: true }), {
    code: 'verification_missing',
  })
  const read = client.read.bind(client)
  let views = 0
  client.read = async (op, input, options) => {
    const x = await read(op, input, options)
    if (op === 'workflow.run' && ++views === 2) {
      x.state = 'cancelled'
      x.items[0].state = 'cancelled'
    }
    return x
  }
  await assert.rejects(client.checkWorkflow(id, { digest: d.digest }), { code: 'workflow_changed' })
})
