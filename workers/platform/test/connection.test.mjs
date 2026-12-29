import { test, before, after } from 'node:test'
import { strict as assert } from 'node:assert'
import { Poggle, connectionRequest, verifyConnection, runCommand } from '../sdk/poggle.mjs'
import { runtime, http, org, testVersion } from './runtime.mjs'
let m, api, project, actor, pin, keys, token, expires, send
const permissions = ['work', 'read']
const fields = (wire) => ({ org, project, actor, permissions, wire, via: 'direct', version: testVersion })
const host = (extra) => new Poggle({ token, org, project, actor, pin, fetch: send, ...extra })
before(async () => {
  m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  api = http(m)
  send = (url, opts) => m.dispatchFetch(url, { ...opts, redirect: 'manual' })
  project = (
    await api.send('project.create', { name: 'Launch test', goal: 'Use one verified connection.' })
  ).id
  const g = await api.grant(project, 'Check only', permissions)
  actor = g.grant.actor
  token = g.secret
  expires = g.grant.expires
  const reply = await api.send('proof.key')
  assert.equal(reply.version, testVersion)
  keys = reply.keys
  pin = keys[0].kid
})
after(async () => m?.dispose())

test('API and MCP use one project read. The administrator can confirm a receipt without receiving a bearer or task', async () => {
  for (const transport of ['api', 'mcp']) {
    const scope = fields(transport)
    const request = await connectionRequest(scope)
    const calls = []
    const c = host({
      transport,
      fetch: (url, opts) => {
        calls.push(JSON.parse(opts.body))
        return send(url, opts)
      },
    })
    const before = await api.send('focus', { project }, token)
    const response = await runCommand(c, ['check-access'], [JSON.stringify(request)])
    assert.deepEqual(Object.keys(response), ['receipt'])
    const where =
      transport === 'api' ? calls.filter((c) => c.op) : calls.filter((c) => c.method === 'tools/call')
    assert.equal(where.length, 1)
    assert.equal(transport === 'api' ? where[0].op : where[0].params.arguments.view, 'connection.proof')
    const checked = await verifyConnection(response.receipt, keys[0], pin, request, scope)
    assert.ok(checked.until <= expires && checked.until - checked.issued <= 120000)
    const view = response.receipt.payload
    assert.equal(typeof view, 'string')
    assert.equal(JSON.parse(view).binding, request.binding)
    assert.ok(!view.includes(request.nonce))
    for (const secret of [org, actor, project, token, 'Check only', 'Launch test']) {
      assert.ok(!view.includes(secret))
      assert.ok(!JSON.stringify(request).includes(secret))
    }
    const after = await api.send('focus', { project }, token)
    assert.equal(before.cursor, after.cursor)
    assert.equal(after.assigned.length, 0)
    await assert.rejects(verifyConnection(response.receipt, keys[0], pin, request, scope, checked.until))
    await assert.rejects(
      verifyConnection(response.receipt, keys[0], pin, await connectionRequest(scope), scope),
    )
    await assert.rejects(
      verifyConnection(response.receipt, keys[0], pin, request, { ...scope, project: 'prj_other' }),
    )
    await assert.rejects(
      verifyConnection(response.receipt, keys[0], pin, request, { ...scope, permissions: ['read'] }),
    )
    await assert.rejects(verifyConnection(response.receipt, keys[0], 'x'.repeat(43), request, scope))
  }
})
test('the host requires independent pins, the approved request and the configured transport before sending', async () => {
  const request = await connectionRequest(fields('api'))
  let sent = 0
  const offline = () => {
    sent++
    throw Error('unexpected network')
  }
  for (const options of [{ actor: undefined }, { pin: undefined }, { pin: 'short' }]) {
    await assert.rejects(host({ fetch: offline, ...options }).checkAccess(request), {
      code: 'host_pins_required',
    })
  }
  const unknown = host({ actor: undefined })
  await unknown.doctor()
  await assert.rejects(unknown.checkAccess(request), { code: 'host_pins_required' })
  for (const options of [{ actor: 'agent:other' }, { project: 'prj_other' }, { transport: 'mcp' }])
    await assert.rejects(host({ fetch: offline, ...options }).checkAccess(request), {
      code: 'connection_changed',
    })
  for (const changed of [
    { nonce: crypto.randomUUID() },
    { version: crypto.randomUUID() },
    { at: 0 },
    { permissions: ['read'] },
    { source: 'unexpected' },
  ])
    await assert.rejects(host({ fetch: offline }).checkAccess({ ...request, ...changed }), {
      code: 'connection_changed',
    })
  assert.equal(sent, 0)
})
test('receipt lifetime ends with the challenge and only the exact signed document is evidence', async () => {
  const scope = fields('api')
  const request = await connectionRequest(scope, Date.now() - 240000)
  const { receipt } = await host().checkAccess(request)
  const verify = (record, now) => verifyConnection(record, keys[0], pin, request, scope, now)
  const { issued, until } = await verify(receipt)
  assert.equal(until, request.at + 300000)
  assert.equal((await verify(receipt, until - 1)).issued, issued)
  await assert.rejects(verify(receipt, issued - 5001))
  await assert.rejects(verify(receipt, until))
  for (const doc of [
    { ...receipt, payload: receipt.payload + ' ' },
    { ...receipt, payload: '{}' },
    { ...receipt, header: {} },
    { ...receipt, signature: '' },
    { ...receipt, protected: '' },
    JSON.stringify(receipt),
  ])
    await assert.rejects(verify(doc))
  const witness = await api.grant(project, 'Independent reproduction', ['witness'])
  const input = { project, nonce: request.nonce, at: request.at, binding: request.binding }
  assert.equal((await api.command('connection.proof', input, witness.secret)).status, 403)
  const readOnly = await api.grant(project, 'Inspection', ['read'])
  const ro = { ...scope, actor: readOnly.grant.actor, permissions: ['read'] }
  const expected = await connectionRequest(ro)
  const result = await host({ actor: ro.actor, token: readOnly.secret }).checkAccess(expected)
  assert.ok((await verifyConnection(result.receipt, keys[0], pin, expected, ro)).until > Date.now())
  const list = (await api.post('/api/v1/grants', { action: 'runners', project, connection: 'direct' })).body
    .data
  assert.ok(
    list.items.every((item) => item.permissions.includes('read') && item.actor !== witness.grant.actor),
  )
  await api.post('/api/v1/grants', { action: 'revoke', id: readOnly.grant.id })
})

test('an unversioned deployment never issues a connection receipt', async (t) => {
  const isolated = await runtime({ artifact: process.env.EDGE_BUNDLE, secrets: { RELEASE: {} } })
  t.after(() => isolated.dispose())
  const local = http(isolated)
  const target = (
    await local.send('project.create', { name: 'Unversioned', goal: 'Check a local deployment.' })
  ).id
  const runner = await local.grant(target, 'No release', permissions)
  const { nonce, at, binding } = await connectionRequest({
    ...fields('api'),
    project: target,
    actor: runner.grant.actor,
  })
  const reply = await local.command(
    'connection.proof',
    { project: target, nonce, at, binding },
    runner.secret,
  )
  assert.equal(reply.status, 503)
  assert.equal(reply.body.error.code, 'release_unknown')
  assert.equal((await local.send('proof.key')).version, null)
})
test('scope is computed from the current release and effective grant, not a supplied list or digest', async () => {
  const scope = fields('api')
  for (const change of [
    { permissions: ['read'] },
    { permissions: ['read', 'work', 'verify'] },
    { version: crypto.randomUUID() },
  ]) {
    const request = await connectionRequest({ ...scope, ...change })
    await assert.rejects(host().checkAccess(request), { code: 'connection_changed' })
  }
  const { nonce, at, binding } = await connectionRequest(scope)
  const input = { project, nonce, at, binding }
  const asMember = await api.command('connection.proof', input)
  assert.equal(asMember.status, 403)
  const batch = await api.post(
    '/api/v1/batch',
    { commands: [{ op: 'connection.proof', input }, { op: 'proof.key' }] },
    token,
  )
  assert.equal(batch.body.data.results[0].error.code, 'standalone_required')
  assert.equal(batch.body.data.results[1].status, 200)
  const stale = await api.command('connection.proof', { ...input, at: at - 301000 }, token)
  assert.equal(stale.body.error.code, 'check_expired')
  const fresh = await connectionRequest(scope)
  await api.send('policy.save', { expected: 0, values: { pause: true } })
  await assert.rejects(host().checkAccess(fresh), { code: 'agents_paused' })
  await api.send('policy.save', { expected: 1, values: { pause: false } })
  const paths = (await api.post('/api/v1/grants', { action: 'runners', project, connection: 'direct' }))
    .body.data
  assert.equal(paths.items[0].actor, actor)
  await api.post('/api/v1/grants', { action: 'revoke', id: paths.items[0].id })
  await assert.rejects(host().checkAccess(fresh), { code: 'reauthorize' })
})
