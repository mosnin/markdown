import { strict as assert } from 'node:assert'
import test from 'node:test'
import { fixture, base } from './database'
import { Problem, type Row } from '../src/model'
import { windowFacts } from '../src/meter'
import { Engine } from '../src/engine'
import { builtinActor, builtinSkill } from '../shared/builtin'
const error = (code: string) => (e: unknown) => e instanceof Problem && e.code === code
function setup() {
  const f = fixture()
  const { owner, project, send, db } = f
  const edit = (values: Row) => {
    const ws = send(owner, 'workspace')
    return send(owner, 'policy.save', { expected: ws.policyVersion, values: { ...ws.policy, ...values } })
  }
  const publish = (slug: string, value: unknown) =>
    send(owner, 'suite.publish', {
      project,
      name: slug,
      slug,
      expected: 0,
      cases: [{ key: 'answer', expected: value }],
    })
  const note = (body: string, id?: string) =>
    send(owner, 'note.save', {
      project,
      expected: id ? 1 : 0,
      title: 'Approved amounts',
      body,
      ...(id ? { id } : {}),
    })
  const left = note('[{"value":13},{"value":10}]').id,
    right = note('[{"value":19}]').id
  publish('left', 23)
  publish('right', 19)
  publish('total', 42)
  const spec = (ref: string, notes: string[], extra: Row = {}) => ({
    ref,
    title: ref,
    acceptance: 'Match the approved amount',
    tokens: 0,
    cents: 0,
    attempts: 1,
    suite: ref,
    review: false,
    notes,
    builtin: { v: 1, kind: 'sum', input: 'sources', field: '/value' },
    ...extra,
  })
  const steps = [
    spec('left', [left]),
    spec('right', [right]),
    spec('total', [], { requires: ['left', 'right'], builtin: { v: 1, kind: 'sum', input: 'results' } }),
  ]
  const save = (options: Row = {}) =>
    send(owner, 'workflow.save', {
      project,
      expected: 0,
      definition: { name: 'Close', steps, limit: 3, trigger: { kind: 'manual' }, ...options },
    })
  const activate = (d: Row) =>
    send(owner, 'workflow.state', { action: 'activate', id: d.id, expected: d.version, confirm: d.digest })
  const start = (d = save(), occurrence = 'issue.guided.01') => {
    activate(d)
    return send(owner, 'workflow.start', { id: d.id, revision: d.revision, occurrence })
  }
  const run = (id: string) => send(owner, 'workflow.run', { id })
  const health = () => send(owner, 'workspace').processors
  const projectState = (status: string) => {
    const p = db.query('SELECT * FROM projects WHERE id=?', project)[0]!
    send(owner, 'project.edit', {
      id: project,
      expected: p.version,
      name: p.name,
      goal: p.goal,
      source: null,
      maxActive: 16,
      budgetCents: 0,
      status,
    })
  }
  return {
    ...f,
    edit,
    publish,
    note,
    left,
    right,
    spec,
    steps,
    save,
    activate,
    start,
    run,
    health,
    projectState,
  }
}

test('a finite built-in graph completes with exact source and parent bindings, no model spend, no public claim and one result after restart', () => {
  const { send, owner, project, worker, engine, db, edit, save, start, activate, run, health } = setup()
  const draft = save()
  assert.throws(() => activate(draft), error('processors_disabled'))
  edit({ builtinsPerDay: 20, humanReview: false })
  const { id, first } = start()
  assert.equal(send(worker, 'focus', { project }).ready, 0)
  assert.deepEqual(send(worker, 'work.claim', { project, task: first }).leases, [])
  assert.deepEqual(send(owner, 'work.claim', { project }).leases, [])
  assert.throws(() =>
    send(worker, 'work.claim', { project, task: first, slots: [{ skills: [builtinSkill] }] }),
  )
  assert.throws(
    () => send({ ...worker, actor: builtinActor }, 'work.claim', { project, task: first }),
    error('reserved_agent'),
  )
  const time = base + 6000
  assert.ok(engine.nextExpiry()! <= time)
  const changes = engine.maintain(time)
  assert.ok(changes.length >= 9, JSON.stringify(run(id)))
  const actual = run(id)
  assert.equal(actual.state, 'complete', JSON.stringify(actual))
  assert.deepEqual({ ...actual.usage }, { tokens: 0, cents: 0 })
  assert.equal(actual.accepted, 3)
  for (const [i, t] of actual.items.entries()) {
    const r = send(worker, 'run', { id: t.result })
    assert.equal(r.requirement.agent, builtinActor)
    assert.equal(r.requirement.processor.rule.kind, 'sum')
    assert.equal(r.artifact.output, [23, 19, 42][i])
    assert.equal(r.verdict, 'pass')
    assert.equal(t.sessions, 1)
  }
  const result = send(owner, 'run', { id: actual.items[2].result })
  assert.deepEqual(
    result.inputs.prerequisites.map((r: Row) => r.result).sort(),
    actual.items
      .slice(0, 2)
      .map((t: Row) => t.result)
      .sort(),
  )
  assert.equal(health().used, 3)
  assert.equal(windowFacts(db, base).builtinsFinished, 3)
  assert.equal(windowFacts(db, base).builtinsBlocked, undefined)
  assert.equal(db.query("SELECT active FROM reservations_live WHERE scope=''")[0]!.active, 0)
  const reboot = new Engine(db, owner.org)
  reboot.maintain(time + 100)
  assert.equal(health().used, 3)
  assert.equal(db.query('SELECT count(*) n FROM runs')[0]!.n, 3)
  assert.equal(db.query('SELECT count(*) n FROM processors WHERE due IS NOT NULL')[0]!.n, 0)
})

test('daily budget sleeps until UTC midnight, can be raised, pauses do not drain allowance and input changes invalidate pending steps', () => {
  const { edit, engine, start, run, health, projectState, note, left, db } = setup()
  edit({ builtinsPerDay: 1, humanReview: false })
  const a = start()
  engine.maintain(base + 1000)
  const tomorrow = Date.UTC(2026, 11, 25)
  assert.equal(health().used, 1)
  assert.equal(health().resume, tomorrow)
  assert.equal(engine.nextExpiry(), tomorrow)
  engine.maintain(tomorrow - 1)
  assert.equal(run(a.id).accepted, 1)
  edit({ pause: true, builtinsPerDay: 5 })
  assert.equal(engine.nextExpiry(), null)
  engine.maintain(base + 2000)
  assert.equal(run(a.id).accepted, 1)
  edit({ pause: false, allowAgents: false })
  engine.maintain(base + 3000)
  assert.equal(health().used, 1)
  edit({ allowAgents: true })
  projectState('paused')
  assert.equal(engine.nextExpiry(), null)
  projectState('active')
  assert.ok(engine.nextExpiry()! <= base + 4000)
  note('[{"value":99}]', left)
  engine.maintain(base + 6000)
  assert.equal(run(a.id).state, 'cancelled')
  assert.equal(db.query("SELECT 1 FROM events WHERE kind='workflow.invalidated' AND ref=?", a.id).length, 1)
  assert.equal(health().used, 1)
  assert.equal(db.query('SELECT count(*) n FROM processors WHERE due IS NOT NULL')[0]!.n, 0)
})
test('the next UTC day processes one more item per budget without new commands', () => {
  const { edit, engine, start, run, db } = setup()
  edit({ builtinsPerDay: 1, humanReview: false })
  const a = start()
  for (let n = 0; n < 3; n++) {
    engine.maintain(base + n * 86400000 + 10000)
    assert.equal(run(a.id).accepted, n + 1)
  }
  assert.equal(db.query('SELECT count(*) n FROM processor_usage WHERE starts=1')[0]!.n, 3)
})
test('the human sponsor cannot approve the processor and a failed standard stops the join', () => {
  const { edit, start, save, steps, engine, owner, reviewer, run, send, db } = setup()
  edit({ builtinsPerDay: 20 })
  const d = save({ steps: [steps[0], { ...steps[1], suite: 'total' }, steps[2]] })
  const a = start(d)
  engine.maintain(base + 5000)
  const status = run(a.id)
  const [yes, no, wait] = status.items
  assert.deepEqual([yes.state, no.state, wait.state], ['review', 'blocked', 'queued'])
  assert.equal(windowFacts(db, base).builtinsBlocked, 1)
  const t = send(owner, 'task', { id: yes.id })
  const input = {
    task: t.id,
    run: t.result,
    expected: t.version,
    decision: 'accept',
    reason: 'Read all inputs.',
  }
  assert.throws(() => send(owner, 'work.review', input), error('independent_required'))
  send(reviewer, 'work.review', input)
  engine.maintain(base + 6000)
  assert.equal(run(a.id).items[2].sessions, 0)
})
test('malformed data yields an actionable block, no fake grade or private content in progress', () => {
  const { edit, spec, note, save, start, engine, send, run, owner, health } = setup()
  edit({ builtinsPerDay: 5, humanReview: false })
  const invalid = note('[{"value":12,"value":21,"private":"sensitive phrase"}]')
  const a = start(save({ steps: [spec('left', [invalid.id])] }))
  engine.maintain(base + 9000)
  const row = run(a.id).items[0]
  assert.equal(row.state, 'blocked')
  assert.equal(row.result, null)
  const t = send(owner, 'task', { id: row.id })
  assert.equal(t.builtin.summary.problem, 'ambiguous_key')
  assert.equal(JSON.stringify(t).includes('sensitive phrase'), false)
  assert.equal(health().used, 1)
})
test('only a reviewed workflow can target a processor. No arbitrary operation, free request, unbounded data, invented review waiver or paid retry', () => {
  const { spec, save, left, project, send, owner } = setup()
  const s = spec('left', [left])
  for (const extra of [
    { tokens: 500 },
    { cents: 1 },
    { attempts: 2 },
    { brief: '{{input}}' },
    { skill: 'worker' },
    { notes: [] },
    { builtin: { ...s.builtin, kind: 'shell' } },
    { builtin: { ...s.builtin, code: 'no' } },
    { builtin: { ...s.builtin, kind: 'passages', query: 'amounts', limit: 1 } },
    { builtin: { ...s.builtin, input: 'results' } },
  ]) {
    assert.throws(() => save({ steps: [{ ...s, ...extra }] }), Problem, JSON.stringify(extra))
  }
  assert.throws(() => send(owner, 'work.plan', { project, tasks: [s] }))
})

test('a failed receipt write rolls back output, usage, leases, and reservations. A lead can recover the failed step without replaying the other', () => {
  const { db, edit, start, engine, health, send, owner, run, tick } = setup()
  edit({ builtinsPerDay: 5, humanReview: false })
  const a = start()
  db.db.exec(
    `CREATE TEMP TRIGGER stop_write BEFORE INSERT ON requests WHEN NEW.actor='${builtinActor}' AND EXISTS(SELECT 1 FROM runs WHERE task='${a.first}') BEGIN SELECT RAISE(ABORT,'write failed');END`,
  )
  engine.maintain(base + 6000)
  db.db.exec('DROP TRIGGER stop_write')
  assert.equal(health().used, 1)
  const [bad, kept, join] = run(a.id).items
  assert.equal(bad.state, 'blocked')
  assert.equal(bad.sessions, 0)
  assert.equal(kept.state, 'accepted')
  assert.equal(join.sessions, 0)
  assert.equal(db.query('SELECT count(*) n FROM sessions')[0]!.n, 1)
  assert.equal(db.query('SELECT count(*) n FROM runs')[0]!.n, 1)
  assert.equal(db.query("SELECT active FROM reservations_live WHERE scope=''")[0]!.active, 0)
  assert.equal(db.query('SELECT count(*) n FROM requests WHERE actor=?', builtinActor)[0]!.n, 1)
  assert.equal(windowFacts(db, base).builtinsBlocked, 1)
  tick(7000)
  const task = send(owner, 'task', { id: a.first })
  assert.equal(task.builtin.reason, 'processor_error')
  send(owner, 'work.revise', {
    id: task.id,
    action: 'reopen',
    expected: task.version,
    reason: 'Storage recovered.',
  })
  new Engine(db, owner.org).maintain(base + 9000)
  const final = run(a.id)
  assert.equal(final.state, 'complete')
  assert.equal(final.items[1].result, kept.result)
  assert.deepEqual(
    final.items.map((r: Row) => r.sessions),
    [1, 1, 1],
  )
  assert.equal(health().used, 3)
})
test('a human holding the same resource delays one step without consuming allowance or starving another', () => {
  const { edit, steps, save, task, send, owner, engine, project, run, start, health, tick } = setup()
  const resources = ['ledger/end-of-month']
  edit({ builtinsPerDay: 3, humanReview: false })
  const id = task({ resources })
  const [held] = send(owner, 'work.claim', { project, task: id }).leases
  const a = start(save({ steps: [{ ...steps[0], resources }, ...steps.slice(1)] }))
  engine.maintain(base + 5000)
  assert.deepEqual(
    run(a.id).items.map((r: Row) => r.state),
    ['queued', 'accepted', 'queued'],
  )
  assert.equal(send(owner, 'task', { id: a.first }).builtin.reason, 'resource_busy')
  assert.equal(health().used, 1)
  tick(6000)
  send(owner, 'work.step', {
    session: held.session,
    task: id,
    action: 'submit',
    progress: 'Done',
    artifact: { output: 'ok' },
  })
  engine.maintain(base + 16000)
  assert.equal(run(a.id).state, 'complete')
  assert.equal(health().used, 3)
})
test('an acceptance trigger gives the first processor the exact accepted single output, once', () => {
  const { edit, save, spec, activate, task, submit, leases, send, owner, engine, run, health } = setup()
  edit({ builtinsPerDay: 3, humanReview: false })
  const d = save({
    trigger: { kind: 'accepted', suite: 'left', match: { path: [], equals: 23 } },
    steps: [spec('left', [], { builtin: { v: 1, kind: 'select', input: 'results' } })],
  })
  activate(d)
  const given = task({ suite: 'left', review: false })
  const result = submit(leases(given)[0]!, 23)
  assert.equal(result.state, 'accepted')
  for (let i = 1; i <= 4; i++) engine.maintain(base + i * 5000)
  const list = send(owner, 'workflow', { id: d.id }).items
  assert.equal(list.length, 1)
  const current = run(list[0].id)
  assert.equal(current.state, 'complete')
  const r = send(owner, 'run', { id: current.items[0].result })
  assert.equal(r.artifact.output, 23)
  assert.equal(r.inputs.prerequisites[0].result, result.run)
  assert.equal(health().used, 1)
})
test('blind recalculation must opt in by operation, never sees the first answer, and needs a different sponsor', () => {
  const { edit, save, steps, worker, start, engine, run, send, tick } = setup()
  edit({ builtinsPerDay: 3, humanReview: false, reproduction: true })
  const a = start(save({ steps: [steps[0]] }))
  engine.maintain(base + 5000)
  tick(6000)
  assert.equal(run(a.id).items[0].state, 'review')
  const actor = { ...worker, actor: 'agent:reconciler', permissions: ['witness'] as ['witness'] }
  const other = { ...actor, sponsor: 'user:independent' }
  const request = { action: 'claim', processors: ['sum'], task: a.first }
  assert.equal(send(actor, 'witness', request).lease, null)
  assert.equal(send(other, 'witness', { action: 'claim' }).lease, null)
  assert.equal(send(other, 'witness', { ...request, processors: ['min'] }).lease, null)
  const { lease } = send(other, 'witness', request)
  assert.deepEqual(lease.builtin, steps[0]!.builtin)
  assert.equal(lease.task, a.first)
  for (const k of [
    'output',
    'artifact',
    'result',
    'verdict',
    'expected',
    'run',
    'summary',
    'suite',
    'output_digest',
  ])
    assert.equal(k in lease, false)
  const copy = send(other, 'witness.read', { view: 'assignment', session: lease.session })
  assert.deepEqual(copy, lease)
  const doc = send(other, 'witness.read', { view: 'note', session: lease.session, id: lease.notes[0][0] })
  const output = JSON.parse(doc.body).reduce((s: number, r: Row) => s + r.value, 0)
  const done = send(other, 'witness', {
    action: 'submit',
    method: 'Independent reducer v1',
    session: lease.session,
    artifact: { output },
    usage: { tokens: 0, cents: 0 },
  })
  assert.equal(done.outcome, 'matched')
  assert.equal(run(a.id).state, 'complete')
})

test('alarms reconcile sums to approved fields and stop a mismatched partition without model usage', () => {
  const { send, owner, project, note, spec, edit, start, save, engine, run, db } = setup()
  edit({ builtinsPerDay: 32, humanReview: false })
  const good = note('{"confirmed":42,"rows":[{"value":40},{"value":2}]}')
  const different = note('{"confirmed":41,"rows":[{"value":40},{"value":2}]}')
  const unknown = note('{"requested":42,"rows":[{"value":40},{"value":2}]}')
  const rubric = {
    id: 'settle',
    name: 'Reconcile',
    threshold: 10,
    version: 1,
    criteria: [
      {
        id: 'total',
        name: 'Approved sum',
        description: 'Require an exact sum.',
        gate: true,
        weight: 1,
        check: { type: 'matches_input', source: 'output', pointer: '', from: 'note', at: '/confirmed' },
      },
      {
        id: 'ledger',
        name: 'Ledger',
        description: 'Check the rows.',
        gate: false,
        weight: 9,
        check: { type: 'contains', source: 'note', value: '"rows"' },
      },
    ],
  }
  send(owner, 'suite.publish', {
    project,
    expected: 0,
    slug: 'settle',
    name: 'Reconciliation',
    cases: [{ key: 'sum', must: true, grader: { kind: 'agent_core', rubric } }],
  })
  const partition = (ref: string, n: Row) =>
    spec(ref, [n.id], {
      suite: 'settle',
      builtin: { v: 1, kind: 'sum', input: 'sources', path: '/rows', field: '/value' },
    })
  const def = save({
    steps: [
      partition('good', good),
      partition('wrong', different),
      partition('unknown', unknown),
      spec('join', [], {
        suite: 'total',
        requires: ['good', 'wrong', 'unknown'],
        builtin: { v: 1, kind: 'sum', input: 'results' },
      }),
    ],
  })
  const occurrence = start(def)
  engine.maintain(base + 6000)
  const actual = run(occurrence.id)
  const [pass, failed, held, join] = actual.items
  assert.deepEqual({ ...actual.usage }, { tokens: 0, cents: 0 })
  assert.equal(pass.state, 'accepted')
  assert.equal(failed.state, 'blocked')
  assert.notEqual(held.state, 'accepted')
  assert.equal(join.sessions, 0)
  const outcomes = db.query('SELECT id FROM runs').map((row) => send(owner, 'run', { id: row.id }))
  assert.equal(outcomes.length, 3)
  for (const item of outcomes) {
    assert.equal(item.artifact.output, 42)
    assert.equal(item.requirement.agent, builtinActor)
    assert.equal(item.requirement.processor.rule.kind, 'sum')
    const assessment = item.evidence[0].assessment
    if (item.task === pass.id) {
      assert.equal(item.verdict, 'pass')
      assert.equal(assessment.score, 100)
    } else if (item.task === failed.id) {
      assert.equal(item.verdict, 'fail')
      assert.equal(assessment.score, 90)
      assert.deepEqual(assessment.failed_gates, ['total'])
    } else {
      assert.equal(item.task, held.id)
      assert.equal(item.verdict, 'hold')
      assert.equal(assessment.problem, 'field_missing')
    }
  }
  const counts = windowFacts(db, base)
  assert.deepEqual([counts.passed, counts.failed, counts.held], [1, 1, 1])
  engine.maintain(base + 12000)
  assert.equal(db.query('SELECT COUNT(*) n FROM runs')[0]!.n, 3)
  assert.equal(run(occurrence.id).items[3].sessions, 0)
})
