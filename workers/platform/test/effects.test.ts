import test from 'node:test'
import assert from 'node:assert/strict'
import { agent, base, fixture } from './database'
import { Problem, type Principal, type Row } from '../src/model'
import { acquireCheck } from '../src/effects'
import type { GraphAnswer } from '../../../src/lib/graph/types'
const error = (code: string) => (e: unknown) => e instanceof Problem && e.code === code
const title = 'Confirm delivery'
const remote = 'urn:admetos:operate:task:abcd'
function setup() {
  const f = fixture()
  const { owner, project, send, engine } = f
  let time = base + 100,
    reads = 0
  let occurrence = true,
    graph: GraphAnswer = { kind: 'absent' }
  const advance = (ms: number) => {
    time += ms
    f.tick(ms)
  }
  const adapter: Parameters<typeof acquireCheck>[1] = {
    async graph(org) {
      assert.equal(org, owner.org)
      reads++
      return { ok: true, value: graph }
    },
    async confirmOccurrence(org, proof) {
      assert.equal(org, owner.org)
      return { ok: true, value: occurrence && proof.urn === remote && proof.event === 'ok1' }
    },
    async document(target, contains) {
      reads++
      assert.equal(target, 'issuer')
      return {
        ok: true,
        value: { found: contains === 'oauth2', bytes: 1024, status: 200, contentType: 'application/json' },
      }
    },
  }
  const save = (condition: Row, options: Row = {}) =>
    send(owner, 'effect.save', { action: 'create', project, name: title, condition, ...options })
  const reserve = async (
    rule: Row,
    actor: Principal = owner,
    scope: Row = {},
    key = crypto.randomUUID() as string,
  ) => {
    const request = { op: 'effect.check', input: { id: rule.id, digest: rule.digest, ...scope }, key }
    const r = engine.execute(actor, request, time++, undefined, 'prepare')
    if (r.replayed) return () => r.data
    return async () => {
      const info = await acquireCheck(r.data as Parameters<typeof acquireCheck>[0], adapter)
      f.tick(50)
      const result = engine.execute(actor, request, time++, undefined, info).data
      return result
    }
  }
  const verify = async (...a: Parameters<typeof reserve>) => (await reserve(...a))()
  const status = (id: string) => engine.execute(owner, { op: 'effect.proof', input: { id } }, time++).data
  return {
    ...f,
    save,
    reserve,
    verify,
    status,
    reads: () => reads,
    advance,
    observe: (g: GraphAnswer) => {
      graph = g
    },
    occurred: (v: boolean) => {
      occurrence = v
    },
  }
}
test('only a manager can approve a rule, only a verifier can observe and retired, cross-project and private records stay unavailable', async () => {
  const { owner, project, worker, reviewer, save, verify, send, status, reserve, advance } = setup()
  const urn = 'urn:admetos:poggle:project:' + project
  const condition = { effect: 'field_changed', urn, field: 'status', value: 'active' }
  assert.throws(
    () => send(reviewer, 'effect.save', { action: 'create', name: title, condition, project }),
    error('manager_required'),
  )
  const other = send(owner, 'project.create', { name: 'Elsewhere', goal: 'Check access' })
  assert.throws(
    () => save({ ...condition, urn: 'urn:admetos:poggle:project:' + other.id }),
    error('not_found'),
  )
  const privateNote = send(owner, 'note.save', { title: 'Private', expected: 0, body: 'Not shared' })
  assert.throws(
    () => save({ effect: 'record_exists', urn: 'urn:admetos:poggle:note:' + privateNote.id }),
    error('not_found'),
  )
  assert.throws(() => save({ ...condition, field: 'title' }))
  assert.throws(() => save({ effect: 'url_serves', target: 'issuer', url: 'https://example.org/' }))
  const rule = save(condition, { daily: 2, ttl: 30 })
  const reader = agent('reader', project)
  reader.permissions = ['read']
  await assert.rejects(verify(rule, reader), error('scope_required'))
  await assert.rejects(verify(rule, agent('foreign', other.id)), error('not_found'))
  await assert.rejects(verify(rule, worker, { result: 'verified' }))
  await assert.rejects(verify({ ...rule, digest: 'f'.repeat(64) }), error('rule_changed'))
  const result = await verify(rule)
  assert.equal(result.result, 'verified')
  assert.equal(status(result.id).claims.current, true)
  assert.equal(JSON.stringify(status(result.id)).includes('Orion'), false)
  assert.throws(
    () => send(agent('foreign', other.id), 'effect.proof', { id: result.id }),
    error('not_found'),
  )
  advance(31000)
  assert.equal(status(result.id).claims.current, false)
  const finish = await reserve(rule)
  send(owner, 'effect.save', { action: 'retire', id: rule.id, digest: rule.digest })
  await assert.rejects(async () => finish(), error('rule_changed'))
  assert.equal(send(owner, 'effects', { project }).items.length, 0)
  assert.equal(send(owner, 'effects', { project, retired: true }).items[0].number, 1)
})
test('owner confirmation and source event time are mandatory for an Operate transition. A newer unknown supersedes an older pass', async () => {
  const { save, verify, advance, observe, occurred, reads, status } = setup()
  const rule = save(
    { effect: 'field_changed', urn: remote, field: 'state', value: 'done', event_id: 'ok1' },
    { requireNewer: true, ttl: 1000 },
  )
  const absent = await verify(rule)
  assert.equal(absent.result, 'unknown')
  await assert.rejects(verify(rule), error('check_busy'))
  assert.equal(reads(), 1)
  const card = (state: string, id: string, at = base + 13000) => {
    const time = new Date(at).toISOString()
    observe({
      kind: 'found',
      node: {
        id: remote,
        urns: [remote],
        records: [{ app: 'operate', kind: 'task', card: { is: 'work', state }, urn: remote, time }],
        recent: [{ id, type: 'com.admetos.operate.task.completed', subject: remote, time }],
      },
    })
  }
  for (const [id, at, live, result] of [
    ['other', base + 9000, true, 'unknown'],
    ['ok1', base - 9000, true, 'unknown'],
    ['ok1', base + 9000, false, 'unknown'],
    ['ok1', base + 9000, true, 'verified'],
  ] as const) {
    advance(16000)
    card('done', id, at)
    occurred(live)
    const r = await verify(rule)
    assert.equal(r.result, result)
    if (r.result === 'verified') {
      assert.equal(status(r.id).claims.current, true)
      assert.equal(status(r.id).record.evidence[0].observed.event, 'ok1')
      advance(16000)
      observe({ kind: 'unavailable', reason: 'temporarily offline' })
      assert.equal((await verify(rule)).result, 'unknown')
      assert.equal(status(r.id).claims.current, false)
    }
  }
})
test('no graph entry cannot establish deletion. A contradiction waits for the grace interval', async () => {
  const { save, verify, advance, observe, owner, reads } = setup()
  const urn = 'urn:admetos:orbit:task:release'
  const rule = save({ effect: 'record_deleted', urn })
  const r = await verify(rule, owner, {}, 'deletion.1')
  assert.equal(r.result, 'unknown')
  assert.deepEqual(await verify(rule, owner, {}, 'deletion.1'), r)
  assert.equal(reads(), 1)
  advance(16000)
  const time = new Date(base - 1000).toISOString()
  const node = {
    id: urn,
    urns: [urn],
    records: [{ app: 'orbit', kind: 'task', card: { is: 'work' }, urn, time }],
    recent: [],
  }
  observe({ kind: 'found', node })
  assert.equal((await verify(rule)).result, 'unknown')
  advance(125000)
  assert.equal((await verify(rule)).result, 'refuted')
  observe({
    kind: 'found',
    node: {
      ...node,
      records: [],
      recent: [{ id: 'deleted', subject: urn, type: 'com.admetos.orbit.task.deleted', time }],
    },
  })
  advance(16000)
  assert.equal((await verify(rule)).result, 'verified')
})
test('the bounded public document adapter reports status or a text comparison without returning a page', async () => {
  const { save, verify, advance, status } = setup()
  for (const [contains, result] of [
    ['oauth2', 'verified'],
    ['not on the document', 'refuted'],
  ] as const) {
    const rule = save({ effect: 'url_serves', target: 'issuer', contains }, { daily: 1 })
    const observation = await verify(rule)
    assert.equal(observation.result, result)
    assert.equal(status(observation.id).record.evidence[0].observed.contains, result === 'verified')
    advance(17000)
    await assert.rejects(verify(rule), error('check_limit'))
  }
})
test('a standard reads the stored observation for this assignment, rejects a claimed pass and blocks stale or transferred evidence', async () => {
  const f = setup()
  const { project, save, verify, task, send, owner, leases, submit, worker, advance } = f
  const note = send(owner, 'note.save', { project, title: 'Original', body: 'First', expected: 0 })
  const rule = save(
    { effect: 'record_exists', urn: 'urn:admetos:poggle:note:' + note.id },
    { ttl: 30, sessionOnly: true },
  )
  const grader = { kind: 'effect_evidence', expected: { id: rule.id, digest: rule.digest } }
  const suite = { project, slug: 'proof', expected: 0, name: 'Proof', cases: [{ key: 'live', grader }] }
  assert.throws(
    () => send(owner, 'suite.publish', { ...suite, cases: [{ key: 'live', grader, must: false }] }),
    error('required_check'),
  )
  send(owner, 'suite.publish', suite)
  const lease = () => leases(task({ suite: 'proof' }))[0]
  await assert.rejects(verify(rule), error('session_required'))
  const publish = (x: Row, obs: string) =>
    send(worker, 'work.step', {
      action: 'submit',
      progress: 'Recorded',
      task: x.task,
      session: x.session,
      artifact: { output: 'stable' },
      observations: { live: obs },
    })
  const current = lease()
  const proof = await verify(rule, worker, { session: current.session })
  advance(200)
  assert.equal(publish(current, proof.id).verdict, 'pass')
  assert.equal(publish(lease(), proof.id).verdict, 'hold')
  assert.equal(submit(lease(), { result: 'verified' }).verdict, 'hold')
  const reused = lease()
  const old = await verify(rule, worker, { session: reused.session })
  advance(31000)
  assert.equal(publish(reused, old.id).verdict, 'hold')
  const recent = lease()
  const changed = await verify(rule, worker, { session: recent.session })
  send(owner, 'note.save', { id: note.id, project, expected: 1, title: 'Revised', body: 'Second' })
  assert.equal(publish(recent, changed.id).verdict, 'hold')
})

test('a blind witness reproduces the business output exactly without access to a session-specific observation', async () => {
  const { worker, project, send, owner, task, save, leases, verify, advance } = setup()
  const rule = save(
    { effect: 'record_exists', urn: 'urn:admetos:poggle:project:' + project },
    { sessionOnly: true },
  )
  const grader = { kind: 'effect_evidence', expected: { id: rule.id, digest: rule.digest } }
  send(owner, 'suite.publish', {
    project,
    name: 'Witness',
    slug: 'witness',
    expected: 0,
    cases: [
      { key: 'status', grader },
      { key: 'actual', expected: 42 },
    ],
  })
  const t = task({ suite: 'witness', reproduce: true })
  const { session } = leases(t)[0]
  const proof = await verify(rule, worker, { session })
  advance(100)
  const artifact = { output: 42 }
  const submitted = send(worker, 'work.step', {
    action: 'submit',
    task: t,
    session,
    artifact,
    observations: { status: proof.id },
    progress: 'Checked.',
  })
  assert.equal(submitted.verdict, 'pass')
  const witness: Principal = {
    ...agent('pga_second', project),
    sponsor: 'user:second',
    permissions: ['witness'],
  }
  const { lease } = send(witness, 'witness', { action: 'claim' })
  assert.equal(JSON.stringify(lease).includes(proof.id), false)
  const result = send(witness, 'witness', {
    action: 'submit',
    session: lease.session,
    artifact,
    method: 'Independent v1',
    usage: { tokens: 0, cents: 0 },
  })
  assert.equal(result.outcome, 'matched')
  const run = send(owner, 'run', { id: submitted.run })
  assert.equal(run.evidence[0].observation.id, proof.id)
})
