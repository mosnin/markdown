import assert from 'node:assert/strict'
import { test } from 'node:test'
import { http, runtime, org } from './runtime.mjs'
import { Poggle } from '../sdk/client.mjs'
test('Admetos MCP and the SDK stage the same proposal and race immutable approvals against one published head', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => m.dispose())
  const api = http(m)
  const project = (
    await api.send('project.create', { name: 'Change control', goal: 'Promote with exact peer review' })
  ).id
  const { id: note } = await api.send('note.save', {
    project,
    title: 'Playbook',
    body: 'ship on Wednesday',
    expected: 0,
  })
  await api.send('change.rules', { project, expected: 0, values: { protected: true, allowAgents: true } })
  const { secret: token } = await api.grant(project, 'Writer', ['read', 'propose'])
  const fetch = (url, init) => m.dispatchFetch(url, { ...init, redirect: 'manual' })
  const c = new Poggle({ org, project, token, fetch })
  const rpc = async (method, params = {}) => {
    const r = await fetch('https://admetos.si/mcp/apps/poggle', {
      method: 'POST',
      headers: api.headers(token),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    assert.equal(r.status, 200)
    return (await r.json()).result
  }
  const call = async (name, args) =>
    JSON.parse((await rpc('tools/call', { name, arguments: args })).content[0].text)
  assert.deepEqual(
    (await rpc('tools/list')).tools.map((t) => t.name),
    ['view', 'propose', 'guide'],
  )
  assert.equal((await call('view', { view: 'change.policy' })).protected, true)
  assert.equal((await call('report', {})).code, 'scope_required')
  assert.equal((await c.read('change.policy')).allowAgents, true)
  const body = {
    title: 'Move launch',
    reason: 'Allow time for QA',
    changes: [{ note, base: 1, edits: [{ find: 'Wednesday', replace: 'Thursday' }] }],
  }
  const key = crypto.randomUUID()
  const one = await call('propose', { key, ...body })
  const again = await c.propose(body, { key })
  assert.deepEqual(again, one)
  assert.equal((await c.read('change', { id: one.id, note })).preview.body, 'ship on Thursday')
  assert.equal((await c.read('note', { id: note })).body, 'ship on Wednesday')
  const other = await c.propose(
    { ...body, changes: [{ note, base: 1, body: 'ship on Friday' }] },
    { key: crypto.randomUUID() },
  )
  const action = (r, action) => ({
    id: r.id,
    expected: r.version,
    digest: r.digest,
    action,
    reason: 'Compare actual plan.',
  })
  const approve = async (r) => api.send('change.decide', action(r, 'approve'), 'demo.reviewer')
  assert.equal((await api.command('change.decide', action(other, 'approve'))).status, 403)
  const accepted = await Promise.all([approve(one), approve(other)])
  const result = await Promise.all(accepted.map((r) => api.command('change.decide', action(r, 'promote'))))
  assert.deepEqual(result.map((r) => r.status).sort(), [200, 409])
  const updates = await c.read('changes', { note })
  assert.equal(updates.items.length, 2)
  assert.equal(updates.items.filter((x) => x.state === 'promoted').length, 1)
  const current = await c.read('note', { id: note })
  assert.equal(current.version, 2)
  assert.equal(current.history.length, 2)
  assert.equal((await c.read('receipt', { key })).result.digest, one.digest)
})
