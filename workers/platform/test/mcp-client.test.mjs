import { setTimeout as pause } from 'node:timers/promises'
import { model as readerModel, question as readerQuestion, body as readerBody } from './reading-fixture.mjs'
import { strict as assert } from 'node:assert'
import { test, before, after } from 'node:test'
import { runtime, http, org } from './runtime.mjs'
import {
  Poggle,
  PoggleError,
  digestJson,
  fromEnvironment,
  runReproduction,
  verifyResultFile,
  runWave,
  runWorkflow,
} from '../sdk/client.mjs'
import { runCommand, runFleet, reconcileFleet, retireFleet, inspectFleet } from '../sdk/poggle.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const direct = 'https://admetos.si/mcp/apps/poggle',
  team = 'study-group',
  address = 'https://admetos.si/mcp/' + team
const gatewayToken = 'gateway.temporary.for-local-testing'
const key = () => crypto.randomUUID()
let m, api, project, one, other
const usage = { tokens: 0, cents: 0 }
const task = { title: 'Report count', acceptance: 'Check the count', suite: 'total' }
const answer = { action: 'submit', artifact: { output: 42 }, progress: 'Checked rows', usage }
before(async () => {
  m = await runtime({ artifact: process.env.EDGE_BUNDLE, model: readerModel })
  api = http(m)
  ;({ id: project } = await api.send('project.create', {
    name: 'MCP teams',
    goal: 'Verify the scoped work.',
  }))
  await api.send('policy.save', {
    expected: 0,
    values: { allowPlanning: true, humanReview: false, maxPerActor: 16, readersPerDay: 4 },
  })
  await api.send('suite.publish', {
    project,
    slug: 'total',
    name: 'Exact total',
    expected: 0,
    cases: [{ key: 'sum', expected: 42 }],
  })
  one = await api.grant(project, 'Reader and writer', ['read', 'work', 'plan', 'verify'])
  other = await api.grant(project, 'Peer', ['read', 'work', 'plan', 'verify'])
})
after(async () => m?.dispose())
const send = (url, opts) => m.dispatchFetch(url, { ...opts, redirect: 'manual' })
const client = (opts) =>
  new Poggle({ token: one.secret, org, project, transport: 'mcp', fetch: send, ...opts })
const planned = async () => (await api.send('work.plan', { project, tasks: [task] })).tasks[0].id
test('direct MCP shares one handshake, independent reports and a single batched signature read', async () => {
  const calls = [],
    journal = []
  const c = client({
    onWrite: (w) => journal.push(w),
    fetch: (u, o) => {
      assert.equal(u, direct)
      assert.equal(o.redirect, 'error')
      const r = JSON.parse(o.body)
      calls.push(r)
      return send(u, o)
    },
  })
  const n = 8
  const plan = await c.plan(
    Array.from({ length: n }, () => task),
    { key: key() },
  )
  const done = await runWave(c, {
    slots: Array.from({ length: n }, () => ({})),
    perform: async () => answer,
    confirm: true,
  })
  assert.equal(done.jobs.length, n)
  assert.ok(
    done.jobs.every((r) => r.state === 'review' && r.checked && r.run),
    JSON.stringify(done.jobs[0]),
  )
  assert.deepEqual(done.jobs.map((j) => j.task).sort(), plan.tasks.map((t) => t.id).sort())
  assert.equal(journal.length, n + 2)
  assert.equal(new Set(journal.map((e) => e.key)).size, n + 2)
  assert.equal(calls.filter((c) => c.method === 'initialize').length, 1)
  assert.equal(calls.filter((c) => c.method === 'tools/list').length, 1)
  const batch = calls.filter((r) => r.params?.arguments?.view === 'batch')
  assert.equal(batch.length, 1)
  assert.equal(batch[0].params.arguments.input.queries.length, n + 1)
  for (const r of calls.filter((r) => r.method === 'tools/call')) {
    const p = r.params.arguments.scope
    assert.equal(p.org, org)
    assert.equal(p.project, project)
    if (r.params.name !== 'view') assert.equal(p.actor, one.grant.actor)
  }
  const row = done.jobs[0]
  const [check, missing] = await c.settleReads([
    { op: 'receipt', input: { key: row.key } },
    { op: 'task', input: { id: 'absent_task' } },
  ])
  assert.equal(check.value.result.run, row.run)
  assert.equal(missing.status, 'rejected')
  assert.equal((await c.evidence(row.run)).claims.grade, 'pass')
})
test('the Worker checks each pin before mutation and rejects a nested batch or a write in a read', async () => {
  let current = one.secret
  const c = client({ token: () => current })
  await c.focus()
  const id = await planned()
  current = other.secret
  await assert.rejects(c.claim({ task: id }, { key: key() }), { code: 'scope_changed' })
  for (const bad of [{ org: 'org_somewhere' }, { project: 'prj_nope' }, { actor: other.grant.actor }]) {
    const pin = client(bad)
    await assert.rejects(pin.read('task', { id }), { code: 'scope_changed' })
  }
  const rpc = async (input) => {
    const r = await send(direct, {
      method: 'POST',
      headers: api.headers(one.secret),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'case',
        method: 'tools/call',
        params: { name: 'view', arguments: { view: 'batch', input } },
      }),
    })
    assert.equal((await r.json()).result.isError, true)
  }
  for (const q of [
    { view: 'batch' },
    { view: 'work.claim', input: { project, task: id } },
    { view: 'focus', key: key() },
    { view: 'witness.read' },
    null,
  ])
    await rpc({ queries: [q] })
  await rpc({ queries: Array.from({ length: 17 }, () => ({ view: 'focus' })) })
  assert.equal((await api.send('task', { id })).state, 'queued')
  const recovery = await runWave(client(), { task: id, perform: async () => answer })
  assert.equal(recovery.jobs[0].state, 'review')
})
test('a dropped MCP reply leaves one write and a recoverable key, with no REST fallback', async () => {
  const id = await planned(),
    k = key()
  let attempts = 0
  const c = client({
    fetch: async (url, opts) => {
      assert.equal(url, direct)
      const r = await send(url, opts)
      if (JSON.parse(opts.body).params?.name === 'claim') {
        attempts++
        await r.arrayBuffer()
        throw Error('Lost reply with private data')
      }
      return r
    },
  })
  await assert.rejects(
    c.claim({ task: id }, { key: k }),
    (e) => e.code === 'transport_uncertain' && e.key === k && !e.message.includes('private'),
  )
  assert.equal(attempts, 1)
  const { result } = await c.receipt(k)
  assert.equal(result.leases[0].task, id)
})
test('route and credential selection must be explicit', async () => {
  for (const transport of ['bad', 'http', 'ADMETOS'])
    assert.throws(() => client({ transport }), PoggleError)
  assert.throws(
    () =>
      fromEnvironment({
        POGGLE_ORG: org,
        POGGLE_PROJECT: project,
        POGGLE_TRANSPORT: 'admetos',
        POGGLE_TEAM: team,
        POGGLE_TOKEN: one.secret,
      }),
    { code: 'gateway_token_required' },
  )
  const make = (team) => new Poggle({ transport: 'admetos', org, project, team, gatewayToken })
  for (const slug of ['apps', 'https://example.invalid', '/other', 'a', 'a/b', '..', 'ORG'])
    assert.throws(() => make(slug))
  await assert.rejects(client().approvalStatus('handle'), { code: 'invalid_transport' })
  assert.equal(
    fromEnvironment({
      POGGLE_TOKEN: one.secret,
      POGGLE_TRANSPORT: 'mcp',
      POGGLE_ORG: org,
      POGGLE_PROJECT: project,
    }).transport,
    'mcp',
  )
})

test('the witness transport cannot be promoted through batching or receipt recovery', async () => {
  const { secret } = (
    await api.post(
      '/api/v1/grants',
      { action: 'create', project, name: 'Blind check', permissions: ['witness'], hours: 2, key: key() },
      'demo.verifier',
    )
  ).body.data
  const w = client({ token: secret })
  const status = await runCommand(w, ['doctor', 'witness'])
  assert.equal(status.actor, w.actor)
  assert.equal(status.fingerprint, undefined)
  assert.deepEqual((await w.focus({}, { witness: true })).permissions, ['witness'])
  const note = await api.send('note.save', { project, title: 'Rows', body: '[12,30]', expected: 0 })
  const id = (
    await api.send('work.plan', { project, tasks: [{ ...task, notes: [note.id], reproduce: true }] })
  ).tasks[0].id
  const producer = client()
  const {
    leases: [{ session }],
  } = await producer.claim({ task: id }, { key: key() })
  const submitted = await producer.report({ ...answer, task: id, session }, { key: key() })
  const job = await runReproduction(w, {
    task: id,
    method: 'independent sum',
    perform: async (job, ctx) => {
      const { body } = await ctx.note(job.notes[0][0])
      return { artifact: { output: JSON.parse(body).reduce((a, b) => a + b, 0) }, usage }
    },
  })
  assert.equal(job.outcome, 'matched')
  assert.equal((await w.receipt(job.key)).result.outcome, 'matched')
  const read = await w.settleReads([
    { op: 'task', input: { id } },
    { op: 'receipt', input: { key: job.key } },
    { op: 'note', input: { id: note.id } },
  ])
  assert.deepEqual(
    read.map((r) => r.status),
    ['rejected', 'fulfilled', 'rejected'],
  )
  assert.equal(read[1].value.result.state, 'review')
  await producer.evidence(submitted.run, { expect: { reproduced: true, accepted: false } })
})

const held = 'apr_' + crypto.randomUUID().replaceAll('-', '')
const argsHash = 'sha256:' + '1'.repeat(64)
const trace = 'b'.repeat(32)
const expiresAt = new Date(Date.now() + 60000).toISOString()
// Fixture controls only the gateway decision. The downstream project,
// grants, stamps and every accepted write use the actual Worker.
function teamClient({ pin, decide, change, token = gatewayToken, handle = held, reply } = {}) {
  const events = []
  const fetch = async (url, opts) => {
    assert.equal(opts.headers.authorization, 'Bearer ' + token)
    if (opts.method === 'GET') {
      assert.equal(url, address + '/approvals/' + handle)
      events.push('GET')
      return Response.json({
        id: handle,
        status: 'approved',
        tool: 'poggle_report',
        argumentsHash: argsHash,
        expiresAt,
        traceId: trace,
        opaque: 'private',
        ...reply,
      })
    }
    assert.equal(url, address)
    const { method, id, params: p } = JSON.parse(opts.body)
    const wrap = (result) => Response.json({ jsonrpc: '2.0', id, result })
    const forward = async (method, params = {}) => {
      const r = await send(direct, {
        method: 'POST',
        headers: api.headers(one.secret),
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      })
      return (await r.json()).result
    }
    if (method === 'initialize')
      return wrap({ protocolVersion: '2025-11-25', serverInfo: { name: 'admetos' } })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list')
      return wrap({
        tools: ['admetos_search', 'admetos_describe', 'admetos_call', 'admetos_approval'].map((name) => ({
          name,
        })),
      })
    assert.equal(method, 'tools/call')
    const args = p.arguments
    events.push(p.name + ':' + (args.name ?? args.app))
    if (p.name === 'admetos_search' || p.name === 'admetos_describe') {
      const tools = (await forward('tools/list')).tools.map((t) => ({
        ...t,
        app: 'poggle',
        name: 'poggle_' + t.name,
      }))
      const tool = tools.find((t) => t.name === args.name)
      const content = p.name === 'admetos_search' ? { tools } : change ? change(tool) : tool
      return wrap({ structuredContent: content, content: [] })
    }
    assert.equal(p.name, 'admetos_call')
    assert.ok(args.name.startsWith('poggle_'))
    assert.equal(args.arguments.scope.project, project)
    const r = decide?.(args)
    if (r) return wrap(r)
    return wrap(await forward('tools/call', { name: args.name.slice(7), arguments: args.arguments }))
  }
  return {
    c: new Poggle({ team, org, project, pin, transport: 'admetos', gatewayToken: token, fetch }),
    events,
  }
}
test('team reports preserve separate held, uncertain and confirmed results and never execute an approval', async () => {
  let n = 0
  const { c, events } = teamClient({
    decide: ({ name: tool }) => {
      if (tool !== 'poggle_report') return
      n++
      if (n === 3) return
      const pending = n === 1
      return {
        isError: true,
        _meta: { [pending ? 'com.admetos/pending' : 'com.admetos/indeterminate']: true },
        content: [{ type: 'text', text: 'private details' }],
        structuredContent: {
          status: pending ? 'pending_approval' : 'indeterminate',
          traceId: trace,
          tool,
          argumentsHash: argsHash,
          ...(pending ? { approval: { id: held, expiresAt, url: 'https://invalid.example/private' } } : {}),
        },
      }
    },
  })
  const ids = await Promise.all(Array.from({ length: 3 }, () => planned()))
  const wave = await runWave(c, { slots: [{}, {}, {}], perform: async () => answer, confirm: true })
  assert.equal(n, 3)
  const job = wave.jobs.find((j) => j.error === 'pending_approval')
  const unknown = wave.jobs.find((j) => j.error === 'gateway_indeterminate')
  assert.equal(job?.approval, held, JSON.stringify(wave.jobs))
  assert.equal(job.trace, trace)
  assert.equal(job.expiresAt, expiresAt)
  assert.equal(unknown?.trace, trace)
  assert.ok(job.key && unknown.key && job.key !== unknown.key)
  assert.equal(wave.jobs.filter((j) => j.checked).length, 1)
  assert.equal(JSON.stringify(wave.jobs).includes('private'), false)
  assert.equal(events.filter((e) => e.startsWith('admetos_search')).length, 1)
  assert.equal(events.filter((e) => e === 'admetos_describe:poggle_report').length, 1)
  const status = await runCommand(c, ['approval', held])
  assert.deepEqual(status, {
    approval: held,
    status: 'approved',
    argumentsHash: argsHash,
    tool: 'poggle_report',
    expiresAt,
  })
  assert.equal(events.at(-1), 'GET')
  assert.ok(!events.some((e) => e.startsWith('admetos_approval')))
  for (const j of [job, unknown]) assert.equal((await api.send('task', { id: j.task })).state, 'active')
  assert.ok(wave.jobs.every((j) => ids.includes(j.task)))
})
test('the runner refuses an incompatible contract, malformed approval or project token at a team endpoint', async () => {
  const { c, events } = teamClient({ change: (t) => ({ ...t, annotations: { readOnlyHint: false } }) })
  await assert.rejects(c.focus(), { code: 'mcp_contract' })
  assert.ok(!events.some((e) => e.startsWith('admetos_call')))
  const revoke = teamClient({ token: 'pga_' + 'x'.repeat(43) })
  await assert.rejects(revoke.c.focus(), { code: 'wrong_credential' })
  assert.equal(revoke.events.length, 0)
  for (const reply of [
    { id: 'bad' },
    { argumentsHash: '1'.repeat(64) },
    { tool: 'foreign_call' },
    { expiresAt: null },
  ]) {
    const { c } = teamClient({ reply })
    await assert.rejects(c.approvalStatus(held), { code: 'approval_unconfirmed' })
    await assert.rejects(c.approvalStatus('../bad'), { code: 'invalid_approval' })
  }
})

test('doctor reports the grant and validates a separately pinned public key without any work content', async () => {
  for (const c of [client({ transport: 'api' }), client(), teamClient().c]) {
    const before = await c.focus()
    const status = await runCommand(c, ['doctor'])
    assert.deepEqual(
      Object.keys(status).sort(),
      [
        'transport',
        'org',
        'project',
        'actor',
        'active',
        'permissions',
        'expiresAt',
        'fingerprint',
        'pinned',
      ].sort(),
    )
    assert.equal(status.transport, c.transport)
    assert.equal(status.actor, one.grant.actor)
    assert.equal(status.pinned, false)
    assert.match(status.fingerprint, /^[\w-]{43}$/)
    assert.ok((await client({ pin: status.fingerprint }).doctor()).pinned)
    assert.equal((await c.focus()).cursor, before.cursor)
    await assert.rejects(c.doctor({ witness: true }), { code: 'scope_required' })
  }
  await assert.rejects(runCommand(client(), ['doctor', 'bad']), { code: 'usage' })
  await assert.rejects(client({ pin: 'x'.repeat(43) }).doctor(), { code: 'proof_key_unconfirmed' })
})

test('a governed fleet retains the original held report, drains siblings and never acts on an approval', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'governed-host-'))
  try {
    const { fingerprint: pin } = await client().doctor()
    let calls = 0,
      claims = 0
    const { c, events } = teamClient({
      pin,
      decide: ({ name: tool }) => {
        if (tool === 'poggle_claim') claims++
        if (tool !== 'poggle_report' || ++calls !== 1) return
        return {
          isError: true,
          _meta: { 'com.admetos/pending': true },
          content: [{ type: 'text', text: 'private hold' }],
          structuredContent: {
            status: 'pending_approval',
            traceId: trace,
            tool,
            argumentsHash: argsHash,
            approval: { id: held, expiresAt },
          },
        }
      },
    })
    const skill = 'frontier'
    await api.send('work.plan', { project, tasks: Array.from({ length: 4 }, () => ({ ...task, skill })) })
    const path = join(dir, 'held.sqlite')
    const cfg = {
      path,
      slots: [{ skills: [skill] }, { skills: [skill] }],
      profile: 'verify-counts',
      perform: () => answer,
    }
    const result = await runFleet(c, cfg)
    assert.equal(result.reason, 'attention', JSON.stringify(result))
    assert.equal(result.unconfirmed, 1)
    assert.equal(result.checked, 1)
    assert.equal(result.approval, held)
    assert.equal(result.trace, trace)
    assert.equal(calls, 2)
    assert.equal(claims, 1)
    await reconcileFleet(c, cfg)
    const info = await inspectFleet(path)
    assert.equal(info.pending, 1)
    const [job] = info.jobs
    assert.equal(job.approval, held)
    assert.equal(job.trace, trace)
    assert.ok(job.report)
    assert.equal(JSON.stringify(info).includes('private hold'), false)
    await assert.rejects(retireFleet(c, cfg, { session: job.session, review: 'a'.repeat(64) }), {
      code: 'pending_reconciliation',
    })
    assert.equal(events.filter((x) => x === 'GET').length, 1)
    assert.equal(calls, 2)
    assert.equal(claims, 1)
    assert.ok(!events.some((e) => e.startsWith('admetos_approval')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a checked upstream closure agrees across REST, MCP and team gateway, keeping evidence on the host', async () => {
  const source = await api.send('note.save', {
    project,
    expected: 0,
    title: 'Private measurement',
    body: 'Keep this out of the report',
  })
  const spec = { ...task, review: false }
  const tasks = [
    { ...spec, ref: 'source', notes: [source.id] },
    { ...spec, ref: 'one', requires: ['source'] },
    { ...spec, ref: 'two', requires: ['source'] },
    { ...spec, ref: 'merge', requires: ['one', 'two'] },
  ]
  const ids = (await api.send('work.plan', { project, tasks })).tasks.map((t) => t.id)
  const direct = client(),
    pin = (await direct.doctor()).fingerprint
  const mcp = client({ pin }),
    rest = client({ pin, transport: 'api' }),
    { c: team } = teamClient({ pin })
  let run
  for (const id of ids) {
    const {
      leases: [l],
    } = await mcp.claim({ task: id }, { key: key() })
    if (id === ids[3]) {
      const { inputs } = await mcp.read('brief', { id })
      const inputDigest = await digestJson(inputs)
      const checked = await mcp.checkChain(id, { inputDigest })
      assert.deepEqual([checked.edges, checked.checked, checked.passed], [4, 3, 3])
      await assert.rejects(mcp.checkChain(id, { inputDigest: '8'.repeat(64) }), { code: 'input_mismatch' })
    }
    const r = await mcp.report({ task: id, session: l.session, ...answer }, { key: key() })
    assert.equal(r.state, 'accepted')
    run = r.run
  }
  const id = ids.at(-1)
  const out = await runCommand(mcp, ['check-chain', id], [JSON.stringify({ run })])
  assert.deepEqual([out.edges, out.checked, out.passed, out.manual], [4, 4, 4, 0])
  assert.ok(
    out.expires > Date.now() &&
      !/Private measurement|Keep this|Report count|output_digest|receipt/.test(JSON.stringify(out)),
  )
  const fromCli = await runCommand(team, ['trace', id], ['{"depth":1}'])
  assert.equal(fromCli.stop, 'depth')
  assert.equal(fromCli.items.length, 3)
  assert.equal(out.digest, (await rest.checkChain(id, { run })).digest)
  assert.equal(out.digest, (await team.checkChain(id, { run, at: out.cursor })).digest)
  const options = { org, project, pin, task: id, run }
  const { file, report } = await mcp.exportResults(id, { run })
  assert.equal(report.digest, out.digest)
  assert.equal(report.checked, 4)
  assert.equal(report.pages, 3)
  assert.equal(report.included, false)
  assert.equal(report.status, 'historical')
  assert.ok(!Object.hasOwn(file, 'artifact'))
  assert.deepEqual(await verifyResultFile(file, options), report)
  assert.equal((await rest.recheckResults(file, id, { run })).status, 'confirmed')
  await assert.rejects(team.exportResults(id, { run, parallel: 2 }), { code: 'invalid_input' })
  const shared = await team.exportResults(id, { run, includeOutput: true })
  assert.equal(shared.report.digest, out.digest)
  assert.deepEqual(shared.file.artifact, answer.artifact)
  assert.equal(
    (await mcp.recheckResults(shared.file, id, { run, requireOutput: true })).digest,
    report.digest,
  )
  await assert.rejects(direct.exportResults(id, { run }), { code: 'proof_key_unconfirmed' })
  await assert.rejects(direct.checkChain(id, { run }), { code: 'proof_key_unconfirmed' })
  await assert.rejects(mcp.checkChain(id, { run, maxTasks: 3 }), { code: 'graph_incomplete' })
  await assert.rejects(mcp.checkChain(id, { run, outputDigest: '9'.repeat(64) }), {
    code: 'evidence_mismatch',
  })
  await assert.rejects(runCommand(mcp, ['check-chain', id], [JSON.stringify({ run, pin })]), {
    code: 'invalid_input',
  })
  const omitted = client({ pin }),
    walk = omitted.walk.bind(omitted)
  omitted.walk = async (...args) => {
    const data = await walk(...args)
    data.items.pop()
    return data
  }
  await assert.rejects(omitted.checkChain(id, { run }), { code: 'dependency_mismatch' })
  const read = rest.evidenceMany.bind(rest)
  rest.evidenceMany = async (...args) => {
    const saved = await read(...args)
    await api.send('note.save', {
      project,
      id: source.id,
      expected: 1,
      title: 'New measurement',
      body: 'Recalculate',
    })
    return saved
  }
  await assert.rejects(rest.checkChain(id, { run }), { code: 'snapshot_changed' })
  const changed = await team.walk({ kind: 'run', id: run }, { direction: 'downstream' })
  assert.equal(changed.root.binding, 'historical')
  assert.equal(changed.items.length, 1)
  assert.equal((await rest.walk({ kind: 'note', id: source.id })).items.length, 4)
  await assert.rejects(mcp.checkChain(id, { run }), { code: 'graph_mismatch' })
  assert.deepEqual(await verifyResultFile(file, options), report)
  await assert.rejects(mcp.recheckResults(file, id, { run }), { code: 'graph_mismatch' })
  await assert.rejects(mcp.exportResults(id, { run }), { code: 'work_unconfirmed' })
})

test('one MCP trace can resume into wide adjacent frontiers without dropping shortest paths', async () => {
  const shared = await api.send('note.save', { project, expected: 0, title: 'Wide', body: 'same revision' })
  const root = await planned(),
    ids = []
  for (let i = 0; i < 4; i++) {
    const rows = await api.send('work.plan', {
      project,
      tasks: Array(100).fill({ ...task, requires: [root], notes: [shared.id] }),
    })
    ids.push(...rows.tasks.map((t) => t.id))
  }
  const next = await api.send('work.plan', {
    project,
    tasks: Array.from({ length: 40 }, (_, i) => ({ ...task, requires: ids.slice(i * 10, i * 10 + 10) })),
  })
  const all = [...ids, ...next.tasks.map((t) => t.id)].sort()
  const direct = client(),
    { c: team } = teamClient({})
  const r = { kind: 'task', id: root },
    direction = 'downstream'
  await assert.rejects(direct.walk(r, { direction, maxPages: 1, expectedRun: 'run_' + 'c'.repeat(32) }), {
    code: 'graph_mismatch',
  })
  const small = await direct.walk(r, { direction, maxTasks: 155 })
  assert.equal(small.stop, 'limit')
  assert.equal(small.items.length, 155)
  assert.deepEqual(
    small.items.slice(1).map((t) => t.id),
    [...ids].sort().slice(0, 154),
  )
  assert.equal((await direct.walk(r, { direction, maxPages: 1 })).stop, 'pages')
  assert.equal((await direct.walk(r, { direction, maxDepth: 1 })).stop, 'depth')
  const page = await team.walk(r, { direction, maxTasks: 441, maxDepth: 2 })
  assert.equal(page.stop, 'complete')
  assert.deepEqual(
    page.items
      .slice(1)
      .map((t) => t.id)
      .sort(),
    all,
  )
  const full = await direct.walk({ kind: 'note', id: shared.id })
  assert.equal(full.stop, 'complete')
  assert.deepEqual(full.items.map((t) => t.id).sort(), all)
  for (const g of [page, full])
    for (const item of g.items.filter((r) => r.hop === 2)) {
      const i = next.tasks.findIndex((r) => r.id === item.id)
      assert.equal(item.hop, 2)
      assert.ok(i >= 0 && ids.slice(i * 10, i * 10 + 10).includes(g.items[item.via].id))
    }
  await assert.rejects(direct.walk(r, { direction, maxDepth: 0 }), { code: 'invalid_graph_limits' })
})

test('the same compact path query and revision pins work across all project transports', async () => {
  const callers = [client({ transport: 'api' }), client(), teamClient().c]
  const listings = await Promise.all(callers.map((c) => c.read('paths', { q: 'result archive', limit: 2 })))
  const [first] = listings
  assert.deepEqual(listings, [first, first, first])
  assert.equal(first.items[0].id, 'capture')
  const rows = await Promise.all(
    callers.map((c) => c.read('paths', { id: 'capture', revision: first.revision })),
  )
  assert.deepEqual(rows, [rows[0], rows[0], rows[0]])
  const path = rows[0].items[0]
  assert.equal(path.skills[0], 'poggle-results')
  assert.equal(path.capabilities[0].id, '68')
  for (const c of callers)
    await assert.rejects(c.read('paths', { id: 'capture', revision: first.revision - 1 }))
})

test('a read-only project client sees missing work scopes on both transports, without any side effects', async () => {
  const { secret: token } = await api.grant(project, 'Directory reader', ['read'])
  for (const transport of ['api', 'mcp']) {
    const c = client({ token, transport })
    const selected = await c.read('paths', { q: 'project.create', limit: 1 })
    const opts = { revision: selected.revision, bindings: true }
    const management = await c.read('catalog', { ...opts, id: '70' })
    assert.deepEqual(
      management.bindings.map((b) => b.tool),
      ['view', null, null],
    )
    const work = await c.read('catalog', { ...opts, id: '33' })
    assert.deepEqual(
      work.bindings.map((b) => [b.tool, b.missing]),
      [
        ['plan', ['plan']],
        ['claim', ['work']],
      ],
    )
    const { revision } = selected
    const [decision, claim, unknown, disabled] = await c.readMany([
      { op: 'paths', input: { id: 'trace', part: 'decision', revision } },
      { op: 'catalog', input: { operation: 'work.claim', revision } },
      { op: 'catalog', input: { operation: 'other', revision } },
      { op: 'catalog', input: { operation: 'project.create', revision } },
    ])
    assert.deepEqual(Object.keys(decision.items[0]).sort(), ['id', 'proof', 'role', 'stop'])
    assert.deepEqual(claim.binding, work.bindings[1])
    assert.deepEqual(unknown, { revision, binding: null, capabilities: [] })
    assert.deepEqual(disabled.binding, { op: 'project.create', tool: null })
    assert.ok(!JSON.stringify([work, decision, claim, unknown, disabled]).includes(token))
  }
})

test('an independent rubric check binds notes, prior receipts, live review and suite on every connection', async (t) => {
  const { readFile, stat } = await import('node:fs/promises')
  const { coreEncode } = await import('../shared/rubric.ts')
  const { createHash } = await import('node:crypto')
  const folder = await mkdtemp(join(tmpdir(), 'rubric-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const body = '{"internal":"Keep this only in the approved packet","data":{"number":42}}'
  const n = await api.send('note.save', { project, title: 'Approved count', expected: 0, body })
  const base = { weight: 10, description: 'Return the expected total', gate: true }
  const match = { type: 'matches_input', source: 'output', pointer: '/total' }
  const rubric = {
    id: 'weekly',
    name: 'Count',
    version: 1,
    threshold: 90,
    criteria: [
      { ...base, name: 'Source', id: 'source', check: { ...match, from: 'note', at: '/data/number' } },
      { ...base, name: 'Prior', id: 'prior', check: { ...match, from: 'result', at: '' } },
      {
        ...base,
        name: 'Report',
        id: 'heading',
        weight: 1,
        gate: false,
        check: { type: 'contains', source: 'output', value: 'Heading' },
      },
    ],
  }
  const edition = await api.send('suite.publish', {
    project,
    name: 'Agreement',
    slug: 'input-check',
    expected: 0,
    cases: [{ key: 'agreement', grader: { kind: 'agent_core', rubric } }],
  })
  const suiteDigest = edition.digest
  const child = { ...task, suite: 'input-check', requires: ['source'], notes: [n.id], review: false }
  const nodes = (
    await api.send('work.plan', {
      project,
      tasks: [{ ...task, ref: 'source', review: false }, child, child, { ...child, review: true }],
    })
  ).tasks
  const pin = (await client().doctor()).fingerprint
  const mcp = client({ pin }),
    rest = client({ pin, transport: 'api' }),
    { c: team } = teamClient({ pin })
  const runs = []
  for (const [i, { id }] of nodes.entries()) {
    const {
      leases: [l],
    } = await mcp.claim({ task: id }, { key: key() })
    const output = i === 0 ? 42 : { total: i === 2 ? 41 : 42, note: 'Private histogram' }
    const r = await mcp.report(
      { task: id, session: l.session, ...answer, artifact: { output } },
      { key: key() },
    )
    runs.push(r)
  }
  assert.deepEqual(
    runs.map((r) => r.state),
    ['accepted', 'accepted', 'blocked', 'review'],
  )
  const { run, task: job } = runs[1],
    opts = { task: job, suiteDigest }
  const outputDigest = (await mcp.evidence(run)).claims.output_digest
  const original = await mcp.checkRubric(run, opts)
  assert.deepEqual(Object.keys(original), ['report'])
  for (const c of [rest, mcp, team]) {
    const { report } = await c.checkRubric(run, { ...opts, outputDigest })
    assert.equal(report.inputs, 2)
    assert.equal(report.score, 95.2)
    assert.equal(report.packetDigest, original.report.packetDigest)
    assert.equal(report.accepted, true)
    assert.ok(report.expires > Date.now())
    assert.ok(!/histogram|approved packet|internal/.test(JSON.stringify(report)))
  }
  const input = [JSON.stringify(opts)]
  const expected = await runCommand(mcp, ['check-rubric', run], input)
  assert.equal(expected.packetDigest, original.report.packetDigest)
  const path = join(folder, 'case.json')
  const exported = await runCommand(rest, ['export-rubric', run, path], input)
  assert.equal(exported.packetDigest, expected.packetDigest)
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  const packet = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(await readFile(path, 'utf8'), coreEncode(packet))
  assert.equal(packet.evidence[0].text, body)
  assert.equal(packet.evidence[1].text, '42')
  assert.equal(packet.rubric.criteria[0].check.type, 'json_equals')
  assert.equal(packet.rubric.criteria[0].check.value, 42)
  assert.equal(createHash('sha256').update(coreEncode(packet)).digest('hex'), expected.packetDigest)
  await assert.rejects(runCommand(rest, ['export-rubric', run, path], input), { code: 'archive_exists' })
  await assert.rejects(
    runCommand(rest, ['check-rubric', run], [JSON.stringify({ ...opts, includePacket: true })]),
    { code: 'invalid_input' },
  )
  await assert.rejects(client().checkRubric(run, opts), { code: 'proof_key_unconfirmed' })
  for (const o of [
    { task: nodes[0].id },
    { outputDigest: 'a'.repeat(64) },
    { suiteDigest: 'a'.repeat(64) },
  ])
    await assert.rejects(mcp.checkRubric(run, { ...opts, ...o }), { code: 'evidence_mismatch' })
  for (const i of [2, 3]) {
    const item = runs[i]
    const options = { task: item.task, suiteDigest }
    await assert.rejects(mcp.checkRubric(item.run, options), { code: 'evidence_mismatch' })
    const { report } = await mcp.checkRubric(item.run, { ...options, requireAccepted: false })
    assert.equal(report.accepted, false)
    assert.equal(report.assessment, i === 2 ? 'fail' : 'pass')
    assert.equal(report.grade, i === 2 ? 'fail' : 'pass')
  }
  const checks = runs.slice(1).map(({ task, run }) => ({ task, run, suiteDigest, requireAccepted: false }))
  checks.push({ task: job, run: runs[0].run, suiteDigest })
  const args = [JSON.stringify({ checks })]
  for (const c of [rest, mcp, team]) {
    const inspected = await c.checkRubrics(checks)
    assert.deepEqual(
      inspected.map((r) =>
        r.status === 'fulfilled' ? [r.value.assessment, r.value.accepted] : r.reason.code,
      ),
      [['pass', true], ['fail', false], ['pass', false], 'evidence_mismatch'],
    )
    const { expires, ...summary } = await runCommand(c, ['check-rubrics'], args)
    assert.ok(expires > Date.now())
    assert.deepEqual(summary, {
      total: 4,
      passed: 1,
      failed: 1,
      held: 0,
      pending: 1,
      unavailable: 1,
      exceptions: [
        [1, 'failed'],
        [2, 'pending'],
        [3, 'unavailable'],
      ],
    })
  }
  const grouped = client({ pin })
  const collect = grouped.settleReads.bind(grouped)
  const fetches = []
  grouped.settleReads = async (page, options) => {
    fetches.push(...page.map((q) => q.op))
    return collect(page, options)
  }
  const actual = await grouped.checkRubrics(checks.slice(0, 3))
  assert.deepEqual(fetches, ['suite', 'note'])
  assert.deepEqual(
    actual.map((r) => r.value.run),
    checks.slice(0, 3).map((c) => c.run),
  )
  await assert.rejects(rest.checkRubrics([...checks, checks[0]]), { code: 'duplicate_run' })
  await assert.rejects(rest.checkRubrics([{ ...checks[0], includePacket: true }]), {
    code: 'invalid_input',
  })
  await assert.rejects(rest.checkRubrics(checks, { signal: AbortSignal.abort() }), {
    code: 'check_cancelled',
  })
  await assert.rejects(rest.checkRubrics(Array(65).fill(checks[0])), { code: 'invalid_batch' })
  await assert.rejects(client().checkRubrics(checks), { code: 'proof_key_unconfirmed' })
  const malformed = await rest.checkRubrics([
    { ...checks[0], task: '' },
    checks[1],
    { ...checks[2], suiteDigest: 'short' },
  ])
  assert.deepEqual(
    malformed.map((r) => r.status),
    ['rejected', 'fulfilled', 'rejected'],
  )
  const change = (f) => {
    const v = client({ pin })
    const batch = v.readMany.bind(v)
    v.readMany = async (rows, options) => {
      const items = await batch(rows, options)
      await f(rows, items)
      return items
    }
    return v
  }
  const replaced = change(([first], [item]) => {
    if (first.op === 'note') item.body = '{"data":{"number":42}}'
  })
  await assert.rejects(replaced.checkRubric(run, opts), { code: 'inputs_changed' })
  const replacedSuite = change(([first], [item]) => {
    if (first.op === 'suite') item.definition.cases[0].grader.rubric.threshold = 22
  })
  await assert.rejects(replacedSuite.checkRubric(run, opts), { code: 'standard_changed' })
  const updated = change(async ([first]) => {
    if (first.op === 'note')
      await api.send('note.save', {
        project,
        id: n.id,
        expected: 1,
        title: 'Approved count',
        body: '{"data":{"number":52}}',
      })
  })
  await assert.rejects(updated.checkRubric(run, opts), { code: 'evidence_mismatch' })
  await assert.rejects(rest.checkRubric(run, opts), { code: 'evidence_mismatch' })
})

test('approved hosted selection stays on the host across project, team and API transports and CLI', async () => {
  const note = await api.send('note.save', {
    project,
    title: 'Decision in context',
    expected: 0,
    body: readerBody,
  })
  const d = await api.send('workflow.save', {
    project,
    expected: 0,
    definition: {
      trigger: { kind: 'manual' },
      limit: 1,
      name: 'Confirm release',
      steps: [
        {
          ref: 'evidence',
          title: 'Release status',
          acceptance: 'Confirm with direct evidence.',
          reader: { v: 1, question: readerQuestion, limit: 1 },
          notes: [note.id],
          review: true,
          attempts: 1,
          tokens: 8192,
          cents: 1,
        },
      ],
    },
  })
  const digest = d.digest
  await api.send('workflow.state', {
    action: 'activate',
    id: d.id,
    expected: d.version,
    confirm: digest,
    approveReading: true,
  })
  const { id } = await api.send('workflow.start', {
    id: d.id,
    revision: d.revision,
    occurrence: 'release.01',
  })
  const pin = (await client().doctor()).fingerprint
  const users = [client({ pin }), client({ pin, transport: 'api' }), teamClient({ pin }).c]
  let item
  for (let i = 0; i < 80; i++) {
    const { items } = await api.send('workflow.run', { id })
    item = items[0]
    if (item.state === 'review') break
    await pause(100)
  }
  assert.equal(item.state, 'review')
  const task = item.id,
    run = item.result
  const held = await runWorkflow(users[0], { id, digest, steps: {}, pin })
  assert.equal(held.reason, 'review')
  assert.deepEqual(held.waves, [])
  const { outputDigest } = await users[0].checkReading(run, { digest, task, requireAccepted: false })
  const record = await api.send('task', { id: task })
  await api.send(
    'work.review',
    {
      task,
      run,
      expected: record.version,
      confirmedSelection: outputDigest,
      decision: 'accept',
      reason: 'Matched the Friday release.',
    },
    'demo.reviewer',
  )
  for (const c of users) {
    const result = await c.checkReading(run, { task, digest, pin })
    assert.deepEqual(
      [result.independent, result.accepted, result.current, result.sourceChecked, result.citations],
      [true, true, true, true, 1],
    )
    assert.ok(!JSON.stringify(result).includes('Friday'))
    const cli = await runCommand(c, ['check-reading', run], [JSON.stringify({ task, digest })], { pin })
    assert.deepEqual(result, cli)
    const proof = await runWorkflow(c, { id, digest, steps: {}, pin })
    assert.equal(proof.proof.citations, 1)
    assert.equal(proof.proof.replayed, 0)
    await assert.rejects(c.checkReading(run, { task, digest, pin: 'f'.repeat(64) }))
  }
})

test('one checked occurrence across API, direct MCP and the team gateway has one signed timetable', async () => {
  const { id, revision, digest, version } = await api.send('workflow.save', {
    project,
    expected: 0,
    definition: {
      name: 'Approval calendar',
      trigger: { kind: 'manual', agents: true },
      limit: 4,
      parallel: 4,
      steps: ['first', 'second'].map((ref) => ({ ...task, review: true, reproduce: true, ref })),
    },
  })
  await api.send('workflow.state', { action: 'activate', id, expected: version, confirm: digest })
  const users = [client({ transport: 'api' }), client(), teamClient().c]
  const scenario = { withinMinutes: 15, workers: 2, witnesses: 2, reviewers: 2 }
  const reports = await Promise.all(users.map((c) => c.capacity(id, revision, scenario)))
  for (const report of reports) {
    assert.equal(report.status, 'fits')
    assert.equal(report.finish, 15)
    assert.ok(report.stamp)
    assert.deepEqual(report.holds, [])
    assert.equal(report.detail, undefined)
  }
  const { stamp, at } = reports[2]
  const launch = { id, revision, occurrence: 'study.shared.check', capacity: { stamp, at, scenario } }
  const results = await Promise.all(users.map((c) => c.startWorkflow(launch, { key: key() })))
  assert.equal(new Set(results.map((r) => r.id)).size, 1)
  const pin = (await users[0].read('proof.key')).keys[0].kid
  for (const c of users) {
    const evidence = await c.checkCapacity(results[0].id, { digest, stamp, pin })
    assert.equal(evidence.phases, 6)
    await assert.rejects(c.startWorkflow({ ...launch, occurrence: 'study.next.check' }, { key: key() }), {
      code: 'capacity_changed',
    })
  }
})
