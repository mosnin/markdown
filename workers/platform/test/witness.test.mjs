import { setTimeout as wait } from 'node:timers/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { http, org, runtime } from './runtime.mjs'
import { Poggle, runReproduction, checkAttestation } from '../sdk/client.mjs'

test('blind-only MCP and Node clients reproduce pinned work while preserving signed evidence', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => m.dispose())
  const api = http(m)
  const fetch = (url, opts) => m.dispatchFetch(url, { ...opts, redirect: 'manual' })
  const project = (
    await api.send('project.create', { name: 'Orders', goal: 'Independently reconcile ledger sums' })
  ).id
  const original = await api.grant(project)
  const grant = await api.post(
    '/api/v1/grants',
    {
      action: 'create',
      key: 'witness-checker',
      project,
      permissions: ['witness'],
      hours: 2,
      name: 'Recompute',
    },
    'demo.verifier',
  )
  const token = grant.body.data.secret
  const mcp = async (method, params = {}) => {
    const reply = await fetch('https://admetos.si/mcp/apps/poggle', {
      method: 'POST',
      headers: api.headers(token),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    assert.equal(reply.status, 200)
    return (await reply.json()).result
  }
  const call = async (name, args) =>
    JSON.parse((await mcp('tools/call', { name, arguments: args })).content[0].text)
  assert.deepEqual(
    (await mcp('tools/list')).tools.map((t) => t.name),
    ['witness_read', 'witness'],
  )
  assert.equal((await call('view', { view: 'focus' })).code, 'scope_required')
  assert.deepEqual((await call('witness_read', { view: 'focus' })).permissions, ['witness'])
  const note = await api.send('note.save', { project, title: 'Counts', body: '[17,25]', expected: 0 })
  await api.send('suite.publish', {
    project,
    name: 'Sum',
    slug: 'sum',
    expected: 0,
    cases: [{ key: 'total', expected: 42 }],
  })
  const producer = new Poggle({ token: original.secret, org, project, fetch })
  const client = new Poggle({ token, org, project, fetch })
  const next = async () => {
    const task = (
      await api.send('work.plan', {
        project,
        tasks: [
          {
            title: 'Sum ledger',
            acceptance: 'Provide the exact total.',
            suite: 'sum',
            notes: [note.id],
            reproduce: true,
          },
        ],
      })
    ).tasks[0].id
    const lease = (await producer.claim({ task }, { key: crypto.randomUUID() })).leases[0]
    const submit = await producer.report(
      {
        task,
        session: lease.session,
        action: 'submit',
        usage: { tokens: 30, cents: 2 },
        progress: 'Added the inputs',
        artifact: { output: 42 },
      },
      { key: crypto.randomUUID() },
    )
    return submit
  }
  const first = await next()
  await producer.evidence(first.run, { expect: { reproduction_required: true, reproduced: false } })
  await assert.rejects(client.read('note', { id: note.id }), { code: 'scope_required' })
  await assert.rejects(producer.read('witness.read', { view: 'focus' }), { code: 'scope_required' })
  const check = await runReproduction(client, {
    method: 'sum/v1',
    perform: async (job, ctx) => {
      const n = await ctx.note(job.notes[0][0])
      const rows = JSON.parse(n.body)
      return { artifact: { output: rows.reduce((a, b) => a + b, 0) }, usage: { tokens: 0, cents: 0 } }
    },
  })
  assert.equal(check.outcome, 'matched')
  assert.equal(check.state, 'review')
  const r = await producer.evidence(first.run, {
    expect: { reproduction_required: true, reproduced: true, accepted: false },
  })
  const keys = (await producer.read('proof.key')).keys
  const scope = { org, project, run: first.run }
  assert.equal(r.record.reproduction.observed, r.claims.output_digest)
  for (const [k, v] of [
    ['method', 'edited'],
    ['status', 'mismatch'],
    ['sponsor', 'user:owner'],
  ]) {
    const changed = structuredClone(r.record)
    changed.reproduction[k] = v
    await assert.rejects(checkAttestation(r.receipt, keys, scope, changed))
  }
  const pin = keys[0].kid
  await assert.rejects(producer.exportResults(first.task, { run: first.run, pin }), {
    code: 'work_unconfirmed',
  })
  await assert.rejects(client.read('result.page', { project, runs: [first.run] }), {
    code: 'scope_required',
  })
  const pending = await api.send('task', { id: first.task })
  const approved = await api.send(
    'work.review',
    {
      task: first.task,
      run: first.run,
      expected: pending.version ?? pending.task.version,
      decision: 'accept',
      reason: 'Reproduced the source.',
    },
    'demo.reviewer',
  )
  assert.equal(approved.state, 'accepted')
  const compact = await producer.exportResults(first.task, { run: first.run, pin })
  assert.equal(compact.report.independent, 1)
  assert.equal(compact.report.reproduced, 1)
  assert.equal(
    (await producer.recheckResults(compact.file, first.task, { run: first.run, pin })).status,
    'confirmed',
  )
  const second = await next()
  const { lease } = await call('witness', { key: 'reserve-witness', action: 'claim', task: second.task })
  const args = {
    key: 'witness-check',
    action: 'submit',
    method: 'observed/v1',
    usage: { tokens: 0, cents: 0 },
    session: lease.session,
    artifact: { output: 41 },
  }
  assert.equal((await call('witness', args)).outcome, 'mismatch')
  assert.equal((await call('witness_read', { view: 'receipt', key: args.key })).result.state, 'blocked')
  assert.equal((await call('witness', args)).state, 'blocked')
  await producer.evidence(second.run, { expect: { accepted: false, reproduced: false } })
  const third = await next()
  const blocked = await runReproduction(client, {
    task: third.task,
    method: 'observed/v1',
    perform: () => {
      throw Error('private failure')
    },
  })
  assert.equal(blocked.outcome, 'unresolved')
  const current = await producer.evidence(third.run)
  assert.ok(!JSON.stringify(current.record).includes('private failure'))
})

test('a blind executor can independently check a hosted calculation over the SDK and Admetos MCP', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => m.dispose())
  const api = http(m),
    { send } = api
  const fetch = (url, opts) => m.dispatchFetch(url, { ...opts, redirect: 'manual' })
  const { id: project } = await send('project.create', {
    name: 'Reporting',
    goal: 'Perform a blind comparison.',
  })
  await send('policy.save', { expected: 0, values: { builtinsPerDay: 2, humanReview: false } })
  const { id: source } = await send('note.save', {
    project,
    title: 'Invoices',
    expected: 0,
    body: '[{"fee":200},{"fee":-33}]',
  })
  await send('suite.publish', {
    project,
    slug: 'fees',
    name: 'Approved total',
    expected: 0,
    cases: [{ key: 'sum', expected: 167 }],
  })
  const rule = { v: 1, kind: 'sum', field: '/fee', input: 'sources' }
  const d = await send('workflow.save', {
    project,
    expected: 0,
    definition: {
      name: 'Fee reconciliation',
      limit: 2,
      parallel: 2,
      trigger: { kind: 'manual' },
      steps: [
        {
          title: 'Compute fees',
          ref: 'fees',
          acceptance: 'Add the amounts.',
          notes: [source],
          tokens: 0,
          cents: 0,
          attempts: 1,
          review: false,
          reproduce: true,
          suite: 'fees',
          builtin: rule,
        },
      ],
    },
  })
  await send('workflow.state', { id: d.id, expected: 1, confirm: d.digest, action: 'activate' })
  const start = (occurrence) => send('workflow.start', { id: d.id, revision: 1, occurrence })
  const first = await start('check.one'),
    next = await start('check.two')
  const grant = await api.post(
    '/api/v1/grants',
    {
      key: 'blind-calculator',
      action: 'create',
      hours: 1,
      project,
      name: 'Calculator',
      permissions: ['witness'],
    },
    'demo.verifier',
  )
  const token = grant.body.data.secret
  const client = new Poggle({ project, org, token, fetch })
  const inspector = new Poggle({ project, org, token: (await api.grant(project)).secret, fetch })
  const op = async (name, args) => {
    const result = await fetch('https://admetos.si/mcp/apps/poggle', {
      method: 'POST',
      headers: api.headers(token),
      body: JSON.stringify({
        id: 2,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    })
    const r = (await result.json()).result
    assert.ok(!r.isError, JSON.stringify(r))
    return JSON.parse(r.content[0].text)
  }
  await wait(800)
  assert.equal((await op('witness', { key: 'omit-rule', action: 'claim' })).lease, null)
  const checked = await runReproduction(client, {
    task: first.first,
    method: 'Ledger v2',
    processors: ['sum'],
    perform: async (job, ctx) => {
      assert.deepEqual(job.builtin, rule)
      assert.equal(job.result, undefined)
      const data = JSON.parse((await ctx.note(job.notes[0][0])).body)
      return { artifact: { output: data.reduce((a, r) => a + r.fee, 0) }, usage: { cents: 0, tokens: 0 } }
    },
  })
  assert.equal(checked.outcome, 'matched')
  const proof = await inspector.checkWorkflow(first.id, {
    requireChecks: true,
    digest: d.digest,
    replay: true,
  })
  assert.equal(proof.replayed, 1)
  const { lease } = await op('witness', {
    key: 'take-sum',
    action: 'claim',
    processors: ['sum'],
    task: next.first,
  })
  assert.deepEqual(lease.builtin, rule)
  assert.ok(!lease.verdict && !lease.result && !lease.suite)
  const args = {
    key: 'bad-reference',
    action: 'submit',
    session: lease.session,
    method: 'Incorrect import',
    usage: { cents: 0, tokens: 0 },
    artifact: { output: 233 },
  }
  assert.equal((await op('witness', args)).outcome, 'mismatch')
  await assert.rejects(inspector.checkWorkflow(next.id, { digest: d.digest, replay: true }), {
    code: 'workflow_unconfirmed',
  })
})
