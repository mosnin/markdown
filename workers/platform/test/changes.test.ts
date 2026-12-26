import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture, person, agent } from './database'
import { Problem, type Principal, type Row } from '../src/model'
const denies = (f: () => unknown, code: string) =>
  assert.throws(f, (err: unknown) => err instanceof Problem && err.code === code)
function group() {
  const f = fixture(),
    { owner, project, send } = f
  const a = send(owner, 'note.save', {
    project,
    expected: 0,
    title: 'Policy',
    body: 'One run at midnight.',
  })
  const b = send(owner, 'note.save', { project, expected: 0, title: 'Playbook', body: 'Wait at midnight.' })
  const bot = agent('proposal', project)
  bot.permissions = ['read', 'propose']
  const draft = {
    project,
    title: 'Move checks to noon',
    reason: 'Operators are online.',
    changes: [a, b].map((n) => ({ note: n.id, base: 1, edits: [{ find: 'midnight', replace: 'noon' }] })),
  }
  const decide = (actor: Principal, row: Row, action: string, key?: string) =>
    send(
      actor,
      'change.decide',
      { id: row.id, expected: row.version, digest: row.digest, action, reason: 'Compared the two notes.' },
      key,
    )
  const rule = (values: Row = {}, expected = 0) =>
    send(owner, 'change.rules', {
      project,
      expected,
      values: { protected: true, allowAgents: true, ...values },
    })
  return { ...f, a, b, draft, bot, decide, rule }
}
test('an explicitly authorized agent can stage a multi-note edit. Peers must separately approve the exact candidate', () => {
  const { project, a, b, draft, bot, worker, owner, reviewer, rule, decide, send, task, leases } = group()
  denies(() => send(bot, 'change.propose', draft), 'proposals_off')
  rule({ approvals: 2 })
  denies(() => send(worker, 'change.propose', draft), 'scope_required')
  denies(
    () => send(bot, 'note.save', { project, id: a.id, expected: 1, title: 'Move', body: 'Changed' }),
    'human_required',
  )
  denies(
    () => send(owner, 'note.save', { project, id: a.id, expected: 1, title: 'Move', body: 'Changed' }),
    'review_required',
  )
  const target = task({ notes: [a.id, b.id] }),
    dependent = task({ requires: [target] }),
    unrelated = task()
  const first = leases(target)[0]
  const result = send(bot, 'change.propose', draft, 'single.write')
  assert.equal(result.count, 2)
  assert.equal(send(owner, 'note', { id: a.id }).pending, 1)
  assert.deepEqual(send(bot, 'change.propose', draft, 'single.write'), result)
  assert.equal(send(bot, 'changes', { state: 'pending' }).items.length, 1)
  const detail = send(bot, 'change', { id: result.id, note: a.id })
  assert.equal(detail.preview.body, 'One run at noon.')
  assert.equal(detail.can.approve, false)
  assert.equal(send(bot, 'note', { id: a.id }).body, 'One run at midnight.')
  denies(() => decide(bot, result, 'approve'), 'human_required')
  denies(() => decide(owner, result, 'approve'), 'decision_denied')
  const firstReview = decide(reviewer, result, 'approve')
  assert.equal(firstReview.state, 'open')
  denies(() => decide(owner, firstReview, 'promote'), 'decision_denied')
  denies(() => decide(reviewer, firstReview, 'approve'), 'decision_denied')
  const inspector = person('inspector')
  denies(() => decide(inspector, result, 'approve'), 'conflict')
  denies(() => decide(inspector, { ...firstReview, digest: 'e'.repeat(64) }, 'approve'), 'proposal_changed')
  const approval = decide(inspector, firstReview, 'approve')
  assert.equal(approval.state, 'approved')
  denies(() => decide(inspector, approval, 'promote'), 'decision_denied')
  const promoted = decide(owner, approval, 'promote', 'promote.once')
  assert.deepEqual(decide(owner, approval, 'promote', 'promote.once'), promoted)
  assert.equal(promoted.affected, 2)
  assert.equal(send(owner, 'task', { id: target }).version, first.version + 1)
  assert.equal(send(owner, 'task', { id: dependent }).version, 2)
  assert.equal(send(owner, 'task', { id: unrelated }).version, 1)
  assert.equal(send(owner, 'note', { id: b.id }).version, 2)
  assert.equal(send(owner, 'note', { id: a.id }).pending, 0)
  denies(
    () => send(worker, 'work.step', { task: target, session: first.session, action: 'heartbeat' }),
    'lease_lost',
  )
  const inverse = decide(owner, promoted, 'undo')
  assert.equal(send(bot, 'note', { id: a.id }).version, 2)
  assert.equal(inverse.inverseOf, promoted.id)
  const back = decide(owner, decide(inspector, decide(reviewer, inverse, 'approve'), 'approve'), 'promote')
  assert.equal(back.state, 'promoted')
  assert.equal(send(owner, 'note', { id: a.id }).digest, a.digest)
  assert.equal(send(owner, 'note', { id: b.id }).version, 3)
  assert.equal(send(owner, 'change', { id: promoted.id }).state, 'undone')
  assert.equal(send(owner, 'note', { id: a.id, version: 2 }).body, 'One run at noon.')
  assert.equal(send(owner, 'change', { id: inverse.id, limit: 2 }).before, 3)
})
test('review gates run against the proposed bytes and pin the standard, project goal and rules', () => {
  for (const mode of ['grade', 'suite', 'rules', 'goal', 'head', 'win']) {
    const { owner, reviewer, bot, project, a, b, send, decide, rule, draft } = group()
    const suite = {
      project,
      slug: 'approved',
      name: 'Noon',
      cases: [{ key: 'time', grader: { kind: 'contains', expected: 'noon' } }],
    }
    send(owner, 'suite.publish', { ...suite, expected: 0 })
    rule({ suite: suite.slug, protected: false })
    if (mode === 'grade') draft.changes[1]!.edits[0]!.replace = 'dawn'
    const candidate = send(bot, 'change.propose', draft)
    assert.equal(candidate.checks.length, 2)
    assert.equal(candidate.checks[1].verdict, mode === 'grade' ? 'fail' : 'pass')
    if (mode === 'grade') {
      denies(() => decide(reviewer, candidate, 'approve'), 'stale_change')
      assert.equal(decide(reviewer, candidate, 'return').state, 'returned')
      continue
    }
    const approved = decide(reviewer, candidate, 'approve')
    if (mode === 'suite') send(owner, 'suite.publish', { ...suite, expected: 1 })
    if (mode === 'rules') rule({ suite: suite.slug, approvals: 2 }, 1)
    if (mode === 'goal')
      send(owner, 'project.edit', {
        id: project,
        name: 'Revised',
        goal: 'Changed',
        status: 'active',
        expected: 1,
        maxActive: 5,
        budgetCents: 0,
      })
    if (mode === 'head')
      send(owner, 'note.save', {
        id: b.id,
        project,
        title: 'Updated',
        body: 'Another change.',
        expected: 1,
      })
    if (mode === 'win') {
      const head = decide(owner, approved, 'promote')
      assert.equal(head.state, 'promoted')
      send(owner, 'note.save', { id: b.id, project, title: 'Updated', body: 'Later change.', expected: 2 })
      denies(() => decide(owner, head, 'undo'), 'decision_denied')
      continue
    }
    denies(() => decide(owner, approved, 'promote'), 'stale_change')
    assert.equal(send(owner, 'note', { id: a.id }).version, 1)
    const stale = send(owner, 'change', { id: candidate.id })
    assert.equal(stale.can.promote, false)
    assert.ok(stale.conflicts.length)
  }
})
test('proposals enforce exact patches, project scope, private boundaries, withdrawal and comments', () => {
  const { owner, reviewer, a, b, bot, project, rule, decide, send, draft } = group()
  const secret = send(owner, 'note.save', { expected: 0, title: 'Private', body: 'Secret midnight.' })
  const other = send(owner, 'project.create', { name: 'Other', goal: 'No access' })
  const remote = agent('remote', other.id)
  rule()
  const edit = (id: string, find: string) =>
    send(bot, 'change.propose', {
      ...draft,
      changes: [{ note: id, base: 1, edits: [{ find, replace: 'day' }] }],
    })
  denies(() => edit(secret.id, 'midnight'), 'not_found')
  denies(() => edit(a.id, 'i'), 'ambiguous_patch')
  denies(() => edit(b.id, 'missing'), 'ambiguous_patch')
  denies(
    () =>
      send(owner, 'change.propose', { ...draft, changes: [{ note: secret.id, base: 1, body: 'changed' }] }),
    'not_found',
  )
  denies(
    () => send(reviewer, 'change.rules', { project, expected: 1, values: { protected: false } }),
    'forbidden',
  )
  const result = edit(a.id, 'One')
  denies(() => send(remote, 'change', { id: result.id }), 'not_found')
  denies(() => send(remote, 'changes', { project }), 'not_found')
  assert.equal(send(remote, 'changes').items.length, 0)
  denies(() => send(bot, 'change', { id: result.id, note: b.id }), 'not_found')
  const comment = decide(reviewer, result, 'comment')
  assert.equal(comment.version, 2)
  const end = decide(owner, comment, 'withdraw')
  assert.equal(end.state, 'withdrawn')
  denies(() => decide(reviewer, end, 'approve'), 'decision_denied')
  assert.equal(send(owner, 'changes', { state: 'pending' }).items.length, 0)
  assert.equal(send(owner, 'note', { id: a.id }).version, 1)
})
