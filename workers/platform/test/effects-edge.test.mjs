import test from 'node:test'
import assert from 'node:assert/strict'
import { Poggle, runWave, checkEffectProof, digestJson } from '../sdk/client.mjs'
import { runCommand } from '../sdk/poggle.mjs'
import { runtime, http, org } from './runtime.mjs'

async function begin(t) {
  const edge = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => edge.dispose())
  const api = http(edge)
  const { id: project } = await api.send('project.create', {
    name: 'Approval',
    goal: 'Check the actual source',
  })
  const { secret, grant } = await api.grant(project, 'Verifier', ['read', 'work', 'verify'])
  const client = new Poggle({
    project,
    org,
    actor: grant.actor,
    token: secret,
    fetch: (url, init) => edge.dispatchFetch(url, { ...init, redirect: 'manual' }),
  })
  const save = async (condition, opts = {}) =>
    api.send('effect.save', { action: 'create', project, name: 'Inspect source', condition, ...opts })
  const tool = async (name, args) => {
    const { body } = await api.post(
      '/api/mcp',
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      secret,
    )
    assert.ok(!body.result.isError, JSON.stringify(body.result.content))
    return JSON.parse(body.result.content[0].text)
  }
  return { edge, api, project, secret, client, save, tool }
}
test('approved checks are signed as independent observations. MCP sees the SDK and the CLI verifies the original rule', async (t) => {
  const { client, save, project, tool, api, secret } = await begin(t)
  const urn = 'urn:admetos:operate:task:closing'
  const rule = await save({
    effect: 'field_changed',
    urn,
    field: 'state',
    value: 'done',
    event_id: 'event1',
  })
  const { id, digest } = rule
  const scope = { id, digest }
  const data = await tool('view', { view: 'effects', input: { limit: 1 } })
  assert.equal(data.items[0].id, id)
  const request = { ...scope, key: 'observation.test' }
  const observed = await tool('observe_effect', request)
  const read = await tool('view', { view: 'effect.proof', input: { id: observed.id } })
  const key = (await client.read('proof.key')).keys[0]
  const checked = await client.checkEffect(observed.id, { rule: id, digest, pin: key.kid })
  assert.equal(checked.source, 'admetos')
  assert.equal(checked.current, true)
  assert.equal(await digestJson(read.record), checked.recordDigest)
  assert.equal(read.record.evidence[0].observed.event, 'event1')
  assert.deepEqual(await tool('observe_effect', request), observed)
  const status = await runCommand(
    client,
    ['check-effect', observed.id],
    [Buffer.from(JSON.stringify({ rule: id, digest }))],
  )
  assert.equal(status.result, 'verified')
  assert.equal(status.current, true)
  const check = (record, expected = {}) =>
    checkEffectProof(record, [key], { org, project, id: observed.id, rule: id, digest, ...expected })
  assert.equal((await check(read)).current, true)
  await assert.rejects(check({ ...read, record: { ...read.record, result: 'unknown' } }))
  await assert.rejects(check({ ...read, definition: { ...read.definition, daily: 900 } }))
  for (const expected of [
    { org: 'org_else' },
    { pin: 'other' },
    { rule: 'different' },
    { session: 'fake' },
    { id: 'obs_other' },
    { digest: '0'.repeat(64) },
  ])
    await assert.rejects(check(read, expected))
  await assert.rejects(
    checkEffectProof(
      read,
      [key],
      { org, project, id: observed.id, rule: id, digest },
      new Date(Date.now() + 310000),
    ),
  )
  await api.send('effect.save', { action: 'retire', id, digest })
  assert.equal((await client.checkEffect(observed.id, { rule: id, digest })).current, false)
  assert.equal((await api.command('effect.check', scope, secret)).status, 409)
})
test('a session can check a public document and submit only the signed observation reference for its exact task', async (t) => {
  const { client, save, api, project, secret } = await begin(t)
  const { id, digest } = await save(
    { effect: 'url_serves', target: 'issuer', contains: 'oauth2' },
    { sessionOnly: true },
  )
  const grader = { kind: 'effect_evidence', expected: { id, digest } }
  await api.send('suite.publish', {
    project,
    slug: 'published',
    name: 'Document check',
    expected: 0,
    cases: [{ key: 'document', grader }],
  })
  const task = (
    await api.send('work.plan', {
      project,
      tasks: [{ title: 'Check issuer', acceptance: 'Confirm discovery', suite: 'published' }],
    })
  ).tasks[0].id
  const { session } = (await api.send('work.claim', { project, task }, secret)).leases[0]
  const a = await client.observeEffect({ id, digest, session }, { key: 'request.issuer' })
  assert.equal(a.current, true)
  assert.equal(a.result, 'verified')
  assert.equal(a.observation, a.id)
  assert.equal(a.output, undefined)
  const result = await client.report(
    {
      session,
      task,
      action: 'submit',
      progress: 'Checked',
      artifact: { output: 'issuer available' },
      observations: { document: a.observation },
    },
    { key: 'submitted.issuer' },
  )
  assert.equal(result.verdict, 'pass')
  const r = await client.read('run', { id: result.run })
  assert.ok(r.evidence[0].detail.includes(a.id))
  assert.equal(r.evidence[0].observation.digest, a.recordDigest)
  assert.equal(r.output_digest, await digestJson({ output: 'issuer available' }))
  assert.equal(r.evidence[0].grader, 'effect_evidence')
  assert.equal((await api.command('effect.check', { id, digest, session }, secret)).status, 409)
})
test('a foreign request cannot choose a probe, missing records remain unknown and retries make a single observation', async (t) => {
  const { client, save, secret, api, project } = await begin(t)
  const rule = await save({ effect: 'record_exists', urn: 'urn:admetos:stored:memory:absent' })
  const request = { id: rule.id, digest: rule.digest }
  const result = await client.observeEffect(request, { key: 'request.silent' })
  assert.equal(result.result, 'unknown')
  assert.equal(result.current, false)
  assert.equal(result.output, undefined)
  assert.equal((await client.observeEffect(request, { key: 'request.silent' })).id, result.id)
  assert.equal((await client.read('effect', { id: rule.id })).number, 1)
  assert.equal(
    (await api.command('effect.check', { ...request, url: 'https://example.com/' }, secret)).status,
    400,
  )
  const local = await save({
    effect: 'field_changed',
    urn: 'urn:admetos:poggle:project:' + project,
    field: 'status',
    value: 'active',
  })
  const input = { id: local.id, digest: local.digest }
  const mixed = await api.post(
    '/api/v1/batch',
    {
      commands: [
        { op: 'effect.check', input, key: 'double.1' },
        { op: 'effect.check', input, key: 'double.2' },
      ],
    },
    secret,
  )
  assert.ok(mixed.body.data.results.every((r) => r.status === 400))
  const a = await client.observeEffect(input, { key: 'project.current' })
  assert.equal(a.current, true)
  assert.equal(a.source, 'poggle')
  assert.equal((await client.read('effect', { id: local.id })).number, 1)
})

test('a trusted runner attaches current source evidence outside the independently signed artifact', async (t) => {
  const { client, save, api, project } = await begin(t)
  const { id, digest } = await save(
    { effect: 'record_exists', urn: 'urn:admetos:poggle:project:' + project },
    { sessionOnly: true },
  )
  const grader = { kind: 'effect_evidence', expected: { id, digest } }
  await api.send('suite.publish', {
    project,
    slug: 'live',
    name: 'Freshness',
    expected: 0,
    cases: [
      { key: 'valid', grader },
      { key: 'answer', expected: 'ready' },
    ],
  })
  const task = (
    await api.send('work.plan', {
      project,
      tasks: [{ title: 'Check workspace', acceptance: 'Check for revision', suite: 'live' }],
    })
  ).tasks[0].id
  let observed
  const { jobs } = await runWave(client, {
    task,
    confirm: true,
    perform: async (job, ctx) => {
      observed = await ctx.observe({ id, digest }, { key: 'observe.' + job.session })
      return {
        action: 'submit',
        progress: 'Read the pinned record.',
        artifact: { output: 'ready' },
        observations: { valid: observed.observation },
        usage: { tokens: 0, cents: 0 },
      }
    },
  })
  assert.equal(jobs.length, 1)
  assert.ok(observed?.current)
  assert.equal(jobs[0].checked, true, JSON.stringify(jobs))
  assert.equal(jobs[0].verdict, 'pass')
  const run = await client.read('run', { id: jobs[0].run })
  assert.equal(run.output_digest, await digestJson({ output: 'ready' }))
  assert.equal(run.evidence[0].observation.id, observed.id)
  assert.equal(run.evidence[0].observation.digest, observed.recordDigest)
  assert.equal(
    (await client.checkEffect(observed.id, { rule: id, digest, session: jobs[0].session })).result,
    'verified',
  )
})
