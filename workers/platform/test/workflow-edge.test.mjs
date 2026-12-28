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

test('Cloudflare · a timer starts a project while every runner is offline. Recover three signed, locally reproducible steps and confirm their receipts', async (t) => {
  const { send, client, template, project, read } = await setup(t)
  await send('policy.save', { expected: 1, values: { humanReview: false, builtinsPerDay: 20 } })
  const item = async (ref, lines, expected) => {
    const { id } = await send('note.save', {
      project,
      title: ref,
      body: JSON.stringify(lines.map((value) => ({ value }))),
      expected: 0,
    })
    await send('suite.publish', {
      project,
      name: ref,
      slug: ref,
      expected: 0,
      cases: [{ key: 'check', expected }],
    })
    return {
      ...step,
      title: ref,
      ref,
      notes: [id],
      suite: ref,
      tokens: 0,
      cents: 0,
      attempts: 1,
      builtin: { v: 1, kind: 'sum', input: 'sources', field: '/value' },
    }
  }
  const a = await item('amount', [6, 7, 10], 23),
    b = await item('adjustment', [10, 9], 19)
  await send('suite.publish', {
    project,
    name: 'Total',
    slug: 'total',
    expected: 0,
    cases: [{ key: 'sum', expected: 42 }],
  })
  const d = await template({
    trigger: { kind: 'interval', minutes: 5, first: Date.now() + 1250 },
    limit: 1,
    steps: [
      a,
      b,
      {
        ...a,
        title: 'Final',
        ref: 'final',
        notes: [],
        requires: ['amount', 'adjustment'],
        suite: 'total',
        builtin: { v: 1, kind: 'sum', input: 'results' },
      },
    ],
  })
  await wait(2400)
  const f = await read(d)
  assert.equal(f.items.length, 1, JSON.stringify(f))
  const { id, state } = f.items[0]
  assert.equal(state, 'complete', JSON.stringify(f.items[0]))
  const { items } = await client.read('workflow.run', { id })
  assert.equal(items.length, 3)
  const { proof } = await runWorkflow(client, { id, digest: d.digest, steps: {}, requireChecks: true })
  assert.equal(proof.checked, 3)
  const expect = { digest: d.digest }
  assert.equal(
    (await client.checkWorkflow(id, { ...expect, replay: true, requireChecks: true })).replayed,
    3,
  )
  assert.equal(
    (await runCommand(client, ['workflow', id], [Buffer.from(JSON.stringify({ ...expect, replay: true }))]))
      .replayed,
    3,
  )
  await assert.rejects(client.checkWorkflow(id, { replay: true }), { code: 'expectation_required' })
  const checks = await Promise.all(
    items.map((t) => client.replayBuiltin(t.result, { task: t.id, ...expect })),
  )
  assert.deepEqual(
    checks.map((x) => x.selected),
    [3, 2, 2],
  )
  assert.ok(checks.every((r) => r.current && r.accepted && r.replayed && r.grade === 'pass'))
  assert.deepEqual(
    await runCommand(client, ['replay', items[2].result], [Buffer.from(JSON.stringify(expect))]),
    checks[2],
  )
  await assert.rejects(client.replayBuiltin(items[2].result, { digest: '0'.repeat(64) }))
  await assert.rejects(client.replayBuiltin(items[2].result, { ...expect, task: items[0].id }))
  const readBatch = client.readMany.bind(client)
  client.readMany = async (commands, options) => {
    const r = await readBatch(commands, options)
    if (commands[0].op === 'note') r[0].body = '[{"value":23}]'
    return r
  }
  await assert.rejects(client.replayBuiltin(items[0].result, expect), (e) => e.code === 'inputs_changed')
  await assert.rejects(client.checkWorkflow(id, { ...expect, replay: true }), { code: 'inputs_changed' })
  client.readMany = readBatch
  await send('note.save', { project, id: a.notes[0], title: 'Amount', body: '[{"value":99}]', expected: 1 })
  await assert.rejects(client.replayBuiltin(items[2].result, expect))
})
test('Cloudflare · mix a local assignment, built-in calculation and a human passage review', async (t) => {
  const { send, client, project, template } = await setup(t)
  const source = await send('note.save', {
    project,
    title: 'Audited entries',
    body: '  🧭 Annual result is 42 units.  \n Retain proof.',
    expected: 0,
  })
  await send('policy.save', { expected: 1, values: { humanReview: false, builtinsPerDay: 3 } })
  await send('suite.publish', {
    project,
    name: 'Three',
    slug: 'three',
    expected: 0,
    cases: [{ key: 'indicator', expected: 3 }],
  })
  const config = { tokens: 0, cents: 0, attempts: 1 }
  const d = await template({
    steps: [
      { ...step, ref: 'produce', suite: 'three' },
      {
        ...step,
        ...config,
        ref: 'total',
        requires: ['produce'],
        suite: 'three',
        builtin: { kind: 'sum', v: 1, input: 'results' },
      },
      {
        title: 'Collect citations',
        ref: 'cite',
        acceptance: 'Return the exact passage.',
        ...config,
        notes: [source.id],
        requires: ['total'],
        review: true,
        builtin: { kind: 'passages', input: 'sources', v: 1, query: 'annual result', limit: 1 },
      },
    ],
  })
  const { id } = await send('workflow.start', { id: d.id, revision: 1, occurrence: 'review.C01' })
  let count = 0
  const execute = () =>
    runWorkflow(client, {
      id,
      digest: d.digest,
      steps: {
        produce: async () => {
          count++
          return submit(3)
        },
      },
    })
  assert.ok(['processor', 'review'].includes((await execute()).reason))
  await wait(1250)
  const { items } = await client.read('workflow.run', { id })
  assert.equal(count, 1)
  assert.deepEqual(
    items.map((t) => t.state),
    ['accepted', 'accepted', 'review'],
  )
  const t3 = items[2]
  const r = await client.replayBuiltin(t3.result, { digest: d.digest, requireAccepted: false })
  assert.equal(r.accepted, false)
  assert.equal(r.matched, 2)
  assert.equal(
    (await client.read('run', { id: t3.result })).artifact.output.passages[0].quote,
    '🧭 Annual result is 42 units.',
  )
  await assert.rejects(client.replayBuiltin(t3.result, { digest: d.digest }))
  const task = await send('task', { id: t3.id })
  const decision = {
    task: t3.id,
    expected: task.version,
    decision: 'accept',
    run: t3.result,
    reason: 'Compared to the exact publication.',
  }
  await assert.rejects(send('work.review', decision))
  await send('work.review', decision, 'demo.reviewer')
  assert.equal((await execute()).proof.independent, 1)
  assert.equal((await client.replayBuiltin(t3.result, { digest: d.digest })).independent, true)
  assert.equal(count, 1)
})

test('Cloudflare · MCP and the client preserve a checked launch, including signed schedule replay', async (t) => {
  const { client, template, tool } = await setup(t)
  const { id, revision, digest } = await template({
    trigger: { kind: 'manual', agents: true },
    steps: [{ ...step, review: true, reproduce: true }],
  })
  const scenario = { workers: 2, witnesses: 1, reviewers: 1, withinMinutes: 15 }
  const dry = await tool('view', { view: 'workflow.capacity', input: { id, revision, scenario } })
  assert.equal(dry.status, 'fits')
  assert.ok(dry.stamp)
  assert.equal(dry.detail, undefined)
  const { stamp, at, finish } = await client.capacity(id, revision, scenario)
  assert.equal(finish, 15)
  const workflow = { id, revision, occurrence: 'gate.17.0001', capacity: { stamp, at, scenario } }
  const first = await tool('plan', { workflow, key: 'checked.invoice.17' })
  const second = await client.startWorkflow(workflow, { key: 'invoice.17.retry' })
  assert.equal(first.id, second.id)
  assert.equal(second.capacity, stamp)
  const pin = (await client.read('proof.key')).keys[0].kid
  const x = await client.checkCapacity(first.id, { digest, stamp, pin })
  assert.deepEqual([x.workflow, x.status, x.phases, x.finish, x.number], [id, 'historical', 3, 15, 1])
  const summary = await runCommand(
    client,
    ['check-capacity', first.id],
    [Buffer.from(JSON.stringify({ digest, stamp }))],
    { pin },
  )
  assert.deepEqual(summary, x)
  await assert.rejects(client.checkCapacity(first.id, { digest, stamp }), { code: 'proof_key_unconfirmed' })
  await assert.rejects(client.checkCapacity(first.id, { digest, stamp, pin: 'B'.repeat(43) }), {
    code: 'capacity_mismatch',
  })
  await assert.rejects(client.checkCapacity(first.id, { digest, stamp: 'a'.repeat(64), pin }), {
    code: 'capacity_mismatch',
  })
  const original = client.read.bind(client)
  for (const target of ['workflow.capacity', 'workflow']) {
    client.read = async (op, ...args) => {
      const r = await original(op, ...args)
      if (target === op) {
        if (op === 'workflow') r.definition.steps[0].title = 'Alternative'
        else r.detail.example.starts[1] = 0
      }
      return r
    }
    await assert.rejects(client.checkCapacity(first.id, { digest, stamp, pin }), {
      code: 'capacity_mismatch',
    })
  }
  client.read = original
  await assert.rejects(
    client.readMany([
      { op: 'workflow.capacity', input: { id, revision, scenario } },
      { op: 'focus', input: {} },
    ]),
    { code: 'standalone_required' },
  )
})
