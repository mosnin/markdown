import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { origin, org, runtime, http } from './runtime.mjs'

let m, api, project, grant
before(async () => {
  m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  api = http(m)
  project = (
    await api.send('project.create', {
      name: 'Release',
      goal: 'Only accept tested results',
      maxActive: 100,
    })
  ).id
  grant = await api.grant(project)
  await api.send('suite.publish', {
    name: 'Acceptance',
    project,
    slug: 'accept',
    expected: 0,
    cases: [{ key: 'ok', expected: 'ready' }],
  })
})
after(async () => {
  await m?.dispose()
})
test('Cloudflare · session, origin, workspace and cookie boundaries', async () => {
  for (const path of ['/api/v1/command', '/api/v1/verify', '/api/mcp']) {
    const x = await api.post(path, {}, null)
    assert.equal(x.status, 401)
    assert.equal(x.headers.get('cache-control'), 'private, no-store')
  }
  const x = await api.post('/api/v1/command', { op: 'workspace' }, 'demo.owner', org, {
    origin: 'https://elsewhere.example',
  })
  assert.equal(x.status, 403)
  assert.equal((await api.command('projects', {}, 'demo.owner', undefined, 'org_home')).status, 409)
  assert.equal((await api.send('projects', {}, 'demo.personal', undefined, 'org_home')).items.length, 0)
  assert.equal((await api.post('/api/v1/grants', { action: 'list' }, 'demo.reviewer')).status, 403)
  const sign = await m.dispatchFetch(origin + '/auth/start', { redirect: 'manual' })
  assert.equal(sign.status, 303)
  assert.match(sign.headers.get('set-cookie'), /HttpOnly; SameSite=Lax; Secure/)
  const app = await m.dispatchFetch(origin + '/app/work', { redirect: 'manual' })
  assert.equal(app.status, 303)
  assert.equal(app.headers.get('location'), '/auth/start?next=%2Fapp%2Fwork')
  const detail = await m.dispatchFetch(origin + '/app/suite/report?version=2&project=pr_a&q=ephemeral', {
    redirect: 'manual',
  })
  assert.equal(
    decodeURIComponent(detail.headers.get('location')),
    '/auth/start?next=/app/suite/report?project=pr_a&version=2',
  )
  const archive = await m.dispatchFetch(origin + '/app/spaces?page=decision&query=secret', {
    redirect: 'manual',
  })
  assert.equal(decodeURIComponent(archive.headers.get('location')), '/auth/start?next=/app/spaces')
  const r = await m.dispatchFetch(origin + '/')
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.match(await r.text(), /Continue with Admetos/)
})
test('Cloudflare · only one of 40 simultaneous claims wins and all retries read the same lease', async () => {
  const id = (
    await api.send('work.plan', { project, tasks: [{ title: 'Exclusive', acceptance: 'One grant' }] })
  ).tasks[0].id
  const keys = Array.from({ length: 40 }, () => crypto.randomUUID())
  const attempt = (k) => api.send('work.claim', { project, task: id }, grant.secret, k)
  const result = await Promise.all(keys.map(attempt))
  assert.equal(result.flatMap((r) => r.leases).length, 1)
  assert.deepEqual(await Promise.all(keys.map(attempt)), result)
  const [lease] = result.flatMap((r) => r.leases)
  const submitted = await api.send(
    'work.step',
    {
      action: 'submit',
      task: id,
      session: lease.session,
      progress: 'Verified manually',
      artifact: { output: 'Complete' },
    },
    grant.secret,
  )
  assert.equal(submitted.state, 'review')
  assert.equal(submitted.verdict, 'hold')
  const approval = {
    task: id,
    run: submitted.run,
    expected: submitted.version,
    decision: 'accept',
    reason: 'Reviewed this revision.',
  }
  assert.equal((await api.command('work.review', approval)).status, 403)
  assert.equal((await api.send('work.review', approval, 'demo.reviewer')).state, 'accepted')
})
test('Cloudflare · transaction rollback and independent batch receipts', async () => {
  const input = {
    project,
    tasks: [
      { title: 'Should roll back', acceptance: 'Never exists' },
      { title: 'Invalid', acceptance: 'Never', requires: ['missing'] },
    ],
  }
  assert.equal((await api.command('work.plan', input)).status, 400)
  assert.equal((await api.send('work', { q: 'Should roll back' })).items.length, 0)
  const command = {
    op: 'work.plan',
    key: 'plan.batch',
    input: { project, tasks: [{ title: 'Valid task', acceptance: 'Has a fixture' }] },
  }
  const b = await api.post('/api/v1/batch', { commands: [command, { op: 'unknown' }, command] })
  assert.deepEqual(
    b.body.data.results.map((r) => r.status),
    [200, 400, 200],
  )
  assert.equal(b.body.data.results[2].replayed, true)
  assert.deepEqual(b.body.data.results[0].data, b.body.data.results[2].data)
})
test('Cloudflare · deterministic grades, JSON Schema, RE2 and native unknown handling', async () => {
  const cases = [
    { key: 'ok', expected: 'yes' },
    {
      key: 'spec',
      grader: {
        kind: 'json_schema',
        schema: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'] },
      },
    },
    { key: 'stamp', grader: { kind: 'regex', pattern: '^build-[0-9]+$' } },
    { key: 'cost', grader: { kind: 'numeric', expected: 2, tolerance: 0.01 } },
    { key: 'text', grader: { kind: 'contains', expected: 'source' } },
  ]
  const standard = await api.send('suite.publish', {
    name: 'Types',
    slug: 'types',
    expected: 0,
    cases,
    project,
  })
  const body = {
    urn: 'urn:admetos:pipes:run:abc',
    suite: 'types',
    outputs: { ok: 'yes', spec: { count: 7 }, stamp: 'build-14', cost: 2.001, text: 'see source' },
  }
  const key = crypto.randomUUID()
  const grade = () => api.post('/api/v1/verify', body, grant.secret, undefined, { 'idempotency-key': key })
  const q = await grade()
  assert.equal(q.body.data.subject, body.urn)
  assert.equal(q.body.data.subject_urn, body.urn)
  assert.deepEqual(q.body.data.suite, { id: standard.id, slug: 'types', name: 'Types' })
  assert.equal(q.body.data.suite_slug, 'types')
  assert.equal(q.body.data.regressed, false)
  assert.equal(q.body.data.baseline_pass_rate, null)
  assert.equal(q.status, 200)
  assert.equal(q.body.data.verdict, 'pass', JSON.stringify(q.body.data.evidence))
  assert.equal(q.body.data.passed, 5)
  const v = await api.post(
    '/api/v1/verify',
    { ...body, outputs: { ...body.outputs, stamp: 'invalid' } },
    grant.secret,
  )
  assert.equal(v.body.data.gate_verdict, 'stop')
  const h = await api.post('/api/v1/verify', { urn: body.urn, suite: 'types' }, grant.secret)
  assert.equal(h.body.data.verdict, 'hold')
  const read = await m.dispatchFetch(origin + '/api/v1/verifications/' + q.body.data.run_id, {
    headers: api.headers(grant.secret),
  })
  const stored = (await read.json()).data
  assert.equal(stored.current, true)
  assert.equal(stored.suite, 'types')
  assert.deepEqual(stored.suite_info, q.body.data.suite)
  await api.send('suite.publish', { name: 'Updated', slug: 'types', expected: 1, cases, project })
  const retry = await grade()
  assert.equal(retry.body.meta.replayed, true)
  assert.deepEqual(retry.body.data, q.body.data)
  const next = await api.send('verify', body, grant.secret)
  assert.equal(next.suite, 'types')
  assert.equal(next.suite_info.name, 'Updated')
  assert.notEqual(next.suite_info.id, standard.id)
})
test('Cloudflare · Admetos MCP route, scopes, compact focus, cursor recovery and report', async () => {
  const url = 'https://admetos.si/mcp/apps/poggle'
  const invoke = async (method, params, token = grant.secret) => {
    const r = await m.dispatchFetch(url, {
      method: 'POST',
      headers: api.headers(token),
      body: JSON.stringify({ jsonrpc: '2.0', id: 42, method, params }),
    })
    assert.equal(r.status, 200)
    return (await r.json()).result
  }
  const init = await invoke('initialize', { protocolVersion: '2025-06-18' })
  assert.equal(init.protocolVersion, '2025-06-18')
  const tools = (await invoke('tools/list', {})).tools
  assert.deepEqual(
    tools.map((t) => t.name),
    ['view', 'claim', 'report', 'verify', 'observe_effect', 'record', 'guide'],
  )
  assert.deepEqual(tools.find((t) => t.name === 'claim')._meta['com.admetos/scopes'], [
    'context:read',
    'context:write',
  ])
  const denied = await invoke('tools/call', { name: 'plan', arguments: {} })
  assert.equal(denied.isError, true)
  const call = async (name, args) =>
    JSON.parse((await invoke('tools/call', { name, arguments: args })).content[0].text)
  const before = await call('view', { view: 'focus' })
  assert.equal(before.org, org)
  assert.equal(before.actor, grant.grant.actor)
  assert.equal(before.project, project)
  const id = (
    await api.send('work.plan', {
      project,
      tasks: [{ title: 'Continue through MCP', acceptance: 'Ready', suite: 'accept' }],
    })
  ).tasks[0].id
  const delta = await call('view', { view: 'focus', input: { after: before.cursor } })
  assert.equal(delta.changes[0][2], id)
  const {
    leases: [l],
  } = await call('claim', { key: 'mcp.test.claim', task: id })
  const result = await call('report', {
    key: 'mcp.test.step',
    task: id,
    session: l.session,
    action: 'submit',
    progress: 'Completed',
    artifact: { output: 'ready' },
  })
  assert.equal(result.verdict, 'pass')
  assert.equal(result.state, 'review')
  assert.equal(
    (await call('view', { view: 'receipt', input: { key: 'mcp.test.step' } })).result.run,
    result.run,
  )
  const userWrite = await call('view', { view: 'work.plan', input: { tasks: [] } })
  assert.equal(userWrite.code, 'invalid_view')
})
test('Cloudflare · a revoked grant loses its lease even when another tab cached the assignment', async () => {
  const {
    secret,
    grant: { id },
  } = await api.grant(project, 'Build 2')
  const task = (
    await api.send('work.plan', { project, tasks: [{ title: 'Fence work', acceptance: 'Transfer' }] })
  ).tasks[0].id
  const {
    leases: [l],
  } = await api.send('work.claim', { project, task }, secret)
  assert.ok(l.session)
  const revoke = await api.post('/api/v1/grants', { action: 'revoke', id })
  assert.equal(revoke.status, 200)
  assert.equal(
    (await api.command('work.step', { action: 'heartbeat', session: l.session, task }, secret)).status,
    401,
  )
  const {
    leases: [next],
  } = await api.send('work.claim', { project, task }, grant.secret)
  assert.notEqual(l.session, next.session)
})
test('Cloudflare · hibernatable socket sends a change hint without the content', async () => {
  const r = await m.dispatchFetch(origin + '/live?workspace=' + org, {
    headers: { ...api.headers(), upgrade: 'websocket' },
  })
  assert.equal(r.status, 101)
  const socket = r.webSocket
  const seen = []
  const result = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No live hint')), 3000)
    socket.addEventListener('message', (e) => {
      seen.push(e.data)
      if (e.data === 'changed') {
        clearTimeout(timer)
        resolve()
      }
    })
  })
  socket.accept()
  await api.send('note.save', { title: 'Confidential', body: 'Private', expected: 0 })
  await result
  assert.deepEqual(seen, ['ready', 'changed'])
  socket.close(1000)
})

import { jwtVerify, createLocalJWKSet } from 'jose'
test('Cloudflare · a workspace can sign an observation. A revision produces a new observation without changing prior evidence', async () => {
  const { send } = api
  const id = (
    await send('work.plan', {
      project,
      tasks: [{ title: 'Prove a result', acceptance: 'Ready', suite: 'accept' }],
    })
  ).tasks[0].id
  const [l] = (await send('work.claim', { project, task: id }, grant.secret)).leases
  const outcome = await send(
    'work.step',
    { task: id, session: l.session, action: 'submit', progress: 'Ready', artifact: { output: 'ready' } },
    grant.secret,
  )
  const approval = await send(
    'work.review',
    {
      task: id,
      run: outcome.run,
      expected: outcome.version,
      decision: 'accept',
      reason: 'Read the result and checked it.',
    },
    'demo.reviewer',
  )
  const keyURL = origin + '/api/v1/proof-key'
  const key = await m.dispatchFetch(keyURL, { headers: api.headers(grant.secret) })
  const reply = await key.json()
  assert.equal(key.status, 200, JSON.stringify(reply.error))
  const jwks = reply.data
  assert.equal(jwks.keys.length, 1)
  assert.ok(!('d' in jwks.keys[0]))
  const options = {
    issuer: origin,
    audience: 'urn:admetos:verification',
    algorithms: ['ES256'],
    typ: 'poggle-proof+jwt',
  }
  const fresh = await send('proof', { id: outcome.run }, grant.secret)
  const verify = (proof) => jwtVerify(proof.receipt, createLocalJWKSet(jwks), options)
  const before = (await verify(fresh)).payload
  assert.equal(before.accepted, true)
  assert.equal(before.independent, true)
  assert.equal(before.grade, 'pass')
  assert.equal(before.exp - before.iat, 300)
  const foreign = await send('proof.key', {}, 'demo.personal', undefined, 'org_home')
  assert.notEqual(foreign.keys[0].kid, jwks.keys[0].kid)
  await send('work.revise', {
    id,
    action: 'revise',
    expected: approval.version,
    reason: 'Change of spec',
    changes: { title: 'Another result' },
  })
  const next = await m.dispatchFetch(origin + '/api/v1/proofs/' + outcome.run, {
    headers: api.headers(grant.secret),
  })
  const after = (await verify((await next.json()).data)).payload
  assert.equal(after.accepted, false)
  assert.equal(after.current, false)
  assert.equal(after.record_digest, before.record_digest)
  assert.equal(after.decision_digest, before.decision_digest)
  const history = await send('run', { id: outcome.run }, grant.secret)
  assert.equal(history.requirement.title, 'Prove a result')
  assert.equal(history.record_digest, before.record_digest)
})

test('Cloudflare · concurrent multi-slot claims across grants share project resource limits', async () => {
  const project = (
    await api.send('project.create', {
      name: 'Shared targets',
      goal: 'Serialize each service',
      maxActive: 32,
    })
  ).id
  const grants = await Promise.all(Array.from({ length: 5 }, (_, i) => api.grant(project, 'Operator ' + i)))
  const tasks = (
    await api.send('work.plan', {
      project,
      tasks: Array.from({ length: 64 }, (_, i) => ({
        title: 'Review ' + i,
        acceptance: 'No concurrent edits',
        resources: ['service:' + (i % 8), 'slice:' + i],
      })),
    })
  ).tasks
  const jobs = Array.from({ length: 24 }, (_, i) => ({
    grant: grants[i % grants.length],
    key: crypto.randomUUID(),
  }))
  const wave = () =>
    Promise.all(
      jobs.map(({ grant, key }) =>
        api.send('work.claim', { project, slots: [{}, {}, {}] }, grant.secret, key),
      ),
    )
  const first = await wave()
  const active = first.flatMap((r, i) => r.leases.map((lease) => ({ ...lease, by: jobs[i].grant.secret })))
  assert.equal(active.length, 8)
  assert.equal(new Set(active.flatMap((t) => t.resources)).size, 16)
  assert.deepEqual(await wave(), first)
  assert.equal((await api.send('focus', { project })).ready, 0)
  const held = tasks.find((t) => !active.some((l) => l.task === t.id))
  const { waiting } = await api.send('brief', { id: held.id })
  const leader = active.find((t) => t.task === waiting[0].task)
  assert.equal(
    (await api.send('work.claim', { project, task: held.id }, grants[4].secret)).reason,
    'resource_busy',
  )
  await api.send(
    'work.step',
    {
      task: leader.task,
      session: leader.session,
      action: 'handoff',
      progress: 'Checked',
      next: 'Continue with a new grant',
    },
    leader.by,
  )
  assert.equal((await api.send('focus', { project })).ready, 8)
  const next = await api.send('work.claim', { project, task: held.id }, grants[4].secret)
  assert.equal(next.leases[0].task, held.id)
  assert.ok(next.leases[0].resources.includes(waiting[0].resource))
  assert.deepEqual((await api.send('work', { project, state: 'ready' })).items, [])
})

test('live pressure and acknowledged metrics require an active Admetos owner or admin', async () => {
  for (const path of ['/api/v1/monitor?live=1', '/api/v1/monitor?minutes=60']) {
    for (const identity of ['demo.reviewer', grant.secret]) {
      const denied = await m.dispatchFetch(origin + path, { headers: api.headers(identity) })
      assert.equal(denied.status, 403)
      await denied.text()
    }
    const owner = await m.dispatchFetch(origin + path, { headers: api.headers('demo.owner') })
    assert.equal(owner.status, 200)
    const { data } = await owner.json()
    const live = (data.queue ?? data).live
    assert.ok(live.active >= 0 && live.start % 60000 === 0)
    assert.ok(Number.isFinite(live.queued))
    assert.ok(!JSON.stringify(live).includes(project))
  }
})
