import { after, before, test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtemp, rm, stat, readFile, readdir, chmod, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { runtime, http, org } from './runtime.mjs'
import {
  Poggle,
  PoggleError,
  runFleet,
  reconcileFleet,
  retireFleet,
  inspectFleet,
  fleetOptions,
  approvedFleetOptions,
  checkFleet,
  fleetProfileDigest,
  runCommand,
} from '../sdk/poggle.mjs'

let m, api, dir
const dispatch = (u, o) => m.dispatchFetch(u, { ...o, redirect: 'manual' })
const answer = {
  action: 'submit',
  artifact: { output: 'derived-value-red' },
  progress: 'finished-private-step',
  usage: { tokens: 6, cents: 1 },
}
const slots = Array.from({ length: 3 }, () => ({ skills: ['count'] }))
const base = {
  title: 'confidential-title',
  acceptance: 'compare expected',
  skill: 'count',
  suite: 'counts',
  review: false,
}
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'poggle-fleet-'))
  m = await runtime({ artifact: process.env.EDGE_BUNDLE })
  api = http(m)
  await api.send('policy.save', { expected: 0, values: { humanReview: false, maxPerActor: 32 } })
})
after(async () => {
  await m?.dispose()
  if (dir) await rm(dir, { recursive: true, force: true })
})
async function setup(n = 1, extra = {}) {
  const { id: project } = await api.send('project.create', {
    name: 'Fleet',
    goal: 'Check independent results',
    maxActive: 32,
  })
  const { digest } = await api.send('suite.publish', {
    project,
    slug: 'counts',
    expected: 0,
    name: 'Counts',
    cases: [{ key: 'result', expected: answer.artifact.output }],
  })
  const { secret: token } = await api.grant(project)
  const cred = { org, project, token, fetch: dispatch, attempts: 1 }
  const { fingerprint: pin } = await new Poggle(cred).doctor()
  const client = (opts = {}) => new Poggle({ ...cred, pin, ...opts })
  const plan = async (tasks) => api.send('work.plan', { project, tasks })
  const { tasks } = await plan(Array.from({ length: n }, () => ({ ...base, ...extra })))
  const path = join(dir, project + '.sqlite')
  const options = {
    path,
    profile: 'count-v1',
    slots,
    match: { suites: [{ slug: 'counts', digest }] },
    perform: async () => answer,
  }
  return { project, client, cred, pin, path, options, plan, tasks }
}
test('free slots refill before a long sibling finishes and every submission is pinned', async () => {
  const { client, path, options, tasks, cred } = await setup(11)
  const started = [],
    done = []
  const gate = Promise.withResolvers()
  const summary = await runFleet(client(), {
    ...options,
    maxJobs: 11,
    onOutcome: (x) => done.push(x),
    perform: async (job) => {
      started.push(job.task)
      if (started.length === 1) await Promise.race([gate.promise, delay(2500, 0, { ref: false })])
      if (started.length === 7) gate.resolve()
      return answer
    },
  })
  assert.equal(summary.accepted, 11, JSON.stringify(summary))
  assert.equal(summary.checked, 11)
  assert.equal(summary.peak, 3)
  assert.equal(summary.pending, 0)
  assert.equal(summary.reason, 'job_limit')
  assert.deepEqual(new Set(started), new Set(tasks.map((t) => t.id)))
  assert.ok(done.findIndex((x) => x.task === started[0]) >= 4)
  assert.equal(new Set(done.map((x) => x.key)).size, 11)
  const log = await runCommand(null, ['fleet-status', path])
  assert.equal(log.recent.length, 11)
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  for (const f of await readdir(dir))
    if (f.startsWith(cred.project)) {
      const data = await readFile(join(dir, f))
      for (const s of [
        answer.progress,
        base.title,
        base.acceptance,
        answer.artifact.output,
        cred.token,
        options.profile,
      ])
        assert.equal(data.includes(Buffer.from(s)), false)
    }
})
test('direct MCP handles held review, failed grades, blocks and deliberate handoffs independently', async () => {
  const { client, options, plan } = await setup(1, { review: true })
  await plan([
    { ...base, title: 'Wrong' },
    { ...base, title: 'Needs input' },
    { ...base, title: 'Transfer' },
  ])
  const summary = await runFleet(client({ transport: 'mcp' }), {
    ...options,
    maxJobs: 4,
    perform: async (j) => {
      if (j.title === 'Wrong') return { ...answer, artifact: { output: 'incorrect' } }
      if (j.title === 'Needs input' || j.title === 'Transfer')
        return {
          action: j.title === 'Transfer' ? 'handoff' : 'block',
          progress: 'Saved',
          next: 'Confirm assumption',
        }
      return answer
    },
  })
  assert.equal(summary.review, 1, JSON.stringify(summary))
  assert.equal(summary.blocked, 2)
  assert.equal(summary.checked, 2)
  assert.equal(summary.queued, 1)
  assert.equal(summary.accepted, 0)
})
for (const op of ['work.claim', 'work.step']) {
  test('a missing ' + op + ' reply is resolved from its original receipt once', async () => {
    const { client, options, path } = await setup()
    let invoked = 0,
      lost = false
    const writes = []
    const c = client({
      fetch: async (u, o) => {
        const reply = await dispatch(u, o)
        const body = JSON.parse(o.body)
        if (body.key) writes.push(body.op)
        if (!lost && body.op === op) {
          lost = true
          await reply.arrayBuffer()
          throw new TypeError('closed after commit')
        }
        return reply
      },
    })
    const cfg = {
      ...options,
      maxJobs: 1,
      perform: () => {
        invoked++
        return answer
      },
    }
    const first = await runFleet(c, cfg)
    assert.equal(first.reason, 'attention', JSON.stringify(first))
    assert.equal(first.pending, 1)
    const pending = await inspectFleet(path)
    assert.equal(pending.claims.length, op === 'work.claim' ? 1 : 0)
    const before = writes.length
    const decision =
      op === 'work.claim' ? { claim: pending.claims[0].id } : { session: pending.jobs[0].session }
    await assert.rejects(retireFleet(client(), cfg, { ...decision, review: '1'.repeat(64) }), {
      code: 'key_reused',
    })
    const status = await reconcileFleet(c, cfg)
    assert.equal(writes.length, before)
    assert.equal(status.reconciled, 1, JSON.stringify(status))
    if (op === 'work.claim') {
      assert.equal(invoked, 0)
      assert.equal(status.recoverable, 1)
      assert.equal((await runFleet(c, cfg)).accepted, 1)
    } else {
      assert.equal(status.accepted, 1)
      assert.equal((await reconcileFleet(c, cfg)).accepted, 0)
    }
    assert.equal(invoked, 1)
    assert.equal((await inspectFleet(path)).pending, 0)
    assert.deepEqual(writes, ['work.claim', 'work.step'])
  })
}
test('an unknown claim without a receipt parks the host without a new write', async () => {
  const { client, options } = await setup()
  let writes = 0
  const c = client({
    fetch: (u, o) => {
      if (JSON.parse(o.body).key) {
        writes++
        throw new Error('transport offline')
      }
      return dispatch(u, o)
    },
  })
  assert.equal((await runFleet(c, options)).reason, 'attention')
  assert.equal((await runFleet(c, options)).reason, 'attention')
  assert.equal(writes, 1)
  const [{ id: claim }] = (await inspectFleet(options.path)).claims
  const review = '1'.repeat(64)
  const result = await retireFleet(client(), options, { claim, review })
  assert.equal(result.pending, 0)
  assert.equal(result.retired, true)
  await assert.rejects(client().claim({ slots: options.slots, match: options.match }, { key: claim }), {
    code: 'key_reused',
  })
  assert.equal((await runFleet(client(), { ...options, maxJobs: 1 })).accepted, 1)
})
test('workspace key, operator profile, route, filesystem and exclusive host lock are enforced', async () => {
  const { client, cred, path, options, project } = await setup()
  await assert.rejects(runFleet(new Poggle(cred), options), { code: 'key_pin_required' })
  const active = Promise.withResolvers(),
    gate = Promise.withResolvers()
  const first = runFleet(client(), {
    ...options,
    maxJobs: 1,
    perform: async () => {
      active.resolve()
      await gate.promise
      return answer
    },
  })
  const winner = await Promise.race([active.promise.then(() => true), first.then(() => false)])
  try {
    assert.equal(winner, true)
    assert.equal((await inspectFleet(path)).jobs[0].phase, 'running')
    await assert.rejects(runFleet(client(), options), { code: 'runner_busy' })
  } finally {
    gate.resolve()
    await first
  }
  await assert.rejects(runFleet(client(), { ...options, profile: 'other' }), { code: 'journal_scope' })
  await assert.rejects(runFleet(client({ transport: 'mcp' }), options), { code: 'journal_scope' })
  const other = await api.grant(project)
  await assert.rejects(runFleet(client({ token: other.secret }), options), { code: 'journal_scope' })
  await symlink(path, path + '.alias')
  await assert.rejects(inspectFleet(path + '.alias'), { code: 'journal_permissions' })
  await chmod(path, 0o644)
  await assert.rejects(inspectFleet(path), { code: 'journal_permissions' })
})

async function interrupt(fixture, stage) {
  const { options, cred, pin } = fixture
  const child = fork(new URL('./fleet-host.mjs', import.meta.url), [], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const ended = once(child, 'exit')
  const shutdown = setTimeout(() => child.kill('SIGTERM'), 12000)
  const writes = []
  child.on('message', async ({ id, url, body, headers }) => {
    assert.ok(url.startsWith('https://poggle.admetos.si/api/v1/'))
    const { op, key } = JSON.parse(body)
    if (key) writes.push(op)
    const reply = await dispatch(url, { method: 'POST', headers, body })
    const text = await reply.text()
    if (stage === op) {
      assert.equal(reply.status, 200)
      child.kill('SIGKILL')
    } else if (child.connected) child.send({ id, status: reply.status, body: text })
  })
  child.send({ options: { ...options, maxJobs: 1 }, cred: { ...cred, pin }, stage, answer })
  const result = await ended
  clearTimeout(shutdown)
  assert.deepEqual(result, [null, 'SIGKILL'])
  return writes
}
for (const stage of ['work.claim', 'started', 'checkpoint', 'work.step'])
  test('abrupt process death at ' + stage + ' preserves the durable decision', async () => {
    const fixture = await setup()
    const { client, options, path } = fixture
    const writes = await interrupt(fixture, stage)
    assert.equal(writes.filter((x) => x === 'work.claim').length, 1)
    const local = await inspectFleet(path)
    assert.equal(local.pending, 1)
    let starts = 0,
      resumes = 0
    const config = {
      ...options,
      maxJobs: 1,
      perform: () => {
        starts++
        return answer
      },
    }
    const status = await runFleet(client(), config)
    if (stage === 'started' || stage === 'checkpoint') {
      assert.equal(local.jobs[0].phase, 'running')
      assert.equal(status.reason, 'attention')
      assert.equal(status.error, 'executor_interrupted')
      await assert.rejects(
        retireFleet(client(), options, { session: local.jobs[0].session, review: '2'.repeat(64) }),
        { code: 'lease_active' },
      )
      assert.equal(starts, 0)
      const next = await runFleet(client(), {
        ...config,
        resume: async (job, ctx) => {
          resumes++
          assert.equal(job.handoff.progress, 'private-intermediate')
          assert.equal(job.handoff.next_step, 'complete-check')
          assert.deepEqual(job.usage, { tokens: 4, cents: 1 })
          assert.equal(ctx.remaining().tokens, job.limits.tokens - 4)
          return answer
        },
      })
      assert.equal(resumes, stage === 'checkpoint' ? 1 : 0)
      assert.equal(next.accepted, resumes, JSON.stringify(next))
      assert.equal(next.pending, 1 - resumes)
    } else {
      assert.equal(status.accepted, 1, JSON.stringify(status))
      assert.equal(status.pending, 0)
      assert.equal(starts, stage === 'work.claim' ? 1 : 0)
      assert.equal(writes.filter((x) => x === 'work.step').length, 1 - starts)
    }
  })
test('a pause between a claim and recovery blocks execution until explicit resume', async () => {
  const fixture = await setup()
  const { client, options, path } = fixture
  await interrupt(fixture, 'work.claim')
  const c = client()
  const inspected = await reconcileFleet(c, options)
  assert.equal(inspected.recoverable, 1)
  const [{ session }] = (await inspectFleet(path)).jobs
  const steer = (kind, expected) =>
    api.send('session.steer', { session, kind, expected, message: 'Review project instructions' })
  await steer('pause', 0)
  const first = await runFleet(c, options)
  assert.equal(first.started, 0)
  assert.equal(first.error, 'session_paused')
  await steer('resume', 1)
  assert.equal((await runFleet(c, options)).accepted, 1)
})
test('unverifiable results are held and a later signed receipt closes them without re-execution', async () => {
  const { client, options, path } = await setup()
  let invocations = 0
  const c = client({
    fetch: async (u, o) => {
      const body = JSON.parse(o.body)
      const result = await dispatch(u, o)
      if (!body.commands?.some((x) => x.op === 'attestation')) return result
      const content = await result.json()
      content.data.results[0].data.record.output_digest = '0'.repeat(64)
      return Response.json(content)
    },
  })
  const cfg = {
    ...options,
    maxJobs: 1,
    perform: () => {
      invocations++
      return answer
    },
  }
  const status = await runFleet(c, cfg)
  assert.equal(status.checked, 0)
  assert.equal(status.reason, 'attention')
  assert.equal((await inspectFleet(path)).jobs[0].phase, 'prepared')
  assert.equal((await reconcileFleet(client(), cfg)).accepted, 1)
  assert.equal(invocations, 1)
})
test('a finite deadline cancels the host, closes helpers and never submits a late result', async () => {
  const { client, options } = await setup()
  const gate = Promise.withResolvers()
  let context
  const status = await runFleet(client(), {
    ...options,
    maxWallMs: 1250,
    perform: async (_, ctx) => {
      context = ctx
      await gate.promise
      return answer
    },
  })
  assert.ok(context.signal.aborted)
  assert.throws(() => context.usage({ tokens: 1, cents: 0 }), { code: 'closed' })
  gate.resolve()
  assert.equal(status.reason, 'deadline')
  assert.equal(status.pending, 1)
  assert.equal((await reconcileFleet(client(), options)).accepted, 0)
})

test('superseded evidence is verified and recorded separately from accepted work', async () => {
  const { project, client, options } = await setup()
  const c = client({
    fetch: async (u, o) => {
      const reply = await dispatch(u, o)
      if (JSON.parse(o.body).op === 'work.step') {
        await api.send('suite.publish', {
          project,
          slug: 'counts',
          expected: 1,
          name: 'Counts revised',
          cases: [{ key: 'result', expected: 'revision-two' }],
        })
      }
      return reply
    },
  })
  const r = await runFleet(c, { ...options, maxJobs: 1 })
  assert.equal(r.checked, 1, JSON.stringify(r))
  assert.equal(r.superseded, 1)
  assert.equal(r.accepted, 0)
  assert.equal(r.pending, 0)
})
test('after the project lead stops an interrupted lease the reviewed retirement can close locally', async () => {
  const fixture = await setup()
  const { path, client, options } = fixture
  await interrupt(fixture, 'started')
  const [{ session }] = (await inspectFleet(path)).jobs
  await api.send('session.steer', {
    kind: 'stop',
    expected: 0,
    session,
    message: 'Confirm end of activity',
  })
  const result = await retireFleet(client(), options, { session, review: '3'.repeat(64) })
  assert.equal(result.pending, 0)
  assert.equal((await inspectFleet(path)).recent[0].phase, 'dismissed')
})

test('reviewed group profiles preserve the dispatch order and mixed results through direct MCP and the durable host', async () => {
  const { project, client, options, plan, path } = await setup(3)
  const apiClient = client({ transport: 'mcp' })
  await plan(Array.from({ length: 5 }, (_, i) => ({ ...base, skill: i % 2 ? 'receipt' : 'verify' })))
  const spec = {
    type: 'poggle.fleet.v2',
    org,
    project,
    transport: 'mcp',
    team: null,
    profile: 'review-v2',
    groups: [
      { slots: 2, skills: ['count', 'verify'] },
      { slots: 1, skills: ['verify'] },
      { slots: 1, skills: ['receipt'] },
    ],
    suite: options.match.suites[0],
    maxJobs: 8,
    maxWallMs: 90000,
  }
  const profilePin = await fleetProfileDigest(spec)
  const raw = await runCommand(apiClient, ['check-fleet'], [JSON.stringify(spec)], { profilePin })
  assert.equal(raw.requested, 4)
  assert.equal(raw.matched, 4)
  assert.deepEqual(
    raw.groups.map((g) => g.matched),
    [2, 1, 1],
  )
  assert.equal(raw.digest, profilePin)
  const first = await runCommand(apiClient, ['check-fleet', '--summary'], [JSON.stringify(spec)], {
    profilePin,
  })
  assert.deepEqual(first, { reason: 'ready', requested: 4, matched: 4, tokens: 48000, cents: 400 })
  assert.doesNotMatch(JSON.stringify(raw), /derived-value|confidential-title|counts|receipt|task_|ses_/)
  const reviewed = await approvedFleetOptions(apiClient, spec, { profilePin })
  assert.deepEqual(
    reviewed.slots.map((x) => x.skills),
    [['count', 'verify'], ['verify'], ['receipt'], ['count', 'verify']],
  )
  const actual = []
  const result = await runFleet(apiClient, {
    ...reviewed,
    path,
    perform: async (job) => {
      actual.push(job.skill)
      return answer
    },
  })
  assert.equal(result.checked, 8, JSON.stringify(result))
  assert.equal(result.accepted, 8)
  assert.equal(result.pending, 0)
  assert.deepEqual(actual.sort(), [
    'count',
    'count',
    'count',
    'receipt',
    'receipt',
    'verify',
    'verify',
    'verify',
  ])
  const idle = await checkFleet(apiClient, spec, { profilePin })
  assert.equal(idle.reason, 'no_match')
  assert.equal(idle.matched, 0)
  const changed = structuredClone(spec)
  changed.groups.reverse()
  await assert.rejects(checkFleet(apiClient, changed, { profilePin }), { code: 'fleet_profile_changed' })
  const afterChange = await approvedFleetOptions(apiClient, changed, {
    profilePin: await fleetProfileDigest(changed),
  })
  await assert.rejects(runFleet(apiClient, { ...afterChange, path, perform: async () => answer }), {
    code: 'journal_scope',
  })
})

test('plan checks bind both profile versions, isolate callbacks, reject a drifted pin before network use and reduce output', async () => {
  const { project, client, options } = await setup()
  const v1 = {
    type: 'poggle.fleet.v1',
    org,
    project,
    transport: 'api',
    team: null,
    profile: 'count-v1',
    skill: 'count',
    slots: 1,
    suite: options.match.suites[0],
    maxJobs: 8,
    maxWallMs: 90000,
  }
  const { slots: ignored, skill, ...base } = v1
  const v2 = { ...base, type: 'poggle.fleet.v2', groups: [{ slots: 1, skills: [skill] }] }
  const profilePin = await fleetProfileDigest(v1)
  let calls = 0
  const offline = client({
    fetch: () => {
      calls++
      throw Error('offline')
    },
  })
  await assert.rejects(checkFleet(offline, v1), { code: 'fleet_pin_required' })
  for (const changed of [
    v2,
    { ...v1, maxJobs: 9 },
    { ...v1, maxWallMs: 90001 },
    { ...v1, profile: 'new' },
    { ...v1, slots: 2 },
    { ...v1, suite: { ...v1.suite, digest: '0'.repeat(64) } },
  ])
    await assert.rejects(checkFleet(offline, changed, { profilePin }), { code: 'fleet_profile_changed' })
  assert.equal(calls, 0)
  const config = fleetOptions(offline, v2)
  v2.groups[0].skills[0] = 'modified'
  assert.deepEqual(config.slots, [{ skills: ['count'] }])
  for (const bad of [
    { ...v2, slots: 1 },
    { ...v1, groups: [] },
    { ...v2, path: '/tmp' },
    { ...v2, groups: [{ slots: 1, skills: ['count'], perform: 'no' }] },
  ])
    assert.throws(() => fleetOptions(offline, bad), { code: 'invalid_profile' })
  assert.equal((await checkFleet(client(), v1, { profilePin })).matched, 1)
  const unpinned = client({ pin: undefined })
  await assert.rejects(checkFleet(unpinned, v1, { profilePin }), { code: 'key_pin_required' })
  const modified = client()
  const read = modified.read.bind(modified)
  modified.read = async (op, ...args) =>
    op === 'fleet.preview'
      ? {
          reason: 'ready',
          matched: 1,
          requested: 1,
          tokens: 1,
          cents: 0,
          groups: [{ requested: 1, matched: 0 }],
        }
      : read(op, ...args)
  await assert.rejects(checkFleet(modified, v2, { profilePin: await fleetProfileDigest(v2) }), {
    code: 'invalid_preview',
  })
})

const attached = { observe: 'attached' }
function reportItems(leases) {
  return leases.map(({ task, session }) => ({
    key: crypto.randomUUID(),
    input: { task, session, ...answer },
  }))
}
function reviewedApi(project, options) {
  return {
    type: 'poggle.fleet.v1',
    org,
    project,
    profile: options.profile,
    transport: 'api',
    team: null,
    skill: 'count',
    slots: 3,
    suite: options.match.suites[0],
    maxJobs: 3,
    maxWallMs: 45000,
    ...attached,
  }
}
test('the project API binds attached evidence to the reviewed route and negotiates before any claim', async () => {
  const { client, project, options } = await setup(3)
  const spec = reviewedApi(project, options)
  const c = client()
  const { observe, ...old } = spec
  const approval = { profilePin: await fleetProfileDigest(spec) }
  assert.notEqual(approval.profilePin, await fleetProfileDigest(old))
  await assert.rejects(checkFleet(c, old, approval), { code: 'fleet_profile_changed' })
  assert.equal(fleetOptions(c, old).observe, undefined)
  assert.equal((await approvedFleetOptions(c, spec, approval)).observe, 'attached')
  assert.equal((await checkFleet(c, spec, { ...approval, summary: true })).observe, 'attached')
  const mcp = client({ transport: 'mcp' })
  assert.equal((await c.doctor()).reportEvidence, undefined)
  assert.equal((await c.doctor({ reports: true })).reportEvidence, true)
  assert.equal((await mcp.doctor({ reports: true })).reportEvidence, undefined)
  assert.throws(() => fleetOptions(mcp, { ...spec, transport: 'mcp' }), { code: 'invalid_profile' })
  assert.throws(() => fleetOptions(c, { ...spec, observe: true }), { code: 'invalid_profile' })
  await assert.rejects(runFleet(mcp, { ...options, ...attached }), { code: 'invalid_transport' })
  await assert.rejects(mcp.reportMany([], attached), { code: 'invalid_transport' })
  await assert.rejects(client({ pin: undefined }).reportMany([], attached), { code: 'key_pin_required' })
  await assert.rejects(runFleet(c, { ...options, observe: 'auto' }), { code: 'invalid_observation' })
  const prior = client()
  const doctor = prior.doctor.bind(prior)
  prior.doctor = async (o) => ({ ...(await doctor(o)), reportEvidence: undefined })
  await assert.rejects(checkFleet(prior, spec, approval), { code: 'reports_unavailable' })
  await assert.rejects(runFleet(prior, { ...options, ...attached }), { code: 'reports_unavailable' })
  assert.equal((await checkFleet(c, spec, approval)).matched, 3)
  assert.equal((await runFleet(c, { ...options, ...attached, maxJobs: 3 })).accepted, 3)
  await assert.rejects(runFleet(c, options), { code: 'journal_scope' })
})

test('reports require the exact API grant, workspace, project and actor, with distinct final reports', async () => {
  const { client, project, cred } = await setup()
  const c = client()
  const { leases } = await c.claim({ slots: [slots[0]] }, { key: crypto.randomUUID() })
  const [item] = reportItems(leases)
  const report = { op: 'work.step', ...item }
  const route = '/api/v1/reports'
  const pins = { 'x-poggle-project': project, 'x-poggle-actor': c.actor }
  const request = (commands = [report], headers = pins, token = cred.token, workspace = org) =>
    api.post(route, { commands }, token, workspace, headers)
  const reader = await api.grant(project, 'Monitor', ['read'])
  const checks = [
    [await request([report], {}, 'demo.owner'), 403],
    [await request([report], { ...pins, 'x-poggle-actor': reader.grant.actor }, reader.secret), 403],
    [await request([report], {}), 409],
    [await request([report], pins, cred.token, ''), 409],
    [await request([report], { ...pins, 'x-poggle-project': 'different' }), 409],
    [await request([report], { ...pins, 'x-poggle-actor': 'agent:different' }), 409],
    [await request([], pins), 400],
    [await request(Array(17).fill(report)), 400],
    [await request([report, { ...report, key: 'other-key-1' }]), 400],
    [await request([report, { ...report, input: { ...item.input, session: 'other-session' } }]), 400],
    [await request([report, { op: 'attestation', input: { id: 'other-run' } }]), 400],
    [await request([{ ...report, input: { ...item.input, action: 'checkpoint' } }]), 400],
    [await request([report], { ...pins, 'idempotency-key': 'single-key' }), 400],
  ]
  for (const [r, expected] of checks) assert.equal(r.status, expected, JSON.stringify(r.body.error))
  await assert.rejects(c.receipt(item.key), { code: 'not_found' })
  const ok = await request()
  assert.equal(ok.status, 200)
  assert.equal(ok.body.data.evidence[0].status, 200)
  assert.ok(!Object.hasOwn(ok.body.data.evidence[0].data.record, 'artifact'))
})

test('retries observe a fresh independent decision and never rewrite the original receipt', async () => {
  const { client } = await setup(2, { review: true })
  const c = client()
  const { leases } = await c.claim({ slots: slots.slice(0, 2) }, { key: crypto.randomUUID() })
  const items = reportItems(leases)
  const bad = { ...items[1], input: { ...items[1].input, session: 'unknown-session' } }
  const [first, second] = await c.reportMany([items[0], bad], attached)
  assert.equal(second.status, 'rejected')
  assert.equal(second.reason.key, bad.key)
  assert.equal(first.status, 'fulfilled')
  assert.equal(first.claims.accepted, false)
  assert.equal(first.value.state, 'review')
  const { run, task, version: expected } = first.value
  const decision = await api.send(
    'work.review',
    { run, task, expected, decision: 'accept', reason: 'Compared result and standard.' },
    'demo.reviewer',
  )
  assert.equal(decision.state, 'accepted')
  const [retry, sibling] = await c.reportMany(items, attached)
  assert.deepEqual(retry.value, first.value)
  assert.equal(retry.claims.run, run)
  assert.equal(retry.claims.accepted, true)
  assert.equal(retry.claims.independent, true)
  assert.equal(sibling.claims.accepted, false)
  assert.deepEqual((await c.receipt(items[0].key)).result, first.value)
  assert.equal((await c.read('runs')).items.length, 2)
  const [mismatch] = await c.reportMany(
    [{ ...items[0], expect: { inputs_digest: '0'.repeat(64) } }],
    attached,
  )
  assert.equal(mismatch.reason.code, 'evidence_mismatch')
  await assert.rejects(c.reportMany([items[0], { ...items[0], key: crypto.randomUUID() }], attached), {
    code: 'duplicate_report',
  })
})

test('only submitted work has evidence. A block, handoff or failed grade gets no acceptance', async () => {
  const { client, options, plan } = await setup(1, { review: true })
  await plan(['Block', 'Transfer', 'Wrong'].map((title) => ({ ...base, title })))
  let reads = 0,
    proofs = 0,
    reports = 0
  const summary = await runFleet(
    client({
      fetch: async (u, o) => {
        const sent = JSON.parse(o.body)
        const commands = sent.commands ?? [sent]
        if (commands.some((c) => c.op === 'attestation')) reads++
        const r = await dispatch(u, o)
        if (u.endsWith('/reports')) {
          const { data } = await r.clone().json()
          for (const [i, row] of data.evidence.entries()) {
            reports++
            assert.ok(!Object.hasOwn(commands[i], 'expect'))
            if (commands[i].input.action === 'submit') {
              assert.equal(row.status, 200)
              proofs++
            } else assert.equal(row, null)
          }
        }
        return r
      },
    }),
    {
      ...options,
      ...attached,
      slots: [...slots, slots[0]],
      maxJobs: 4,
      perform: async ({ title }) => {
        if (title === 'Block' || title === 'Transfer')
          return {
            action: title === 'Block' ? 'block' : 'handoff',
            progress: 'Needs review',
            next: 'Inspect records',
          }
        return title === 'Wrong' ? { ...answer, artifact: { output: 'different' } } : answer
      },
    },
  )
  assert.deepEqual(
    [summary.review, summary.queued, summary.blocked, summary.accepted, summary.checked],
    [1, 1, 2, 0, 2],
  )
  assert.deepEqual([reads, reports, proofs], [0, 4, 2])
})
for (const failure of [
  'lost response',
  'absent proof',
  'bad signature',
  'wrong artifact',
  'no public key',
]) {
  test(
    'hold on ' + failure + ', recover by the original receipt even after rollback, never rerun',
    async () => {
      const { client, options, path, cred } = await setup()
      let invoked = 0,
        writes = 0,
        checks = 0,
        rolledBack = false
      const c = client({
        fetch: async (u, o) => {
          const body = JSON.parse(o.body)
          if (body.key || body.commands?.some((x) => x.key)) writes++
          if ((body.commands ?? [body]).some((x) => x.op === 'attestation')) checks++
          const reply = await dispatch(u, o)
          if (rolledBack && body.op === 'proof.key') {
            const state = await reply.json()
            delete state.data.reportEvidence
            return Response.json(state)
          }
          if (!u.endsWith('/reports')) return reply
          const state = await reply.json()
          const row = state.data.evidence[0]
          if (failure === 'lost response') throw new TypeError('reply lost after commit')
          if (failure === 'absent proof') state.data.evidence[0] = null
          if (failure === 'bad signature') row.data.proof.receipt = 'invalid'
          if (failure === 'wrong artifact') row.data.record.artifact = answer.artifact
          if (failure === 'no public key') state.data.signing = null
          return Response.json(state)
        },
      })
      const cfg = {
        ...options,
        ...attached,
        perform: async () => {
          invoked++
          return answer
        },
        maxJobs: 1,
      }
      const result = await runFleet(c, cfg)
      assert.equal(result.pending, 1, JSON.stringify(result))
      assert.deepEqual(
        [result.accepted, result.checked, result.reason, checks, invoked],
        [0, 0, 'attention', 0, 1],
      )
      assert.equal((await inspectFleet(path)).jobs[0].phase, 'prepared')
      const count = writes
      rolledBack = true
      await assert.rejects(runFleet(c, cfg), { code: 'reports_unavailable' })
      const recovered = await reconcileFleet(c, cfg)
      assert.deepEqual(
        [recovered.reconciled, recovered.accepted, recovered.pending, writes, invoked, checks],
        [1, 1, 0, count, 1, 1],
      )
      assert.equal((await reconcileFleet(c, cfg)).reconciled, 0)
      const database = await readFile(path)
      for (const secret of [cred.token, answer.progress, answer.artifact.output, base.title])
        assert.equal(database.includes(Buffer.from(secret)), false)
    },
  )
}

test('one unverifiable observation cannot change or suppress a valid sibling, even after retry', async () => {
  const { client } = await setup(3)
  let first,
    tries = 0
  const journal = []
  const c = client({
    attempts: 2,
    onWrite: (meta) => journal.push(meta),
    fetch: async (u, o) => {
      const reply = await dispatch(u, o)
      if (!u.endsWith('/reports')) return reply
      const result = await reply.json()
      if (!tries++) {
        first = o.body
        throw new TypeError('closed')
      }
      assert.equal(first, o.body)
      assert.ok(result.data.results.every((row) => row.replayed))
      result.data.evidence[1] = result.data.evidence[0]
      return Response.json(result)
    },
  })
  const { leases } = await c.claim({ slots }, { key: crypto.randomUUID() })
  const items = reportItems(leases)
  const results = await c.reportMany(items, attached)
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected', 'fulfilled'],
  )
  assert.equal(results[1].reason.key, items[1].key)
  assert.equal(results[1].reason.code, 'invalid_attestation')
  assert.ok(results[0].claims.accepted && results[2].claims.accepted)
  assert.equal(tries, 2)
  assert.equal(journal.length, 4)
  assert.equal((await c.read('runs')).items.length, 3)
})

test('sixteen decisions share one key read and oversized batches split without echoing attachments', async () => {
  const { client } = await setup(32)
  const sizes = []
  const c = client({
    fetch: async (u, o) => {
      const r = await dispatch(u, o)
      if (u.endsWith('/reports')) {
        const commands = JSON.parse(o.body).commands
        assert.ok(Buffer.byteLength(o.body) <= 512 * 1024)
        const reply = await r.clone().json()
        assert.equal(reply.data.signing.data.keys.length, 1)
        assert.ok(
          reply.data.evidence.every(
            (row) => row.status === 200 && !Object.hasOwn(row.data.record, 'artifact'),
          ),
        )
        sizes.push(commands.length)
      }
      return r
    },
  })
  const take = () =>
    c.claim({ slots: Array.from({ length: 16 }, () => slots[0]) }, { key: crypto.randomUUID() })
  const first = await c.reportMany(reportItems((await take()).leases), attached)
  assert.ok(first.every((row) => row.claims?.accepted))
  assert.deepEqual(sizes, [16])
  const second = reportItems((await take()).leases)
  for (const [i, row] of second.entries())
    row.input.artifact = { outputs: { result: answer.artifact.output, detail: 'λ'.repeat(45000) + i } }
  const confirmed = await c.reportMany(second, attached)
  assert.equal(confirmed.length, 16)
  assert.ok(confirmed.every((row) => row.claims?.accepted))
  assert.ok(sizes.length > 2)
  assert.equal(
    sizes.reduce((n, x) => n + x),
    32,
  )
  assert.equal(new Set(confirmed.map((row) => row.claims.output_digest)).size, 16)
})
