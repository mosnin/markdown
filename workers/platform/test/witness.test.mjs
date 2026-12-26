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
