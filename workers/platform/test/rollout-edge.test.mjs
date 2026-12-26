import { test } from 'node:test'
import assert from 'node:assert/strict'
import { http, runtime, org } from './runtime.mjs'
import { Poggle } from '../sdk/client.mjs'

test('an explicitly assigned canary observer reports an interval over MCP and reconciles the same key through the SDK', async (t) => {
  const edge = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => edge.dispose())
  const api = http(edge)
  const project = (
    await api.send('project.create', { name: 'Rehearsal', goal: 'Measure a candidate with real limits.' })
  ).id
  const agent = await api.grant(project, 'Record intervals', ['read', 'observe'])
  const regular = await api.grant(project)
  const rpc = async (method, params = {}, token = agent.secret) => {
    const reply = await edge.dispatchFetch('https://admetos.si/mcp/apps/poggle', {
      method: 'POST',
      headers: api.headers(token),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    assert.equal(reply.status, 200)
    return (await reply.json()).result
  }
  const tool = async (name, args, token) =>
    JSON.parse((await rpc('tools/call', { name, arguments: args }, token)).content[0].text)
  assert.deepEqual(
    (await rpc('tools/list')).tools.map((x) => x.name),
    ['view', 'sample', 'guide'],
  )
  const assignment = await tool('view', { view: 'catalog', input: { id: '51' } })
  assert.ok(assignment.items[0].source)
  await api.send('suite.publish', {
    project,
    slug: 'rehearsal',
    name: 'Accepted build',
    expected: 0,
    cases: [{ key: 'checksum', expected: 'valid' }],
  })
  const task = (
    await api.send('work.plan', {
      project,
      tasks: [{ title: 'Publish manifest', acceptance: 'Check every byte', suite: 'rehearsal' }],
    })
  ).tasks[0].id
  const session = (await api.send('work.claim', { project, task }, regular.secret)).leases[0].session
  const submitted = await api.send(
    'work.step',
    { task, session, action: 'submit', progress: 'Validated the manifest.', artifact: { output: 'valid' } },
    regular.secret,
  )
  const run = submitted.run
  await api.send(
    'work.review',
    { task, run, expected: submitted.version, decision: 'accept', reason: 'Confirmed the manifest bytes.' },
    'demo.reviewer',
  )
  const expected = (await api.send('task', { id: task })).version
  const build = 'build-29'
  let head = await api.send('rollout.open', {
    task,
    run,
    expected,
    build,
    title: 'Verify canary',
    steps: ['Compare the build bytes'],
    done: 'Metrics stay within bounds.',
    maxErrorBps: 100,
    maxLatencyMs: 300,
    maxExposureBps: 500,
    budgetCents: 10,
    minSamples: 100,
    freshnessSeconds: 60,
    observer: agent.grant.actor,
  })
  const id = head.id
  for (const action of ['step', 'submit', 'approve', 'canary']) {
    head = await api.send(
      'rollout.update',
      { id, expected: head.version, action, evidence: 'Checked.' },
      action === 'approve' ? 'demo.reviewer' : 'demo.owner',
    )
  }
  const view = await tool('view', { view: 'rollout', input: { id } })
  assert.equal(view.can.sample, true)
  const sample = {
    id,
    expected: head.version,
    evidence: 'Check 140',
    build,
    at: new Date().toISOString(),
    samples: 200,
    errors: 0,
    latencyMs: 202,
    spentCents: 4,
    exposureBps: 425,
  }
  const key = crypto.randomUUID()
  assert.equal((await tool('sample', { key, ...sample }, regular.secret)).code, 'scope_required')
  const receipt = await tool('sample', { key, ...sample })
  assert.equal(receipt.stage, 'canary')
  const client = new Poggle({
    org,
    project,
    actor: agent.grant.actor,
    token: agent.secret,
    fetch: (u, o) => edge.dispatchFetch(u, { ...o, redirect: 'manual' }),
  })
  assert.deepEqual(await client.sample(sample, { key }), receipt)
  const audit = await client.checkRollout(id, { receipt, pageSize: 2 })
  assert.equal(audit.history, 'consistent')
  assert.equal(audit.pinnedVersion, receipt.version)
  await assert.rejects(
    () => client.checkRollout(id, { receipt: { ...receipt, head: 'not-the-retained-digest' } }),
    (e) => e.code === 'rollout_pin_mismatch',
  )
  await assert.rejects(
    () => client.checkRollout(id, { maxEntries: 3 }),
    (e) => e.code === 'history_limit',
  )
  assert.equal((await client.read('rollouts')).items[0].version, view.version + 1)
  const browser = await api.send('rollout', { id })
  const projected = await tool('view', { view: 'rollout', input: { id } })
  assert.equal(browser.can.complete, true)
  assert.equal(projected.can.complete, false)
  assert.deepEqual(projected.history, browser.history)
  assert.equal(projected.history[0].digest, receipt.head)
  assert.equal(projected.history[0].measurement.errors, 0)
  assert.equal((await client.read('assumptions', { items: browser.contract.watch })).status, 'clean')
})
