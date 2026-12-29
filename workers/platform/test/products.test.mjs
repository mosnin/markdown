import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AdmetosSources, Poggle } from '../sdk/poggle.mjs'
import {
  checks,
  conditional,
  gateway,
  last,
  org,
  other,
  privateText,
  related,
  target,
} from './product-fixtures.mjs'
import { runtime, http } from './runtime.mjs'
const newKey = () => ({ key: crypto.randomUUID() })
test('nine allowlisted readers and two graph checks disclose only comparisons, preserve order and cap concurrency', async () => {
  const { params, log, stats } = gateway({ delay: 5 })
  const s = new AdmetosSources({ ...params, parallel: 3 })
  const names = params.checks.map((c) => c.key)
  const out = await s.check(names)
  assert.deepEqual(
    out.map((r) => [r.key, r.status]),
    names.map((k) => [k, 'match']),
  )
  assert.equal(stats.peak, 3)
  assert.equal(log.filter((r) => r.method === 'initialize').length, 1)
  assert.equal(log.filter((r) => r.name === 'admetos_call').length, 9)
  assert.equal(log.filter((r) => r.name === 'admetos_related').length, 2)
  assert.equal(s.remaining, 0)
  assert.ok(out.every((r) => r.digest?.length === 64))
  assert.equal(JSON.stringify({ s, out }).includes(privateText), false)
  assert.equal(JSON.stringify(out).includes('urn:'), false)
  await assert.rejects(s.check(['published']), { code: 'read_budget' })
  assert.equal(log.filter((r) => r.name === 'admetos_object').length, 1)
})
test('the authority comes from the host plan, workspace and current tools, never prompt data', async () => {
  const { params, log } = gateway()
  for (const c of [
    { ...last, via: 'direct' },
    { ...last, urn: 'https://example.com' },
    { ...last, urn: 'urn:admetos:other:task:closed' },
    { ...last, expect: { title: 'name' } },
    { ...last, expect: { exists: false } },
    { ...last, expect: {} },
    { ...last, expect: { state: 'https://example.com' } },
    { ...last, expect: { state: 'pga_something' } },
    { ...last, method: 'POST' },
    { ...last, maxAgeSeconds: 0 },
    { ...related, other: 'urn:admetos:glove:message:2' },
    { ...related, direction: 'both' },
    { ...related, pages: 5 },
    { ...checks[0], tool: 'operate.update_task' },
    { ...checks[0], via: 'product', urn: other },
    { ...checks[0], expect: { description: 'prompt' } },
    { ...checks[0], arguments: { taskId: 'different' } },
  ])
    assert.throws(() => new AdmetosSources({ ...params, checks: [c] }))
  assert.throws(() => new AdmetosSources({ ...params, team: 'apps' }))
  const source = structuredClone(checks[0])
  const host = new AdmetosSources({ ...params, checks: [source] })
  source.expect.category = 'in_progress'
  const copy = host.request('operate')
  copy.arguments.input.taskId = 'other'
  assert.equal(host.request('operate').arguments.expect.category, 'complete')
  assert.equal(host.request('operate').arguments.input.taskId, 'closing')
  await assert.rejects(host.check(['operate', 'freeform']), { code: 'comparison_required' })
  await assert.rejects(host.check(['operate', 'operate']), { code: 'comparison_required' })
  assert.equal(log.length, 0)
  assert.equal((await host.check(['operate']))[0].status, 'match')
})
test('scope mismatch, legacy gateway, declaration drift, token confusion and ambiguous identities never pass', async () => {
  for (const [config, code, contact] of [
    [{ workspace: {} }, 'wrong_workspace'],
    [{ workspace: { id: org, slug: 'different' } }, 'wrong_workspace'],
    [{ token: 'pga_' + 'a'.repeat(45) }, 'wrong_credential'],
    [{ write: true }, 'read_unavailable'],
    [{ condition: 'operate_get_task' }, 'read_contract'],
    [{ condition: conditional('operate_create_task') }, 'read_contract'],
    [
      {
        schema: {
          type: 'object',
          properties: { taskId: { type: 'string' } },
          required: ['taskId', 'project'],
        },
      },
      'read_contract',
    ],
    [{ data: { result: { taskId: 'foreign', status: { category: 'complete' } } } }, 'read_identity', true],
    [{ data: { result: { taskId: 'closing', status: { category: 'complete' } } } }, 'read_missing', true],
    [
      {
        data: {
          result: { taskId: 'closing', requiresApproval: 'false', status: { category: 'complete' } },
        },
      },
      'read_missing',
      true,
    ],
    [{ error: { isError: true, content: [{ type: 'text', text: privateText }] } }, 'mcp_refused', true],
    [
      {
        error: {
          isError: true,
          structuredContent: { status: 'pending_approval', tool: 'operate_get_task' },
          _meta: { 'com.admetos/pending': true },
        },
      },
      'pending_approval',
      true,
    ],
  ]) {
    const { params, log } = gateway(config)
    const [r] = await new AdmetosSources(params).check(['operate'])
    assert.deepEqual(r, { key: 'operate', via: 'product', status: 'unknown', reason: code })
    assert.equal(log.filter((r) => r.name === 'admetos_call').length, contact ? 1 : 0)
  }
})
test('Scalar requires a compact company read and never retries with a full contact list', async () => {
  const old = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  for (const schema of [old, { ...old, properties: { ...old.properties, summary: { type: 'string' } } }]) {
    const { params, log } = gateway({ schema })
    const [result] = await new AdmetosSources(params).check(['scalar'])
    assert.deepEqual(result, { key: 'scalar', via: 'product', status: 'unknown', reason: 'read_contract' })
    assert.equal(log.filter((r) => r.name === 'admetos_call').length, 0)
  }
  const { params, log } = gateway()
  const host = new AdmetosSources(params)
  assert.deepEqual(host.request('scalar').arguments.input, { id: 'e1', summary: true })
  assert.equal((await host.check(['scalar']))[0].status, 'match')
  assert.equal(log.filter((r) => r.name === 'admetos_call').length, 1)
})
test('graph age, explicit negative values and bounded relation pagination stay distinct', async () => {
  for (const [config, expected] of [
    [{ card: { urn: other } }, 'read_identity'],
    [{ card: { updated: '2025-01-01T00:00:00Z' } }, 'read_stale'],
    [{ card: { updated: '2999-01-01T00:00:00Z' } }, 'read_stale'],
    [{ card: { updated: 'tomorrow' } }, 'read_stale'],
    [{ card: { card: { is: 'work' } } }, 'read_missing'],
    [{ card: { card: { is: 'work', state: 'active' } } }, 'different'],
  ]) {
    const { params } = gateway(config)
    const [r] = await new AdmetosSources(params).check(['published'])
    assert.equal(r.reason ?? r.status, expected)
  }
  for (const [conf, pages, reason] of [
    [{}, 1, 'read_incomplete'],
    [{ empty: true }, 2, 'read_missing'],
    [{ empty: true, loop: true }, 3, 'read_response'],
  ]) {
    const { params } = gateway(conf)
    const [r] = await new AdmetosSources({ ...params, checks: [{ ...related, pages }] }).check(['release'])
    assert.equal(r.reason, reason)
  }
})
test('a credential rotation requires a new handshake and cached metadata never caches a product response', async () => {
  const { params, config, log } = gateway()
  const h = new AdmetosSources({ ...params, budget: 5 })
  const read = async () => (await h.check(['operate']))[0].status
  assert.equal(await read(), 'match')
  config.data = { result: { taskId: 'closing', status: { category: 'open' }, requiresApproval: false } }
  assert.equal(await read(), 'different')
  config.token = 'replacement.test.credential'
  config.workspace = { id: 'org_changed', slug: 'acme' }
  assert.equal(await read(), 'unknown')
  assert.equal(log.filter((r) => r.method === 'initialize').length, 2)
  assert.equal(log.filter((r) => r.name === 'admetos_search').length, 1)
  assert.equal(log.filter((r) => r.name === 'admetos_call').length, 2)
})
test('shared discovery, currency of product data and deadlines survive overlapping batches', async () => {
  const { params, log } = gateway({ delay: 10 })
  const another = { ...checks[0], key: 'again', expect: { category: 'complete' } }
  const s = new AdmetosSources({ ...params, checks: [checks[0], another], parallel: 1, budget: 3 })
  const one = s.check(['operate', 'again'])
  await assert.rejects(s.check(['again']), { code: 'reader_busy' })
  assert.deepEqual(
    (await one).map((r) => r.status),
    ['match', 'match'],
  )
  assert.equal(log.filter((r) => r.name === 'admetos_describe').length, 1)
  assert.equal(log.filter((r) => r.name === 'admetos_call').length, 1)
  assert.equal(s.remaining, 2)
  const { params: slow } = gateway({ delay: 1000 })
  const [v] = await new AdmetosSources({ ...slow, timeoutMs: 500 }).check(['published'])
  assert.equal(v.reason, 'timeout')
})

async function begin(t, transport = 'api') {
  const edge = await runtime({ artifact: process.env.EDGE_BUNDLE })
  t.after(() => edge.dispose())
  const api = http(edge)
  const { id: project } = await api.send('project.create', {
    name: 'Source review',
    goal: 'Check a published state.',
  })
  const grant = await api.grant(project, 'Reader', ['read', 'work', 'invoke', 'verify'])
  const client = new Poggle({
    transport,
    project,
    org,
    actor: grant.grant.actor,
    token: grant.secret,
    fetch: (url, init) => edge.dispatchFetch(url, { ...init, redirect: 'manual' }),
  })
  const { params, config, log } = gateway()
  const host = new AdmetosSources({ ...params, project, budget: 10 })
  const task = (
    await api.send('work.plan', {
      project,
      tasks: [{ title: 'Release check', source: target, acceptance: 'Confirm publication' }],
    })
  ).tasks[0].id
  const session = (await client.claim({ task }, newKey())).leases[0].session
  const save = async (urn = target, state = 'done') =>
    api.send('effect.save', {
      action: 'create',
      project,
      name: 'Owner state',
      condition: {
        effect: 'field_changed',
        urn,
        field: 'state',
        value: state,
        ...(urn === target ? { event_id: 'event1' } : {}),
      },
      sessionOnly: true,
    })
  return { client, api, host, params, config, log, project, session, save }
}
for (const transport of ['api', 'mcp'])
  test(
    'a product and graph comparison gates the exact signed observation through ' + transport,
    async (t) => {
      const { client, host, log, session, save, config } = await begin(t, transport)
      const rule = await save()
      const pin = (await client.read('proof.key')).keys[0].kid
      const action = { rule: rule.id, digest: rule.digest, session, pin, ...newKey() }
      const names = ['published', 'operate']
      const otherRule = await save('urn:admetos:operate:task:other')
      await assert.rejects(
        host.confirm(client, names, { ...action, rule: otherRule.id, digest: otherRule.digest }),
        { code: 'wrong_rule' },
      )
      await assert.rejects(host.confirm(client, ['operate'], action), { code: 'graph_required' })
      await assert.rejects(host.confirm(client, names, { ...action, digest: '0'.repeat(64) }), {
        code: 'wrong_rule',
      })
      await assert.rejects(host.confirm(client, names, { ...action, pin: undefined }), {
        code: 'expectation_required',
      })
      assert.equal(log.length, 0)
      config.data = {
        result: { taskId: 'closing', status: { category: 'in_progress' }, requiresApproval: false },
      }
      const held = await host.confirm(client, names, action)
      assert.equal(held.verified, false)
      assert.equal(held.checks[1].status, 'different')
      assert.equal(held.observation, undefined)
      assert.equal((await client.read('effect', { id: rule.id })).number, 0)
      config.data = undefined
      const r = await host.confirm(client, names, action)
      assert.equal(r.verified, true)
      assert.equal(r.observation, r.proof)
      const status = await client.checkEffect(r.observation, action)
      assert.equal(status.result, 'verified')
      assert.equal(status.current, true)
      assert.equal(status.session, session)
      assert.ok(r.expires > Date.now())
      assert.equal(JSON.stringify(r).includes(privateText), false)
      assert.equal((await client.read('effect', { id: rule.id })).number, 1)
    },
  )
test('human-gated product dispatch reads once. A match cannot be a provider change receipt', async (t) => {
  const { client, api, host, session, log } = await begin(t)
  const proposal = await client.tool(
    { action: 'request', session, ...host.request('operate'), reason: 'Check the owner state.' },
    newKey(),
  )
  const allowed = await api.send(
    'tool.decide',
    { id: proposal.id, expected: proposal.version, action: 'approve', reason: 'Check this task only.' },
    'demo.verifier',
  )
  const binding = { id: proposal.id, expected: allowed.version, digest: allowed.digest }
  const take = newKey()
  await assert.rejects(host.dispatch({ org, project: 'different' }, 'operate', binding, take), {
    code: 'wrong_workspace',
  })
  const { result, comparison } = await host.dispatch(client, 'operate', binding, take)
  assert.equal(comparison.status, 'match')
  assert.equal(result.state, 'no_effect')
  await assert.rejects(host.dispatch(client, 'operate', binding, take), { code: 'tool_reconcile' })
  assert.equal(log.filter((r) => r.name === 'admetos_call').length, 1)
  const item = await client.read('tool', { id: proposal.id })
  assert.equal(JSON.stringify(item).includes(privateText), false)
  assert.ok(JSON.stringify(item).includes(comparison.digest))
})
test('a different comparison in the human approval never reaches the product', async (t) => {
  const { client, host, session, api, log } = await begin(t)
  const request = host.request('operate')
  const proposal = await client.tool(
    { ...request, action: 'request', session, reason: 'Check before release.' },
    newKey(),
  )
  request.arguments.expect.category = 'open'
  const allowed = await api.send(
    'tool.decide',
    {
      action: 'approve',
      id: proposal.id,
      expected: proposal.version,
      arguments: request.arguments,
      reason: 'Need a different check.',
    },
    'demo.verifier',
  )
  await assert.rejects(
    host.dispatch(
      client,
      'operate',
      { id: proposal.id, expected: allowed.version, digest: allowed.digest },
      newKey(),
    ),
    { code: 'arguments_changed' },
  )
  assert.equal((await client.read('tool', { id: proposal.id })).state, 'approved')
  assert.equal(log.length, 0)
})

test('conditions on one response stay independent and consume one record read', async () => {
  const { params, log } = gateway()
  const h = new AdmetosSources({
    ...params,
    budget: 1,
    checks: [
      checks[0],
      { ...checks[0], key: 'missing', expect: { priority: 'normal' } },
      { ...checks[0], key: 'negative', expect: { requiresApproval: true } },
    ],
  })
  const rows = await h.check(['missing', 'negative', 'operate'])
  assert.deepEqual(
    rows.map((r) => r.status),
    ['unknown', 'different', 'match'],
  )
  assert.equal(rows[0].reason, 'read_missing')
  assert.equal(rows[1].at, rows[2].at)
  assert.equal(h.remaining, 0)
  assert.equal(log.filter((r) => r.name === 'admetos_call').length, 1)
})
test('rate limits cancel unsent comparisons and return only the wait time', async () => {
  const { params } = gateway()
  let n = 0
  const fetch = async (url, init) => {
    const call = JSON.parse(init.body)
    if (call.params.name === 'admetos_object') {
      n++
      return new Response(privateText, { status: 429, headers: { 'retry-after': '15' } })
    }
    return params.fetch(url, init)
  }
  const batch = Array.from({ length: 64 }, (_, i) => ({ ...last, key: 'state' + i, urn: target + i }))
  const h = new AdmetosSources({ ...params, fetch, checks: batch, budget: 128, parallel: 2 })
  const results = await h.check(batch.map((c) => c.key))
  assert.ok(
    results.every((r) => r.status === 'unknown' && r.reason === 'rate_limited' && r.afterSeconds === 15),
  )
  assert.ok(n <= 2)
  await assert.rejects(h.check(['state2']), { code: 'rate_limited', afterSeconds: 15 })
  assert.equal(h.remaining, 64)
})
test('a reviewed plan cannot override the connection or cross into a different team or project', async () => {
  const { sourceOptions, compareSources } = await import('../sdk/poggle.mjs')
  const { runCommand } = await import('../sdk/poggle.mjs')
  const { params } = gateway()
  const { org, team, project, fetch, gatewayToken } = params
  const profile = { type: 'poggle.sources.v1', org, team, project, checks: [checks[0], last] }
  const client = { org, team, project, transport: 'admetos', doctor: async () => ({ active: true }) }
  const r = await runCommand(client, ['compare-sources'], [JSON.stringify(profile)], {
    gatewayToken,
    fetch,
  })
  assert.ok(r.matched)
  const summary = await runCommand(client, ['compare-sources', '--summary'], [JSON.stringify(profile)], {
    gatewayToken,
    fetch,
  })
  assert.deepEqual(summary, { matched: true, checks: 2, match: 2, different: 0, unknown: 0, reasons: {} })
  for (const override of [
    { team: 'demo' },
    { project: 'prj_else' },
    { org: 'org_else' },
    { transport: 'api' },
  ]) {
    assert.throws(() => sourceOptions({ ...client, ...override }, profile), { code: 'scope_changed' })
  }
  assert.throws(() => sourceOptions(client, { ...profile, fetch: 'local' }), { code: 'invalid_profile' })
  await assert.rejects(
    compareSources({ ...client, doctor: async () => ({ active: false }) }, profile, {
      fetch,
      gatewayToken,
    }),
    { code: 'inactive_project' },
  )
})

test('summary drops all unreviewed text and treats expired graph matches as unknown', async () => {
  const { sourceSummary } = await import('../sdk/poggle.mjs')
  const rows = [
    { key: privateText, status: 'match', expires: Date.now() - 5 },
    { status: 'unknown', reason: privateText },
    { status: 'different' },
    { status: 'match' },
    { status: 'unknown', reason: 'rate_limited', afterSeconds: 27 },
    { status: 'unknown', reason: 'rate_limited', afterSeconds: 12 },
  ]
  assert.deepEqual(sourceSummary(rows), {
    checks: 6,
    match: 1,
    different: 1,
    unknown: 4,
    afterSeconds: 27,
    reasons: { read_stale: 1, read_unavailable: 1, rate_limited: 2 },
    matched: false,
  })
  assert.throws(() => sourceSummary([]), { code: 'comparison_required' })
})

test('Operate uses the exact current list status for a person and task.status for an agent', async () => {
  const complete = { id: 's1', category: 'complete' },
    active = { id: 's2', category: 'in_progress' }
  const person = { id: 'closing', statusId: 's1', statuses: [active, complete], title: privateText }
  const query = { ...checks[0], expect: { category: 'complete' } }
  const rows = [
    [person, 'match'],
    [{ ...person, statusId: 's2', selected: complete }, 'different'],
    [{ ...person, statusId: 's3', category: 'complete' }, 'unknown'],
    [{ ...person, statuses: [complete, complete] }, 'unknown'],
    [{ ...person, statuses: [{ id: 's1', category: 'done' }] }, 'unknown'],
    [{ ...person, result: { taskId: 'closing', status: complete } }, 'unknown'],
    [{ result: { taskId: 'closing', status: complete } }, 'match'],
    [{ result: { taskId: 'closing', status: { category: 'done' } } }, 'unknown'],
  ]
  for (const [data, expected] of rows) {
    const { params } = gateway({ data, text: !!data.id })
    const host = new AdmetosSources({ ...params, checks: [query] })
    const [out] = await host.check(['operate'])
    assert.equal(out.status, expected)
    assert.ok(!JSON.stringify(out).includes(privateText))
  }
  const { params } = gateway({ data: person })
  assert.throws(
    () => new AdmetosSources({ ...params, checks: [{ ...query, expect: { category: 'done' } }] }),
    { code: 'invalid_comparison' },
  )
  assert.equal((await new AdmetosSources(params).check(['operate']))[0].reason, 'read_missing')
})

test('a finished Fabric1 search must match the actual final flags and exact sweep ID', async () => {
  const query = checks.find((r) => r.key === 'sweep')
  const id = query.urn.split(':').at(-1)
  const match = { id, state: 'finished', rev: 24, final: { confirmed: true, safe: true } }
  for (const [data, want, reason] of [
    [match, 'match'],
    [{ ...match, final: { confirmed: true, safe: false } }, 'different'],
    [{ ...match, final: { confirmed: true } }, 'unknown', 'read_missing'],
    [{ ...match, id: 'sw_' + 'b'.repeat(40) }, 'unknown', 'read_identity'],
  ]) {
    const { params } = gateway({ data })
    const [r] = await new AdmetosSources(params).check(['sweep'])
    assert.equal(r.status, want)
    assert.equal(r.reason, reason)
  }
  const { params, log } = gateway()
  for (const bad of ['sweep', 'sw_' + 'a'.repeat(41), 'sw_' + 'A'.repeat(40)])
    assert.throws(
      () =>
        new AdmetosSources({ ...params, checks: [{ ...query, urn: 'urn:admetos:pipes:sweep:' + bad }] }),
    )
  assert.equal(log.length, 0)
})
