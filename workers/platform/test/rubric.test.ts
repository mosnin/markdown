import test from 'node:test'
import { strict as assert } from 'node:assert'
import { fixture } from './database'
import {
  coreEncode,
  rubricInputs,
  scorePacket,
  buildGradePacket,
  validateRubric,
  type Criterion,
  type Rubric,
} from '../shared/rubric'

const criterion = (id: string, check: Criterion['check'], weight = 1, gate = true): Criterion => ({
  id,
  name: id,
  description: 'Check ' + id,
  weight,
  gate,
  check,
})
const compare = (id: string, from = 'note', at = '/approved') =>
  criterion(id, {
    type: 'matches_input',
    source: 'output',
    pointer: '/total',
    from,
    at,
  })
const advisory = criterion('style', { type: 'semantic', evidence_kind: 'output' }, 10, false)
const marker = criterion('release', { type: 'contains', source: 'output', value: 'Release' })
const sample = (criteria: Criterion[] = [compare('total')], threshold = 100): Rubric => ({
  id: 'delivery',
  name: 'Delivery',
  version: 1,
  threshold,
  criteria,
})
const grader = (rubric = sample()) => ({ kind: 'agent_core', rubric })
function projectFixture() {
  const f = fixture()
  const { send, owner, worker, project, task, leases, submit } = f
  const note = (body: string, id?: string, expected = 0) =>
    send(owner, 'note.save', { project, ...(id ? { id } : {}), title: 'Reviewed', body, expected })
      .id as string
  const publish = (rubric = sample(), expected = 0) =>
    send(owner, 'suite.publish', {
      project,
      slug: 'delivery',
      name: 'Delivery',
      expected,
      cases: [{ key: 'check', grader: grader(rubric) }],
    })
  const review = (notes: string[], output: unknown, requires: string[] = []) => {
    const id = task({ suite: 'delivery', notes, requires })
    const lease = leases(id)[0]
    const r = submit(lease, output)
    const record = send(worker, 'run', { id: r.run })
    return { id, record, r, e: record.evidence[0], result: record.evidence[0].assessment }
  }
  return { ...f, note, publish, review }
}
test('a required check binds the actual output and the exact note and predecessor versions', () => {
  const { note, task, leases, submit, project, review, reviewer, owner, worker, send, publish } =
    projectFixture()
  const input = note('{"approved":42,"internal":"fixture-body-only"}')
  const parent = task()
  const pending = submit(leases(parent)[0], { value: 42 })
  send(reviewer, 'work.review', {
    task: parent,
    expected: pending.version,
    run: pending.run,
    decision: 'accept',
    reason: 'Read the original.',
  })
  const rubric = sample(
    [
      compare('file'),
      compare('parent', 'result:' + parent, '/value'),
      criterion('inspected', { type: 'exists', source: 'note' }, 80, false),
      criterion(
        'valid',
        { type: 'json_equals', source: 'result:' + parent, pointer: '/value', value: 42 },
        18,
        false,
      ),
    ],
    50,
  )
  const release = publish(rubric)
  const failed = review([input], { total: 43 }, [parent])
  assert.equal(failed.result.score, 98)
  assert.deepEqual(failed.result.failed_gates, ['file', 'parent'])
  assert.equal(failed.r.state, 'blocked')
  assert.equal(failed.r.verdict, 'fail')
  const ok = review([input], { total: 42 }, [parent])
  assert.equal(ok.r.verdict, 'pass')
  assert.equal(ok.r.state, 'review')
  assert.equal(ok.result.score, 100)
  assert.match(ok.result.packet_sha256, /^[0-9a-f]{64}$/)
  assert.equal(ok.record.suite_digest, release.digest)
  assert.equal(ok.record.inputs.prerequisites[0].result, pending.run)
  assert.ok(!JSON.stringify(ok.record).includes('fixture-body-only'))
  assert.ok(!JSON.stringify(failed.e).includes('fixture-body-only'))
  assert.equal(
    send(reviewer, 'work.review', {
      task: ok.id,
      expected: ok.r.version,
      run: ok.r.run,
      decision: 'accept',
      reason: 'I repeated it.',
    }).state,
    'accepted',
  )
  assert.equal(send(worker, 'proof', { id: ok.r.run }).accepted, true)
  note('{"approved":43}', input, 1)
  assert.equal(send(worker, 'proof', { id: ok.r.run }).current, false)
  assert.deepEqual(send(owner, 'run', { id: ok.r.run }).evidence[0], ok.e)
  const corrected = review([input], { total: 43 }, [parent])
  assert.deepEqual(corrected.result.failed_gates, ['parent'])
  assert.notEqual(corrected.result.rubric_sha256, ok.result.rubric_sha256)
  const attempted = send(worker, 'verify', {
    project,
    urn: 'urn:admetos:poggle:task:' + ok.id,
    suite: 'delivery',
    output: { total: 42 },
  })
  assert.equal(attempted.verdict, 'hold')
  assert.equal(attempted.evidence[0].assessment.problem, 'assignment_required')
})
test('a missing source, a private note or an ambiguous reference cannot decide the outcome', () => {
  const { send, note, publish, review, owner } = projectFixture()
  const a = note('{"approved":42}')
  const b = note('{"approved":42}')
  const privateKey = send(owner, 'note.save', {
    expected: 0,
    title: 'Private',
    body: 'never in a project',
  }).id
  publish()
  for (const notes of [[], [a, b]]) {
    const x = review(notes, { total: 42 })
    assert.equal(x.r.verdict, 'hold')
    assert.equal(x.result.problem, 'input_ambiguous')
  }
  publish(sample([compare('fixed', 'note:' + privateKey)]), 1)
  assert.equal(review([a], { total: 42 }).result.problem, 'input_missing')
  publish(sample([compare('fixed', 'note:' + b)]), 2)
  assert.equal(review([a], { total: 42 }).result.problem, 'input_missing')
  assert.equal(review([a, b], { total: 42 }).result.verdict, 'pass')
  publish(sample([compare('fixed', 'note:' + a), compare('twice')]), 3)
  assert.equal(review([a], { total: 42 }).result.problem, 'input_repeated')
  assert.throws(
    () =>
      rubricInputs(sample([compare('x', 'result')]), {
        notes: [],
        prerequisites: [{ id: 'tsk_example', state: 'review', result: 'run_example' }],
      }),
    { code: 'not_accepted' },
  )
})
test('incomplete, ambiguous or oversized evidence holds even at a low threshold', () => {
  const { note, publish, review } = projectFixture()
  publish(sample([compare('value')], 1))
  for (const [raw, expected] of [
    ['{}', 'field_missing'],
    ['{"approved":2,"approved":42}', 'unsupported_document'],
    ['{"approved":9007199254740993}', 'unsupported_document'],
    ['{"approved":1e0}', 'unsupported_document'],
    ['{"approved":"' + 'x'.repeat(3100) + '"}', 'comparison_too_large'],
    ['{"approved":42,"padding":"' + 'b'.repeat(24001) + '"}', 'evidence_size'],
  ]) {
    const row = review([note(raw!)], { total: 42 })
    assert.equal(row.result.problem, expected)
    assert.equal(row.r.state, 'blocked')
    assert.equal(row.r.verdict, 'hold')
  }
  const a = note('{"approved":42}')
  for (const data of ['{"total":42,"total":41}', { total: 0.15 }, 'a'.repeat(20001)]) {
    assert.equal(review([a], data).r.verdict, 'hold')
  }
  assert.equal(review([a], {}).r.verdict, 'fail')
  assert.equal(review([a], { total: '42' }).r.verdict, 'fail')
})
test('a per-case answer cannot mask the submitted value and a rejection keeps the current lease', () => {
  const { publish, send, project, worker, task, leases, submit } = projectFixture()
  publish(sample([marker]))
  const t = task({ suite: 'delivery' })
  const lease = leases(t)[0]
  assert.throws(
    () =>
      send(worker, 'work.step', {
        session: lease.session,
        task: t,
        progress: 'Ready',
        action: 'submit',
        artifact: { output: 'missing', outputs: { check: 'Release' } },
      }),
    { code: 'multiple_outputs' },
  )
  assert.equal(submit(lease, 'Release').verdict, 'pass')
  assert.throws(
    () =>
      send(worker, 'verify', {
        project,
        suite: 'delivery',
        urn: 'urn:admetos:poggle:task:' + t,
        outputs: { check: 'Release' },
      }),
    { code: 'multiple_outputs' },
  )
})
test('subjective checks hold for independent judgment and never raise a failed gate', () => {
  const { publish, review } = projectFixture()
  publish(sample([marker, advisory], 1))
  const open = review([], 'Release')
  assert.equal(open.r.verdict, 'hold')
  assert.equal(open.result.verdict, 'review')
  assert.equal(open.result.criteria[1].status, 'unverified')
  assert.equal(open.result.score, null)
  assert.equal(review([], 'Draft').r.verdict, 'fail')
})
test('Unicode offsets, canonical key order, exact pointer escaping, fractional scores and flat citations', () => {
  const score = (output: unknown, r: Rubric) => scorePacket(buildGradePacket(r, { run: 'r1', output }, []))
  assert.equal(coreEncode({ '𐀀': true, '\ue000': false }), '{"\ue000":false,"𐀀":true}')
  const raw = 'Line 1 🧭\nRelease 🎲'
  const c = score(raw, sample([marker])).criteria[0]
  assert.deepEqual(c, { id: 'release', status: 'pass', source: 'output', line: 2, start: 9, end: 16 })
  const check = criterion('nested', {
    type: 'json_equals',
    source: 'output',
    pointer: '/a~1b/~0/0',
    value: false,
  })
  const data = { 'a/b': { '~': [false] } }
  assert.equal(score(data, sample([check])).verdict, 'pass')
  assert.equal(score({ 'a/b': { '~': [0] } }, sample([check])).verdict, 'fail')
  const failed = criterion('absent', { type: 'contains', source: 'output', value: 'draft' }, 15, false)
  const exact = score(raw, sample([marker, failed], 6))
  assert.equal(exact.score, 6.3)
  assert.equal(exact.verdict, 'pass')
  const rounding = score(
    raw,
    sample(
      [
        { ...marker, weight: 100 },
        { ...failed, weight: 1 },
      ],
      100,
    ),
  )
  assert.equal(rounding.verdict, 'fail')
  assert.equal(rounding.score, 99)
})

test('published checks require a bounded owner-authored rubric and a mandatory output condition', () => {
  const { owner, worker, project, send } = projectFixture()
  const errors = [
    { ...sample(), extra: 1 },
    { ...sample(), threshold: 0 },
    { ...sample(), id: 'COUNT' },
    sample([marker, marker]),
    sample([]),
    sample([advisory]),
    sample([{ ...marker, gate: false }]),
    sample([{ ...marker, weight: 101 }]),
    sample([{ ...marker, weight: 1.1 }]),
    sample([{ ...marker, gate: 0 as any }]),
    sample([compare('value', 'output')]),
    sample([compare('value', 'note', '/bad~x')]),
    sample([compare('value', 'file:1')]),
    sample([compare('value', 'note:')]),
    sample([marker, ...Array.from({ length: 9 }, (_, i) => compare('v' + i, 'note:id' + i))]),
    sample([{ ...marker, check: { ...marker.check, extra: 1 } as any }]),
    sample([criterion('text', { type: 'contains', source: 'output', value: '\u0085' })]),
    sample([
      criterion('large', { type: 'json_equals', source: 'output', pointer: '', value: 'a'.repeat(3001) }),
    ]),
    sample([criterion('float', { type: 'json_equals', source: 'output', pointer: '', value: 3.14 })]),
    sample([{ ...marker, description: 'bad\ud800' }]),
  ]
  for (const r of errors) assert.throws(() => validateRubric(r))
  const params = {
    project,
    expected: 0,
    name: 'Quality',
    slug: 'quality',
    cases: [{ key: 'test', grader: grader() }],
  }
  assert.throws(() => send(worker, 'suite.publish', params), { code: 'human_required' })
  assert.throws(
    () =>
      send(owner, 'suite.publish', {
        ...params,
        cases: [...params.cases, { key: 'again', grader: grader() }],
      }),
    { code: 'rubric_limit' },
  )
  assert.throws(
    () =>
      send(owner, 'suite.publish', { ...params, cases: [{ key: 'test', must: false, grader: grader() }] }),
    { code: 'required_check' },
  )
  assert.throws(
    () =>
      send(owner, 'suite.publish', {
        ...params,
        cases: [{ key: 'test', grader: { ...grader(), evidence: [] } }],
      }),
    { code: 'invalid_input' },
  )
  assert.equal(send(owner, 'suite.publish', params).version, 1)
})
