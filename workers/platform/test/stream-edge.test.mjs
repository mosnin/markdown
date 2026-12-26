import test from 'node:test'
import assert from 'node:assert/strict'
import { Poggle } from '../sdk/client.mjs'
import { runtime, http, org } from './runtime.mjs'
import { setTimeout as yieldToAlarm } from 'node:timers/promises'
async function start(t) {
  const edge = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => edge.dispose())
  const api = http(edge)
  const project = (
    await api.send('project.create', { name: 'Notifications', goal: 'Durable, ordered changes' })
  ).id
  const subscriber = await api.grant(project, 'Inbox', ['read', 'deliver'])
  const fetch = (url, opts) => edge.dispatchFetch(url, { ...opts, redirect: 'manual' })
  const client = new Poggle({ org, project, fetch, token: subscriber.secret })
  const subscribe = {
    action: 'create',
    project,
    name: 'Inbox',
    destination: 'consumer',
    agent: subscriber.grant.actor,
    topics: ['changes'],
  }
  const note = () =>
    api.send('note.save', { project, title: 'Private terms', body: 'Do not copy this.', expected: 0 })
  return { edge, api, project, subscriber, client, subscribe, note }
}
test('delivery uses the selected project grant, exact batching, SDK, replay and MCP receipt history', async (t) => {
  const { api, subscriber, client, subscribe, note, project } = await start(t)
  const wrong = await api.grant(project, 'Read only', ['read'])
  assert.equal(
    (await api.command('stream.configure', { ...subscribe, agent: wrong.grant.actor })).status,
    409,
  )
  assert.equal((await api.command('stream.configure', subscribe, 'demo.reviewer')).status, 403)
  const { id } = await api.send('stream.configure', subscribe)
  const receive = async ({ batch }) => batch.events.map((e) => e.id)
  assert.equal((await client.consume(id, receive)).delivered, 0)
  await note()
  const stable = crypto.randomUUID()
  const take = { id, action: 'take' }
  const batch = await api.send('stream.dispatch', take, subscriber.secret, stable)
  assert.equal(batch.authorizedOnce, true)
  assert.equal((await api.send('stream.dispatch', take, subscriber.secret, stable)).authorizedOnce, false)
  assert.equal((await client.receipt(stable)).result.authorizedOnce, undefined)
  const { body: mcp } = await api.post(
    '/api/mcp',
    {
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: 'deliver',
        arguments: {
          id,
          action: 'confirm',
          ticket: batch.ticket,
          digest: batch.digest,
          accepted: await receive(batch),
          key: crypto.randomUUID(),
        },
      },
    },
    subscriber.secret,
  )
  const result = JSON.parse(mcp.result.content[0].text)
  assert.equal(result.receipt.cursor, batch.batch.cursor)
  const seen = new Set()
  for (let i = 0; i < 17; i++) await note()
  const consume = () =>
    client.consume(id, ({ batch }) => {
      assert.equal(JSON.stringify(batch).includes('Private terms'), false)
      return batch.events.map((e) => {
        assert.equal(seen.has(e.id), false)
        seen.add(e.id)
        return e.id
      })
    })
  const ack = await consume()
  assert.equal(ack.delivered, 16)
  assert.equal(ack.pending, true)
  assert.equal((await consume()).delivered, 1)
  assert.equal((await client.checkStream(id, { receipt: ack.receipt })).eventsSincePin, 1)
  assert.equal((await client.checkStream(id)).delivered, 18)
  await note()
  assert.equal((await client.consume(id, () => ['incomplete'])).reason, 'mismatch')
  assert.equal((await client.read('stream', { id })).delivered, 18)
  const { status } = await api.post('/api/v1/grants', { action: 'revoke', id: subscriber.grant.id })
  assert.equal(status, 200)
  assert.equal((await api.send('stream', { id })).state, 'held')
})
test('a durable alarm delivers an eligible verdict, even with no polling agent', async (t) => {
  const { api, project } = await start(t)
  const { id } = await api.send('stream.configure', {
    action: 'create',
    project,
    name: 'Admetos',
    topics: ['verification'],
    destination: 'admetos',
  })
  await api.send('suite.publish', {
    project,
    name: 'Release',
    slug: 'release',
    expected: 0,
    cases: [{ key: 'value', expected: 'yes' }],
  })
  const task = (
    await api.send('work.plan', {
      project,
      tasks: [{ title: 'Test', acceptance: 'Required output', suite: 'release' }],
    })
  ).tasks[0].id
  const { session } = (await api.send('work.claim', { project, task })).leases[0]
  await api.send('work.step', {
    task,
    session,
    progress: 'Ready',
    action: 'submit',
    artifact: { output: 'yes' },
  })
  let final
  for (let i = 0; i < 30; i++) {
    await yieldToAlarm(140)
    final = await api.send('stream', { id })
    if (final.delivered === 1) break
  }
  assert.equal(final.delivered, 1, JSON.stringify(final))
  assert.equal(final.receipts[0].by, 'admetos')
  assert.equal(final.due, null)
})

test('Node receiver survives restart and replay, scopes inboxes and atomically rolls back a changed duplicate', async (t) => {
  const { openInbox } = await import('../sdk/inbox.mjs')
  const { digestJson } = await import('../sdk/client.mjs')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const root = await mkdtemp(tmpdir() + '/poggle-receive-')
  t.after(() => rm(root, { force: true, recursive: true }))
  const { api, client, subscribe, project, note } = await start(t)
  const { id } = await api.send('stream.configure', subscribe)
  const options = { path: root + '/inbox.sqlite', org, project }
  let box = await openInbox(options)
  let captured
  const receive = async (message) => {
    captured = message
    return box.receive(message)
  }
  await note()
  await note()
  assert.equal((await client.consume(id, receive)).delivered, 2)
  const expected = box.pending()
  assert.equal(expected.length, 2)
  box.close()
  box = await openInbox(options)
  try {
    const ids = await box.receive({ ...captured, signal: undefined })
    assert.deepEqual(box.pending(), expected)
    assert.throws(() => box.processed([ids[0], 'unknown']))
    assert.deepEqual(box.pending(), expected)
    box.processed(ids)
    assert.deepEqual(await box.receive({ ...captured, signal: undefined }), ids)
    assert.deepEqual(box.pending(), [])
    const batch = structuredClone(captured.batch)
    batch.events.unshift({
      ...batch.events[0],
      id: '0123456789ABCDEFGHIJKLMNOP'.replace(/[ILO]/g, '0'),
      seq: 1,
    })
    batch.events[2].kind = 'note.changed'
    await assert.rejects(box.receive({ batch, digest: await digestJson(batch) }), /Invalid Poggle inbox/)
    assert.deepEqual(box.pending(), [])
    const other = await openInbox({ ...options, project: 'prj_other' })
    await assert.rejects(other.receive(captured))
    assert.deepEqual(other.pending(), [])
    other.close()
  } finally {
    box.close()
  }
})
