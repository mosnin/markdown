import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { composeSources } from '../shared/source-plan.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  quoteSources,
  AdmetosSources,
  inspectSources,
  checkedSources,
  sourcePlanDigest,
  runCommand,
  inspectionSummary,
} from '../sdk/poggle.mjs'
import { checks, gateway, last, related, target, privateText } from './product-fixtures.mjs'
import { supportsRequest } from '../sdk/read-contract.mjs'

function exercise(config = {}, items) {
  const { params, log } = gateway(config)
  const { org, team, project, gatewayToken, fetch } = params
  const selected = items || params.checks
  const profile = { type: 'poggle.sources.v1', org, team, project, checks: selected }
  let visits = 0
  const client = {
    org,
    team,
    project,
    transport: 'admetos',
    doctor: async () => {
      visits++
      return { active: true, pinned: true }
    },
  }
  const options = { gatewayToken, fetch }
  return { client, profile, options, params: { ...params, checks: selected }, log, visits: () => visits }
}
const payloads = (log) =>
  log.filter((r) => ['admetos_call', 'admetos_object', 'admetos_related'].includes(r.name))

test('a profile of 256 decisions checks definitions once per adapter without including one business input or loading focus', async () => {
  const cases = [...checks, last, related]
  const items = Array.from({ length: 256 }, (_, i) => ({ ...cases[i % cases.length], key: 'private_' + i }))
  const { profile, client, options, visits, log } = exercise({}, items)
  const copy = structuredClone(profile)
  const r = await inspectSources(client, profile, options)
  assert.deepEqual(profile, copy)
  assert.equal(r.schema, 'poggle.sources.inspect/1')
  assert.equal(r.digest, await sourcePlanDigest(profile))
  assert.deepEqual(inspectionSummary(r), { checks: 256, supported: true, maxReads: 12, blocked: 0 })
  assert.equal(r.tools.length, 11)
  assert.equal(log.filter((x) => x.name === 'admetos_search').length, 9)
  assert.equal(log.filter((x) => x.name === 'admetos_describe').length, 9)
  assert.equal(log.filter((x) => x.method === 'initialize').length, 1)
  assert.equal(log.length, 21)
  assert.equal(visits(), 0)
  assert.deepEqual(payloads(log), [])
  assert.doesNotMatch(JSON.stringify([log, r]), /urn:admetos|private_|read:|closing|completed|succeeded/)
  for (const term of [profile.org, profile.project, target, privateText])
    assert.ok(!JSON.stringify([log, r]).includes(term))
  assert.deepEqual(
    await runCommand(client, ['inspect-sources', '--summary'], [JSON.stringify(profile)], options),
    inspectionSummary(r),
  )
})

test('checked comparisons require independently approved inputs, project key and credentials and keep the plan immutable during metadata reads', async () => {
  const { profile, client, options, visits, log } = exercise()
  const pin = await sourcePlanDigest(profile)
  const args = ['compare-sources', '--checked']
  const check = (p, extra) => runCommand(client, args, [JSON.stringify(p)], { ...options, ...extra })
  await assert.rejects(check(profile, {}), { code: 'source_pin_required' })
  const authorized = { ...options, sourcePin: pin }
  await assert.rejects(check(profile, { sourcePin: 'a'.repeat(64) }), { code: 'source_plan_changed' })
  for (const changed of [
    { ...profile, checks: profile.checks.slice(1) },
    { ...profile, checks: profile.checks.slice().reverse() },
    { ...profile, checks: [{ ...last, maxAgeSeconds: 1460 }] },
  ])
    await assert.rejects(check(changed, authorized), { code: 'source_plan_changed' })
  await assert.rejects(check({ ...profile, team: 'different' }, authorized), { code: 'scope_changed' })
  assert.equal(log.length, 0)
  const ready = checkedSources(client, profile, authorized)
  profile.checks.splice(0)
  const result = await ready
  assert.equal(result.matched, true)
  assert.equal(result.checks, 11)
  assert.equal(result.digest, pin)
  assert.equal(visits(), 1)
  assert.equal(payloads(log).length, 12)
  assert.equal(log.filter((x) => x.name === 'admetos_describe').length, 9)
  const scalar = payloads(log).filter((x) => x.args.name?.endsWith(':scalar_get_entity'))
  assert.deepEqual(
    scalar.map((x) => x.args.arguments),
    [{ id: 'e1', summary: true }],
  )
  assert.doesNotMatch(JSON.stringify(result), /private|urn:|read:|contact|name|token|http:/)
})

test('one incompatible product keeps every graph and product read on hold', async () => {
  const scalar = checks.find((c) => c.key === 'scalar')
  for (const properties of [
    { id: { type: 'string' } },
    { id: { type: 'string' }, summary: { type: 'boolean', const: false } },
    { id: { type: 'string', pattern: '^[A-Z]{7}$' }, summary: { type: 'boolean' } },
  ]) {
    const { profile, client, options, log, visits } = exercise(
      { schema: { type: 'object', properties, required: ['id'] } },
      [last, related, scalar],
    )
    const result = await checkedSources(client, profile, {
      ...options,
      sourcePin: await sourcePlanDigest(profile),
    })
    assert.equal(result.matched, false)
    assert.equal(result.checked, false)
    assert.equal(result.review.blocked, 1)
    assert.equal(result.review.tools.find((t) => t.tool === 'scalar.get_entity').status, 'read_contract')
    assert.deepEqual(payloads(log), [])
    assert.equal(visits(), 0)
  }
  const { profile, client, options, log } = exercise()
  client.doctor = async () => ({ active: true, pinned: false })
  await assert.rejects(
    checkedSources(client, profile, { ...options, sourcePin: await sourcePlanDigest(profile) }),
    { code: 'proof_key_unconfirmed' },
  )
  assert.deepEqual(payloads(log), [])
})

test('metadata checks preserve work credits, expire cached credentials, honor rate limits and stop on cancellation', async () => {
  const config = {}
  const { params, profile, log } = exercise(config)
  const names = profile.checks.map((c) => c.key)
  const h = new AdmetosSources(params)
  const before = h.remaining
  const r = await h.inspect(names)
  assert.equal(r.supported, true)
  assert.equal(h.remaining, before)
  config.token = 'v'.repeat(28)
  config.workspace = { id: 'other', slug: 'other' }
  assert.equal((await h.inspect(names)).supported, false)
  assert.deepEqual(payloads(log), [])
  const deadline = new AbortController()
  deadline.abort()
  const count = log.length
  const aborted = await h.inspect(names, { signal: deadline.signal })
  assert.equal(aborted.blocked, 11)
  assert.equal(log.length, count)
  let calls = 0
  const limited = new AdmetosSources({
    ...params,
    fetch: async () => {
      calls++
      return new Response(null, { status: 429, headers: { 'Retry-After': '12' } })
    },
  })
  const blocked = await limited.inspect(names)
  assert.equal(blocked.blocked, 11)
  assert.equal(blocked.afterSeconds, 12)
  await limited.inspect(names)
  assert.equal(calls, 1)
  assert.equal(limited.remaining, before)
  const stuck = new AdmetosSources({ ...params, timeoutMs: 500, fetch: () => new Promise(() => {}) })
  const abort = new AbortController()
  const pending = stuck.inspect(names, { signal: abort.signal })
  await assert.rejects(stuck.check(names), { code: 'reader_busy' })
  abort.abort()
  assert.equal((await pending).supported, false)
})

test('fixed argument contracts accept known ranges but require review after a new restriction', () => {
  const shape = (rule) => ({ type: 'object', properties: { id: rule }, required: ['id'] })
  const id = { id: 'ok' }
  assert.ok(supportsRequest(shape({ type: 'string', minLength: 2, maxLength: 2 }), id))
  assert.ok(!supportsRequest(shape({ type: 'string', maxLength: 1 }), id))
  assert.ok(!supportsRequest(shape({ type: 'string', oneOf: [] }), id))
  assert.ok(!supportsRequest(shape({ type: 'number', exclusiveMinimum: 4 }), { id: 4 }))
  assert.ok(!supportsRequest({ ...shape({ type: 'string' }), anyOf: [] }, id))
  assert.ok(!supportsRequest(shape({ type: 'string', format: 'unknown' }), id))
})

test('same-direction graph pages share cost but each comparison stops at its own limit', async () => {
  const items = [
    { ...related, key: 'short', pages: 1 },
    { ...related, key: 'other', relation: 'from', pages: 3 },
    related,
    { ...related, key: 'alias' },
  ]
  const { params, log } = exercise({}, items)
  const h = new AdmetosSources({ ...params, budget: 3 })
  const names = items.map((x) => x.key)
  assert.deepEqual(h.quote(names), { groups: 1, checks: 4, maxReads: 3, definitionCalls: 0 })
  assert.equal(log.length, 0)
  assert.equal((await h.inspect(names)).maxReads, 3)
  const results = await h.check(names)
  assert.deepEqual(
    results.map((x) => x.reason || x.status),
    ['read_incomplete', 'read_missing', 'match', 'match'],
  )
  assert.equal(results[2].at, results[3].at)
  assert.notEqual(results[2].digest, results[3].digest)
  assert.equal(h.remaining, 0)
  assert.equal(payloads(log).length, 2)
  await assert.rejects(h.check(names), { code: 'read_budget' })
  assert.equal(payloads(log).length, 2)
})
test('an interrupted later graph page preserves earlier decisions and never passes a continuation to another credential', async () => {
  for (const mode of ['limited', 'rotation', 'wrong', 'loop', 'different', 'aborted']) {
    const { params } = exercise()
    const items = [
      { ...related, key: 'first' },
      { ...related, key: 'second', relation: 'from', pages: 3 },
    ]
    let requests = 0,
      rotated = false
    const stop = new AbortController()
    const host = new AdmetosSources({
      ...params,
      checks: items,
      gatewayToken: () => (rotated ? 'synthetic.other.test.credential' : params.gatewayToken()),
      fetch: async (url, init) => {
        const { id, params: query } = JSON.parse(init.body)
        if (query?.name !== 'admetos_related') return params.fetch(url, init)
        const next = requests++ > 0
        const data = {
          urn: target,
          outgoing: [{ urn: related.other, rel: 'about' }],
          next: { outgoing: 'o.test' },
        }
        if (!next) rotated = mode === 'rotation'
        else {
          assert.equal(query.arguments.cursor, 'o.test')
          if (mode === 'limited')
            return new Response(null, { status: 429, headers: { 'retry-after': '7' } })
          if (mode === 'aborted') stop.abort()
          if (mode === 'wrong') data.urn = 'urn:admetos:operate:task:other'
          if (mode === 'different') delete data.next
        }
        return Response.json({ jsonrpc: '2.0', id, result: { structuredContent: data } })
      },
    })
    const [first, second] = await host.check(['first', 'second'], { signal: stop.signal })
    assert.equal(requests, mode === 'rotation' ? 1 : 2)
    assert.equal(first.status, 'match', mode)
    assert.ok(first.digest)
    assert.equal(second.status, 'unknown')
    assert.equal(
      second.reason,
      {
        limited: 'rate_limited',
        rotation: 'reauthorize',
        wrong: 'read_identity',
        loop: 'read_response',
        different: 'read_missing',
        aborted: 'canceled',
      }[mode],
    )
    if (mode === 'limited') assert.equal(second.afterSeconds, 7)
  }
})

test('reviewed selections round-trip, pin the exact read arguments and bound the exported plan', async () => {
  const { profile, client } = exercise()
  const record = (i) => ({
    urn: 'urn:admetos:operate:task:row' + i,
    graph: { exists: true },
    product: { category: 'complete' },
    maxAgeSeconds: 300,
  })
  const rows = Array.from({ length: 128 }, (_, i) => record(i))
  const p = composeSources(profile, rows)
  const a = await quoteSources(client, p, { maxReads: 256 })
  assert.equal(a.checks, 256)
  assert.equal(a.maxReads, 256)
  assert.equal(a.definitionCalls, 2)
  assert.equal(a.withinBudget, true)
  assert.equal(a.digest, await sourcePlanDigest(p))
  const changed = structuredClone(p)
  changed.checks[0].maxAgeSeconds++
  await assert.rejects(quoteSources(client, changed, { sourcePin: a.digest }), {
    code: 'source_plan_changed',
  })
  assert.throws(() => composeSources(profile, [rows[0], rows[0]]))
  assert.throws(() => composeSources(profile, [...rows, record(128)]))
  assert.throws(() => composeSources(profile, []))
  await assert.rejects(quoteSources({ ...client, team: 'apps' }, { ...p, team: 'apps' }), {
    code: 'invalid_profile',
  })
  const edges = {
    ...profile,
    checks: Array.from({ length: 256 }, (_, i) => ({
      ...related,
      key: 'x' + i,
      urn: record(i).urn,
      pages: 4,
    })),
  }
  const q = await quoteSources(client, edges, { maxReads: 1023 })
  assert.equal(q.withinBudget, false)
  assert.equal(q.groups, 256)
  assert.equal(q.maxReads, 1024)
  assert.equal(q.definitionCalls, 0)
  const shared = await quoteSources(
    client,
    { ...edges, checks: edges.checks.map((x) => ({ ...x, urn: target })) },
    { maxReads: 4 },
  )
  assert.equal(shared.groups, 1)
  assert.equal(shared.withinBudget, true)
  assert.equal(shared.maxReads, 4)
})

test('local price and cap exclude discovery, reject drift before any network access and never claim support', async () => {
  const { profile, client, options, visits, log } = exercise()
  const lines = [JSON.stringify(profile)]
  const limits = { ...options, sourcePin: await sourcePlanDigest(profile), maxReads: '11' }
  const cost = await runCommand(client, ['inspect-sources', '--local'], lines, limits)
  assert.deepEqual(cost, {
    schema: 'poggle.sources.quote/1',
    digest: limits.sourcePin,
    scope: 'local',
    checks: 11,
    groups: 11,
    maxReads: 12,
    definitionCalls: 18,
    budget: 11,
    withinBudget: false,
  })
  assert.doesNotMatch(JSON.stringify(cost), /urn:admetos|http:|private|scalar|token/)
  const dispatch = (flags, override) =>
    runCommand(client, ['compare-sources', ...flags], lines, { ...limits, ...override })
  for (const maxReads of ['-1', '001', '1.0', 0.5, '1e2', '', NaN, 1025, {}, null, false])
    await assert.rejects(dispatch(['--checked'], { maxReads }), { code: 'invalid_budget' })
  for (const args of [[], ['--summary']]) await assert.rejects(dispatch(args, {}), { code: 'read_budget' })
  assert.deepEqual(await dispatch(['--checked'], {}), {
    matched: false,
    checked: false,
    reason: 'read_budget',
    maxReads: 12,
    budget: 11,
  })
  assert.equal(visits(), 0)
  assert.deepEqual(log, [])
  assert.equal((await dispatch(['--checked'], { maxReads: 12 })).matched, true)
  assert.equal(payloads(log).length, 12)
})

test('offline CLI needs only the three trusted workspace values and validates an optional pin', async () => {
  const { profile } = exercise()
  const run = (overrides) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        fileURLToPath(new URL('../sdk/poggle.mjs', import.meta.url)),
        'inspect-sources',
        '--local',
      ],
      {
        env: {
          POGGLE_TEAM: profile.team,
          POGGLE_ORG: profile.org,
          POGGLE_PROJECT: profile.project,
          ...overrides,
        },
        input: JSON.stringify(profile),
        encoding: 'utf8',
      },
    )
  const res = run({})
  assert.equal(res.status, 0, res.stderr)
  const cost = JSON.parse(res.stdout)
  assert.equal(cost.scope, 'local')
  assert.equal(cost.digest, await sourcePlanDigest(profile))
  assert.equal(run({ POGGLE_SOURCE_MAX_READS: '0' }).status, 2)
  assert.equal(run({ POGGLE_SOURCE_PIN: cost.digest, POGGLE_SOURCE_MAX_READS: '12' }).status, 0)
  for (const [overrides, code] of [
    [{ POGGLE_TEAM: 'elsewhere' }, 'scope_changed'],
    [{ POGGLE_SOURCE_PIN: 'x' }, 'source_pin_required'],
    [{ POGGLE_SOURCE_MAX_READS: '-34' }, 'invalid_budget'],
  ]) {
    const fail = run(overrides)
    assert.equal(fail.status, 1)
    assert.equal(fail.stdout, '')
    assert.equal(JSON.parse(fail.stderr).error, code)
  }
})

test('a different gateway token after the metadata pass cannot start checked reads', async () => {
  const { profile, client, options, log } = exercise()
  let rotated = false
  client.doctor = async () => {
    rotated = true
    return { pinned: true, active: true }
  }
  const result = await checkedSources(client, profile, {
    ...options,
    sourcePin: await sourcePlanDigest(profile),
    gatewayToken: () => (rotated ? 'replacement.test.credential' : options.gatewayToken()),
  })
  assert.equal(result.matched, false)
  assert.equal(result.reasons.reauthorize, profile.checks.length)
  assert.deepEqual(payloads(log), [])
  assert.equal(log.filter((x) => x.method === 'initialize').length, 1)
})
