import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { canonical } from '../src/model.ts'
import { serviceReview } from '../shared/activation.ts'
import { http, org, origin, runtime } from './runtime.mjs'
import { defaultsFor, requirements, exportCheck } from '../ui/activation-model.ts'

test('service access binds a current browser manager and takes no client-supplied targets or declarations', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => m.dispose())
  const { post, send, grant, headers } = http(m)
  const path = '/api/v1/activation'
  const project = (
    await send('project.create', { name: 'Connection check', goal: 'Confirm the service boundary' })
  ).id
  const { secret } = await grant(project)
  await grant(project, 'Reader', ['read'])
  await grant(project, 'Witness', ['witness'])
  const check = (params = {}, token, space, extra) => post(path, params, token, space, extra)
  const basic = await check()
  assert.equal(basic.status, 200)
  assert.match(basic.headers.get('cache-control'), /no-store/)
  assert.equal(basic.body.data.counts, null)
  assert.equal(basic.body.data.local.project, null)
  const selected = await check({ project }, 'demo.verifier')
  const x = selected.body.data
  assert.equal(selected.status, 200)
  assert.deepEqual(x.local, { paused: false, allowAgents: true, project: 'active' })
  assert.deepEqual(x.counts, { direct: 1, agent: 0, user: 0, witness: 1 })
  const live = await m.dispatchFetch(origin + '/.well-known/admetos-app.json')
  assert.equal(live.status, 200)
  const pin = createHash('sha256')
    .update(canonical(await live.json()))
    .digest('hex')
  assert.equal(live.headers.get('x-poggle-manifest-sha256'), pin)
  assert.equal(x.manifestPin, pin)
  assert.notEqual(pin, x.tools.digest)
  assert.equal(serviceReview(x.manifestPin), 'https://admetos.si/operator/apps?product=poggle&pin=' + pin)
  for (const bad of [undefined, null, 4, {}, [pin], pin + '?other', pin.toUpperCase()])
    assert.equal(serviceReview(bad), null)
  assert.equal(x.tools.expected.length, 14)
  assert.equal(x.discovery, 'unchecked')
  for (const term of [org, secret, project, 'Connection check', 'user:', 'verifier', 'demo.', 'pga_'])
    assert.ok(!JSON.stringify(x).includes(term))
  const graph = await check({ project, probe: 'graph' })
  assert.equal(graph.body.data.services.read, 'confirmed')
  assert.equal(graph.body.data.services.publish, 'unchecked')
  assert.equal((await check({ probe: 'discovery' })).body.data.discovery, 'unpublished')
  assert.equal((await check({ probe: 'publish' })).body.data.services.publish, 'denied')
  for (const input of [
    { project: 'other' },
    { probe: 'write' },
    { probe: ['graph'] },
    { probe: null },
    { project: null },
    { owner: org },
    { org },
    { slug: 'other' },
    { manifest: {} },
    { manifestPin: pin },
    { project, tools: [] },
    { probe: 'graph', scope: 'events:publish' },
    { url: 'https://example.invalid' },
    null,
    [],
  ])
    assert.equal((await check(input)).status, 400)
  assert.equal((await check({ padding: 'x'.repeat(510) })).status, 413)
  assert.equal((await check({ project }, 'demo.reviewer')).status, 403)
  assert.equal((await check({ project }, secret)).status, 403)
  assert.equal((await check({ project }, undefined, '')).status, 409)
  assert.equal((await check({ project }, 'demo.owner', 'org_home')).status, 409)
  assert.equal((await check({ project }, 'demo.personal', 'org_home')).status, 404)
  assert.equal(
    (await check({ project }, 'demo.owner', org, { origin: 'https://example.invalid' })).status,
    403,
  )
  assert.equal((await check({ project }, 'demo.owner', org, { 'x-poggle-client': '' })).status, 403)
  assert.equal((await m.dispatchFetch(origin + path, { headers: headers() })).status, 405)
  const { tools } = x
  const report = {
    ...x,
    project,
    identity: org,
    counts: { ...x.counts, agent: 1, user: 1, private: secret },
    consent: { listed: true, read: true, write: true, endpoint: true },
    govern: true,
    discovery: 'confirmed',
    tools: { ...tools, aligned: tools.expected, private: secret },
  }
  assert.equal(defaultsFor('toString'), 'agent')
  for (const key of ['agent', 'user', 'direct']) {
    const result = requirements(report, key)
    assert.equal(result.unmet, undefined)
    const exported = exportCheck(report, key)
    assert.equal(exported.manifestPin, key === 'direct' ? undefined : pin)
    assert.equal(exported.grants, 1)
    assert.equal(exported.passed, result.rows.length)
    for (const term of [secret, project, org]) assert.ok(!JSON.stringify(exported).includes(term))
  }
  assert.equal(requirements(x, 'direct').unmet, undefined)
  assert.equal(requirements(x, 'user').unmet.name, 'Current sign-in')
  assert.equal(requirements(x, 'agent').unmet.name, 'Govern')
  assert.equal(
    requirements({ ...report, tools: { ...report.tools, pending: 1 } }, 'agent').unmet.name,
    'MCP tool policies',
  )
  assert.equal(requirements({ ...report, govern: false }, 'user').unmet, undefined)
  assert.equal(requirements({ ...report, services: { read: 'blocked' } }, 'graph').testable, false)
  assert.equal(requirements({ ...report, discovery: 'unsupported' }, 'agent').testable, false)
  assert.equal(requirements(graph.body.data, 'graph').unmet, undefined)
  assert.equal(requirements(graph.body.data, 'publish').unmet.status, 'untested')
})

test('sign-in carries the selected service and project without reusing a prior result', async (t) => {
  const m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => m.dispose())
  const project = 'prj_' + '3'.repeat(32)
  const path = '/app/settings/activation'
  async function next(query) {
    const redirect = await m.dispatchFetch(origin + path + '?' + query, { redirect: 'manual' })
    assert.ok([302, 303].includes(redirect.status))
    const target = new URL(redirect.headers.get('location'), origin)
    assert.equal(target.origin, origin)
    assert.equal(target.pathname, '/auth/start')
    return target.searchParams.get('next')
  }
  for (const tab of ['direct', 'user', 'agent', 'graph', 'publish']) {
    const target = await next('path=' + tab + '&scope=' + project + '&checked=123&text=unused')
    assert.equal(target, path + '?tab=' + tab + '&root=' + project)
    assert.equal(await next(target.split('?')[1]), target)
  }
  assert.equal(await next('path=other&scope=another&org=org_acme'), path + '?tab=agent&root=unavailable')
})
