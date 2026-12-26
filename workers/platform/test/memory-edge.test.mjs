import test from 'node:test'
import assert from 'node:assert/strict'
import { runtime, http, org } from './runtime.mjs'
import { Poggle, runWave } from '../sdk/client.mjs'

test('project opt-in via Admetos UI, one selected MCP entry and file recall by a successor through the SDK', async (t) => {
  const edge = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => edge.dispose())
  const api = http(edge)
  const project = (
    await api.send('project.create', {
      name: 'Incident 47',
      goal: 'Keep the evidence behind each correction.',
    })
  ).id
  const task = (
    await api.send('work.plan', {
      project,
      tasks: [{ title: 'Retry recovery', acceptance: 'Retain verified receipt.' }],
    })
  ).tasks[0].id
  await api.send('memory.rules', { project, mode: 'decisions', days: 14, expected: 0 })
  const grant = await api.grant(project)
  const peer = await api.grant(project, 'Second shift')
  const rpc = async (name, args, token = grant.secret) => {
    const r = await edge.dispatchFetch('https://admetos.si/mcp/apps/poggle', {
      method: 'POST',
      headers: api.headers(token),
      body: JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    })
    assert.equal(r.status, 200)
    const result = (await r.json()).result
    return JSON.parse(result.content[0].text)
  }
  const { session } = (await rpc('claim', { task, key: 'first-shift' })).leases[0]
  const path = 'src/checkout/retry.ts'
  const rules = await rpc('view', { view: 'memory.policy' })
  assert.equal(rules.mode, 'decisions')
  const input = {
    key: 'selection-1',
    session,
    policy: rules.version,
    share: true,
    expected: 0,
    entries: [{ kind: 'decision', text: 'Reuse payment key.', files: [path] }],
  }
  const result = await rpc('record', input)
  assert.equal(result.cursor, 1)
  assert.deepEqual(await rpc('record', input), result)
  assert.equal((await rpc('view', { view: 'file.notes', input: { path } })).items[0].seq, 1)
  assert.equal((await rpc('view', { view: 'transcript', input: { session, after: 0 } })).count, 1)
  await rpc('report', {
    task,
    session,
    action: 'handoff',
    progress: 'Captured decision.',
    next: 'Verify with two inputs.',
    key: 'handoff-1',
  })
  const client = new Poggle({
    token: peer.secret,
    org,
    project,
    actor: peer.grant.actor,
    fetch: (url, opts) => edge.dispatchFetch(url, { ...opts, redirect: 'manual' }),
  })
  const wave = await runWave(client, {
    task,
    perform: async (job, ctx) => {
      const previous = await ctx.recall(path, 200)
      assert.equal(previous.items[0].session, session)
      assert.equal(previous.items[0].text, 'Reuse payment key.')
      const current = await ctx.transcript()
      assert.equal(current.session, job.session)
      assert.equal(current.count, 0)
      const added = await ctx.record(
        {
          expected: 0,
          share: true,
          policy: current.policy.version,
          entries: [{ kind: 'note', text: 'Reconciled.', files: ['src/checkout'] }],
        },
        { key: 'delivery-1' },
      )
      assert.equal(added.cursor, 1)
      assert.equal((await ctx.recall(path)).items.length, 1)
      return {
        action: 'submit',
        artifact: { output: 'Checked ledger.' },
        progress: 'Two inputs tested.',
        usage: { tokens: 0, cents: 0 },
      }
    },
    confirm: true,
  })
  assert.equal(wave.jobs[0].checked, true)
  const { items } = await client.read('file.notes', { path })
  assert.equal(items.length, 2)
  assert.equal(items[0].state, 'submitted')
  await api.send('session.erase', { session, expected: 1, confirm: 'erase' })
  assert.equal((await client.read('file.notes', { path })).items.length, 1)
  assert.equal((await rpc('view', { view: 'transcript', input: { session, around: 1 } })).sealed, true)
})
