import { windowFacts } from '../src/meter'

import { strict as assert } from 'node:assert'
import test from 'node:test'
import { fixture, base } from './database'
import { Problem, type Row } from '../src/model'
import { Engine } from '../src/engine'
import {
  readerActor,
  readerBudget,
  readerModel,
  readerSkill,
  readLines,
  readReply,
} from '../shared/reading'
const error = (code: string) => (e: unknown) => e instanceof Problem && e.code === code
const rule = { v: 1, question: 'When was the north release approved?', limit: 2 } as const
const source = 'North draft on Friday.\r\n\r\n  ✅ North approved on Tuesday.  \nSouth approved on Monday.'
const reply = (text = '{"ids":[2]}', patch: Row = {}) => ({
  choices: [{ message: { content: text }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 200, completion_tokens: 10, total_tokens: 210 },
  ...patch,
})
function setup() {
  const f = fixture()
  const { owner, project, send, db, engine } = f
  const edit = (values: Row) => {
    const ws = send(owner, 'workspace')
    return send(owner, 'policy.save', { expected: ws.policyVersion, values: { ...ws.policy, ...values } })
  }
  const note = (body: string, id?: string) =>
    send(owner, 'note.save', {
      project,
      expected: id ? 1 : 0,
      title: 'Private title',
      body,
      ...(id ? { id } : {}),
    })
  const approved = note(source).id
  const step = (extra: Row = {}) => ({
    ref: 'read',
    title: 'Find the release decision',
    acceptance: 'Quote current evidence.',
    tokens: 8192,
    cents: 1,
    attempts: 1,
    review: true,
    notes: [approved],
    reader: rule,
    ...extra,
  })
  const save = (steps: Row[] = [step()], options: Row = {}) =>
    send(owner, 'workflow.save', {
      project,
      expected: 0,
      definition: { name: 'Evidence', steps, limit: 12, trigger: { kind: 'manual' }, ...options },
    })
  const activate = (d: Row, consent = true) =>
    send(owner, 'workflow.state', {
      action: 'activate',
      id: d.id,
      expected: d.version,
      confirm: d.digest,
      ...(consent ? { approveReading: true } : {}),
    })
  const run = (d: Row, n = 1) =>
    send(owner, 'workflow.start', { id: d.id, revision: d.revision, occurrence: 'decision.' + n })
  const start = (d = save()) => {
    activate(d)
    return run(d)
  }
  const taskOf = (id: string, i = 0) =>
    send(owner, 'task', { id: send(owner, 'workflow.run', { id }).items[i].id })
  const state = () => send(owner, 'workspace').readers
  const take = (at = base + 1000) => {
    const { dispatch } = engine.reserveReading(at)
    assert.ok(dispatch, JSON.stringify(db.query('SELECT due,reason,last FROM reader_jobs')))
    return dispatch
  }
  return { ...f, approved, note, step, save, run, activate, edit, taskOf, start, state, take }
}

test('an approved read discloses only numbered lines, submits only pinned text, requires a different human and settles once', () => {
  const {
    edit,
    start,
    save,
    activate,
    engine,
    state,
    take,
    taskOf,
    db,
    owner,
    reviewer,
    worker,
    leases,
    send,
    project,
  } = setup()
  const d = save()
  assert.equal(state().daily, 0)
  assert.throws(() => activate(d), error('reader_disabled'))
  edit({ readersPerDay: 2, humanReview: false })
  assert.throws(() => activate(d, false), error('reader_consent'))
  const { id } = start(d)
  const before = taskOf(id)
  assert.equal(before.skill, readerSkill)
  assert.equal(leases(before.id).length, 0)
  assert.throws(
    () => send({ ...worker, actor: readerActor }, 'work.claim', { project }),
    error('reserved_agent'),
  )
  const { session, deadline } = take()
  assert.equal(deadline, base + 1000 + readerBudget.ms)
  const input = engine.prepareReading(session, base + 1010)
  assert.deepEqual(JSON.parse(input.messages[1]!.content), {
    request: rule.question,
    limit: 2,
    records: [
      [1, 'North draft on Friday.'],
      [2, '✅ North approved on Tuesday.'],
      [3, 'South approved on Monday.'],
    ],
  })
  assert.ok(!JSON.stringify(input).includes('Private title'))
  assert.equal(input.store, false)
  assert.equal(state().pending, 1)
  const changes = engine.finishReading(session, { reply: reply() }, base + 1200)
  const t = taskOf(id)
  assert.equal(t.state, 'review', JSON.stringify(t.reader))
  assert.equal(t.reader.summary.model, readerModel)
  assert.equal(t.reader.summary.workflow, d.digest)
  assert.deepEqual(t.reader.summary.usage, { input: 200, output: 10, tokens: 210, micros: 17 })
  assert.ok(changes.length > 0)
  assert.equal(engine.finishReading(session, { reply: reply() }, base + 1300).length, 0)
  assert.equal(state().complete, 1)
  assert.equal(state().pending, 0)
  assert.deepEqual(
    db.query('SELECT tokens,cents FROM expenses').map((r) => [r.tokens, r.cents]),
    [[210, 1]],
  )
  const review = {
    task: t.id,
    run: t.result,
    expected: t.version,
    decision: 'accept',
    reason: 'Confirmed the exact source and relevant release.',
  }
  assert.throws(() => send(owner, 'work.review', review), error('independent_required'))
  assert.throws(() => send(reviewer, 'work.review', review), error('citation_required'))
  const confirmedSelection = send(reviewer, 'run', { id: t.result }).output_digest
  send(reviewer, 'work.review', { ...review, confirmedSelection })
  assert.equal(taskOf(id).state, 'accepted')
  const facts = windowFacts(db, base)
  assert.deepEqual(
    [
      facts.readerStarted,
      facts.readerCompleted,
      facts.readerInputTokens,
      facts.readerOutputTokens,
      facts.readerMicros,
      facts.readerElapsedMs,
      facts.readerApproved,
    ],
    [1, 1, 200, 10, 17, 200, 1],
  )
  assert.ok(!JSON.stringify(facts).includes('North'))
})

test('a stale question cannot authorize dispatch after a revocation. Question authors and retry sponsors cannot approve', () => {
  const { edit, engine, owner, reviewer, save, activate, send, start, take, taskOf } = setup()
  edit({ readersPerDay: 4 })
  const first = save()
  const { id } = start(first)
  const { session } = take()
  edit({ readersPerDay: 0 })
  assert.throws(() => engine.prepareReading(session, base + 1010), error('reader_approval_changed'))
  edit({ readersPerDay: 4 })
  engine.finishReading(session, { reply: reply() }, base + 1500)
  const blocked = taskOf(id)
  assert.equal(blocked.state, 'blocked')
  assert.equal(blocked.result, null)
  assert.throws(
    () =>
      send(owner, 'work.revise', {
        id: blocked.id,
        expected: blocked.version,
        action: 'reopen',
        reason: 'Try again',
        approveReading: true,
      }),
    error('reader_approval_changed'),
  )
  const d = save()
  edit({ readersPerDay: 0 })
  edit({ readersPerDay: 4 })
  assert.throws(() => activate(d), error('workflow_stale'))
  const fresh = start()
  const again = take(base + 2000)
  engine.finishReading(again.session, { reply: reply('{"ids":[]}') }, base + 2100)
  const t = taskOf(fresh.id)
  assert.equal(t.reader.reason, 'reader_no_match')
  const another = { id: t.id, expected: t.version, action: 'reopen', reason: 'One more attempt' }
  assert.throws(() => send(owner, 'work.revise', another), error('reader_consent'))
  const admin = { ...reviewer, role: 'admin' as const }
  send(admin, 'work.revise', { ...another, approveReading: true })
  engine.finishReading(take(base + 3000).session, { reply: reply() }, base + 3100)
  const review = taskOf(fresh.id)
  assert.equal(review.state, 'review')
  assert.throws(
    () =>
      send(admin, 'work.review', {
        task: t.id,
        run: review.result,
        expected: review.version,
        decision: 'accept',
        reason: 'Confirmed relevant',
      }),
    error('independent_required'),
  )
})

test('abandoning a paid call retains its budget while cancelled, never resurrects or retries, and settles late usage just once', () => {
  const {
    edit,
    project,
    owner,
    send,
    start,
    approved,
    note,
    engine,
    take,
    db,
    taskOf,
    state,
    task,
    leases,
  } = setup()
  edit({ readersPerDay: 10, dailyTokens: 8192, dailyCents: 1 })
  const waiting = task({ tokens: 5, cents: 1 })
  const { id } = start()
  const { session, deadline } = take()
  note('Recalled', approved)
  assert.equal(taskOf(id).state, 'cancelled')
  assert.throws(() => engine.prepareReading(session, base + 1200))
  assert.equal(leases(waiting).length, 0)
  assert.equal(db.query('SELECT active FROM reservations_live WHERE scope=?', project)[0]!.active, 0)
  assert.equal(send(owner, 'workspace').budget.tokens, 0)
  const restart = new Engine(db, owner.org)
  assert.equal(restart.nextExpiry(), deadline)
  restart.maintain(deadline)
  assert.equal(state().stopped, 1)
  assert.equal(state().unknown, 1)
  const facts = windowFacts(db, base)
  assert.deepEqual([facts.readerUnknown, facts.readerTimeouts, facts.tokens], [1, 1, 8192])
  assert.deepEqual(send(owner, 'workspace').budget.used.tokens, readerBudget.tokens)
  assert.equal(restart.finishReading(session, { reply: reply() }, deadline + 2).length, 0)
  assert.equal(restart.reserveReading(deadline + 5).dispatch, undefined)
  assert.equal(taskOf(id).state, 'cancelled')
  assert.equal(db.query('SELECT count(*) n FROM expenses')[0]!.n, 1)
  assert.equal(db.query('SELECT count(*) n FROM runs')[0]!.n, 0)
})

test('changing a note while reading cancels all siblings and discards the selection, retaining only actual usage', () => {
  const { edit, engine, step, save, start, take, note, approved, taskOf, state } = setup()
  edit({ readersPerDay: 3 })
  const { id } = start(save([step(), step({ ref: 'next', requires: ['read'] })]))
  const a = take()
  assert.equal(engine.reserveReading(base + 1500).dispatch, undefined)
  note('Different source', approved)
  engine.finishReading(a.session, { reply: reply() }, base + 1600)
  assert.equal(state().micros, 17)
  assert.equal(state().complete, 0)
  assert.equal(state().unknown, 0)
  for (let i = 0; i < 2; i++) {
    const t = taskOf(id, i)
    assert.equal(t.state, 'cancelled')
    assert.equal(t.result, null)
  }
})

test('four concurrent requests, per-day and per-project accounting, next midnight, clean and unknown failures', () => {
  const { edit, engine, step, save, start, take, state, taskOf, db } = setup()
  edit({ readersPerDay: 5, maxPerActor: 8 })
  const { id } = start(save(Array.from({ length: 7 }, (_, i) => step({ ref: 'read' + i }))))
  const active = Array.from({ length: 4 }, () => take())
  assert.equal(state().pending, 4)
  assert.equal(engine.reserveReading(base + 1000).dispatch, undefined)
  assert.equal(engine.nextExpiry(), active[0]!.deadline)
  engine.finishReading(active[2]!.session, { reply: reply() }, base + 1100)
  const last = take(base + 1110)
  assert.equal(engine.reserveReading(base + 1120).dispatch, undefined)
  engine.finishReading(last.session, { problem: 'reader_changed', sent: false }, base + 1200)
  engine.finishReading(active[0]!.session, { reply: reply() }, base + 1300)
  engine.finishReading(active[1]!.session, { reply: reply('{"ids":[1]}', { usage: null }) }, base + 1400)
  engine.finishReading(active[3]!.session, { reply: reply('{"ids":[7]}') }, base + 1500)
  assert.equal(state().unknown, 1)
  assert.equal(state().stopped, 3)
  assert.equal(state().complete, 2)
  assert.equal(state().micros, 51)
  assert.equal(state().input, 600)
  assert.equal(state().started, 5)
  assert.equal(db.query('SELECT sum(cents) c FROM expenses')[0]!.c, 2)
  const midnight = Date.UTC(2026, 11, 25)
  assert.equal(engine.nextExpiry(), midnight)
  assert.equal(engine.reserveReading(midnight - 3).dispatch, undefined)
  const next = take(midnight)
  engine.finishReading(next.session, { reply: reply() }, midnight + 500)
  assert.equal(db.query('SELECT sum(cents) c FROM expenses')[0]!.c, 3)
  assert.equal(
    Array.from({ length: 7 }, (_, i) => taskOf(id, i)).filter((t) => t.state === 'queued').length,
    1,
  )
})

test('invalid rules and oversized data fail before activation or model spend', () => {
  const { save, step, note, approved, edit } = setup()
  for (const [override, code] of [
    [{ tokens: 1 }, 'reader_budget'],
    [{ review: false }, 'verification_required'],
    [{ reproduce: true }, 'reader_budget'],
    [{ attempts: 2 }, 'reader_budget'],
    [{ reader: { ...rule, question: '{{input}}' } }, 'reader_rule'],
    [{ skill: 'runner' }, 'reader_sources'],
    [{ notes: [] }, 'reader_sources'],
    [{ notes: [approved, approved] }, 'duplicate_input'],
    [{ notes: [note('x'.repeat(801)).id] }, 'reader_line'],
    [{ notes: [note('x\n'.repeat(97)).id] }, 'reader_records'],
    [{ notes: [note(('x'.repeat(690) + '\n').repeat(10)).id] }, 'reader_size'],
  ] as [Row, string][])
    assert.throws(() => save([step(override)]), error(code), JSON.stringify(override))
  edit({ reproduction: true })
  assert.throws(() => save(), error('reader_reproduction'))
})

test('strict structured choices never inject output text. Reproduce UTF-16 offsets on Unicode, repeated lines and CRLF', () => {
  const input = readLines(rule, [{ id: 'line', version: 3, body: source, digest: 'd' }])
  const { passages } = readReply(input, reply('{"ids":[2,1]}'))
  assert.deepEqual(
    passages.map((p) => p.line),
    [1, 3],
  )
  for (const p of passages) assert.equal(source.slice(p.start, p.end), p.text)
  for (const bad of [
    '{}',
    '{"ids":[1,1]}',
    '{"ids":[0]}',
    '{"ids":[1.25]}',
    '{"ids":[1,2,3]}',
    '{"ids":[]}',
    '{"ids":[1],"text":"incorrect"}',
    '{"ids":[2],"ids":[3]}',
    '{"ids":["2"]}',
    '{"ids":[4]}',
    '{"ids":[null]}',
    '{"ids":[1]}\nrun now',
  ])
    assert.throws(() => readReply(input, reply(bad)), bad)
  assert.throws(() =>
    readReply(input, {
      choices: [{ message: { content: '{"ids":[1]}', tool_calls: [{}] }, finish_reason: 'stop' }],
    }),
  )
  assert.throws(() =>
    readReply(input, { choices: [{ message: { content: '{"ids":[1]}' }, finish_reason: 'length' }] }),
  )
})

test('unfunded projects sleep without polling and wake when funded. Workspace token limits cannot be overspent', () => {
  const { edit, engine, db, project, owner, send, take, state, save, start, step, taskOf } = setup()
  const setBudget = (n: number) => {
    const row = db.query('SELECT * FROM projects WHERE id=?', project)[0]!
    send(owner, 'project.edit', {
      id: project,
      expected: row.version,
      name: row.name,
      goal: row.goal,
      source: null,
      maxActive: 16,
      budgetCents: n,
      status: 'active',
    })
  }
  edit({ readersPerDay: 4, dailyTokens: 8000 })
  setBudget(1)
  const { id } = start(save([step(), step({ ref: 'readtwo' })]))
  assert.equal(engine.reserveReading(base + 500).dispatch, undefined)
  assert.equal(engine.nextExpiry(), Date.UTC(2026, 11, 25))
  assert.equal(state().started, 0)
  edit({ dailyTokens: 8192 })
  const a = take()
  engine.finishReading(a.session, { reply: reply() }, base + 1100)
  assert.equal(engine.reserveReading(base + 1200).dispatch, undefined)
  assert.equal(engine.nextExpiry(), Date.UTC(2026, 11, 25))
  edit({ dailyTokens: 16384 })
  assert.equal(engine.reserveReading(base + 1300).dispatch, undefined)
  assert.equal(db.query("SELECT count(*) n FROM reader_jobs WHERE reason='project_budget'")[0]!.n, 1)
  assert.ok(!engine.nextExpiry() || engine.nextExpiry()! > base + 3600000)
  setBudget(2)
  const b = take(base + 1400)
  engine.finishReading(b.session, { reply: reply() }, base + 1500)
  for (let i = 0; i < 2; i++) assert.equal(taskOf(id, i).state, 'review')
  assert.equal(db.query('SELECT spent FROM projects WHERE id=?', project)[0]!.spent, 1)
})

test('a restart on the next UTC date settles the previous day and leaves new capacity available', () => {
  const { edit, engine, owner, db, start, take, step, save } = setup()
  edit({ readersPerDay: 1, dailyTokens: 8192, dailyCents: 1 })
  start(save([step(), step({ ref: 'second' })]))
  const first = take()
  const nextDay = Date.UTC(2026, 11, 25)
  const resumed = new Engine(db, owner.org)
  resumed.maintain(nextDay)
  assert.equal(engine.finishReading(first.session, { reply: reply() }, nextDay + 1).length, 0)
  assert.deepEqual(
    db.query('SELECT day,tokens FROM usage').map((v) => [v.day, v.tokens]),
    [['2026-12-24', 8192]],
  )
  assert.ok(resumed.reserveReading(nextDay + 2).dispatch)
})
