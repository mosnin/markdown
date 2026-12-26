import test from 'node:test'
import assert from 'node:assert/strict'
import { Poggle, runWave } from '../sdk/client.mjs'
import { runtime, http, org } from './runtime.mjs'

async function start(t) {
  const edge = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => edge.dispose())
  const api = http(edge)
  const project = (
    await api.send('project.create', { name: 'Observed operations', goal: 'Apply one reversible update.' })
  ).id
  const grant = await api.grant(project, 'Staging runner', ['read', 'work', 'invoke'])
  let noteReads = 0
  const send = async (url, opts) => {
    if (JSON.parse(opts.body).op === 'note') noteReads++
    return edge.dispatchFetch(url, { ...opts, redirect: 'manual' })
  }
  const opts = { org, project, actor: grant.grant.actor, token: grant.secret, fetch: send }
  const client = new Poggle(opts)
  const create = async (data = {}) =>
    (
      await api.send('work.plan', {
        project,
        tasks: [{ title: 'Record status', acceptance: 'Confirm receipt', ...data }],
      })
    ).tasks[0].id
  const tool = async (name, args) => {
    const r = await edge.dispatchFetch('https://admetos.si/mcp/apps/poggle', {
      method: 'POST',
      headers: api.headers(grant.secret),
      body: JSON.stringify({
        method: 'tools/call',
        id: 1,
        jsonrpc: '2.0',
        params: { name, arguments: args },
      }),
    })
    return JSON.parse((await r.json()).result.content[0].text)
  }
  const ask = async (session, target = 'asset:123') => {
    const request = await tool('tool_call', {
      action: 'request',
      session,
      tool: 'operate.note',
      target,
      arguments: { note: 'Draft' },
      reason: 'Staging record.',
      key: crypto.randomUUID(),
    })
    assert.equal(request.state, 'pending')
    const decision = await api.send(
      'tool.decide',
      {
        action: 'approve',
        expected: request.version,
        id: request.id,
        reason: 'Confirmed staging only.',
        arguments: { note: 'Approved' },
      },
      'demo.verifier',
    )
    return {
      id: request.id,
      expected: decision.version,
      digest: decision.digest,
      tool: 'operate.note',
      target,
      arguments: { note: 'Approved' },
    }
  }
  return { api, opts, client, tool, create, ask, project, noteReads: () => noteReads }
}
test('MCP request, distinct human approval and one exact host adapter with a stable effect key', async (t) => {
  const { client, tool, api, ask, create } = await start(t)
  const task = await create(),
    session = (await client.claim({ task }, { key: crypto.randomUUID() })).leases[0].session
  const steer = await api.send('session.steer', {
    session,
    kind: 'confirm',
    message: 'Compare staged values.',
    expected: 0,
  })
  const info = await tool('view', { view: 'session.control', input: { session } })
  assert.equal(info.items[0].message, 'Compare staged values.')
  await tool('report', {
    session,
    task,
    action: 'heartbeat',
    acknowledge: steer.version,
    key: crypto.randomUUID(),
  })
  const input = await ask(session),
    key = crypto.randomUUID()
  let calls = 0
  const adapter = async (req) => {
    calls++
    assert.equal(req.effectKey, input.id)
    assert.equal(req.arguments.note, 'Approved')
    return { outcome: 'reported', effect: 'receipt:137', evidence: 'Staging only.' }
  }
  const report = await client.dispatch(input, adapter, { key })
  assert.equal(report.state, 'reported')
  await assert.rejects(() => client.dispatch(input, adapter, { key }), { code: 'tool_reconcile' })
  const receipt = await client.receipt(key)
  assert.equal(receipt.result.authorizedOnce, undefined)
  assert.equal(calls, 1)
  const logged = await tool('view', { view: 'tool', input: { id: input.id } })
  assert.equal(logged.effect, 'receipt:137')
  const second = await ask(session)
  const uncertain = await client.dispatch(
    second,
    () => {
      throw Error('private exception')
    },
    { key: crypto.randomUUID() },
  )
  assert.equal(uncertain.state, 'unknown')
  const check = await client.read('tool', { id: second.id })
  assert.ok(!JSON.stringify(check).includes('private exception'))
})
test('concurrent approved calls to one target serialize and a dropped take reply cannot execute automatically', async (t) => {
  const { client, create, ask, opts } = await start(t)
  const left = await create(),
    right = await create()
  const keys = await Promise.all(
    [left, right].map(async (task) => {
      const lease = (await client.claim({ task }, { key: crypto.randomUUID() })).leases[0]
      return ask(lease.session)
    }),
  )
  const use = async ({ id, expected, digest }) =>
    client.tool({ action: 'take', id, expected, digest }, { key: crypto.randomUUID() })
  const results = await Promise.allSettled(keys.map(use))
  assert.equal(results.filter((r) => r.value?.authorizedOnce === true).length, 1)
  assert.equal(results.find((r) => r.reason)?.reason.code, 'target_busy')
  const third = await create()
  const extra = await ask(
    (await client.claim({ task: third }, { key: crypto.randomUUID() })).leases[0].session,
    'asset:456',
  )
  let sends = 0,
    calls = 0
  const flaky = new Poggle({
    ...opts,
    fetch: async (u, o) => {
      const r = await opts.fetch(u, o)
      if (++sends === 1) {
        await r.text()
        throw Error('dropped successful reply')
      }
      return r
    },
  })
  await assert.rejects(
    () =>
      flaky.dispatch(
        extra,
        () => {
          calls++
        },
        { key: crypto.randomUUID() },
      ),
    { code: 'tool_reconcile' },
  )
  assert.equal(calls, 0)
  assert.equal(sends, 2)
})
test('one four-slot wave reads an identical pinned note once, isolates mutable executor copies and forgets the cache', async (t) => {
  const { project, api, client, create, noteReads } = await start(t)
  const note = await api.send('note.save', {
    title: 'Baseline',
    body: 'Pinned source.',
    expected: 0,
    project,
  })
  for (let n = 0; n < 4; n++) await create({ notes: [note.id] })
  const perform = async (job, ctx) => {
    const n = await ctx.note(note.id)
    assert.equal(job.notes[0][2], n.digest)
    n.body = 'Local variation'
    assert.equal((await ctx.note(note.id)).body, 'Pinned source.')
    return {
      action: 'submit',
      progress: 'Checked baseline',
      usage: { tokens: 30, cents: 1 },
      artifact: { output: 'verified' },
    }
  }
  const wave = await runWave(client, { slots: [{}, {}, {}, {}], perform })
  assert.deepEqual(
    wave.jobs.map((j) => j.state),
    Array(4).fill('review'),
  )
  assert.equal(noteReads(), 1)
  await create({ notes: [note.id] })
  await runWave(client, { perform })
  assert.equal(noteReads(), 2)
})
