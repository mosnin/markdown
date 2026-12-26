import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './database'
import { Problem, type Row } from '../src/model'

const code = (key: string) => (e: unknown) => e instanceof Problem && e.code === key

test('trace picks one shortest path, preserves a complete frontier and moves from a source into work', () => {
  const { task, owner, worker, send, project, suite } = fixture()
  suite()
  const note = send(owner, 'note.save', {
    project,
    title: 'Unique shared input',
    body: 'Do not transfer the source.',
    expected: 0,
  }).id
  const a = task({ title: 'A unique title', notes: [note], suite: 'quality' }),
    b = task({ requires: [a] }),
    c = task({ requires: [a] }),
    d = task({ requires: [b, c] }),
    e = task({ requires: [b, d] })
  const trace = (kind: string, id: string, opts: Row = {}) =>
    send(worker, 'graph.trace', { project, root: { kind, id }, ...opts })
  const graph = trace('task', e)
  assert.deepEqual([graph.direction, graph.stop, graph.next], ['upstream', 'complete', null])
  const find = (id: string) => graph.items.find((i: Row) => i.id === id)
  assert.equal(graph.items.length, 5)
  assert.equal(find(a).hop, 2)
  assert.equal(graph.items[find(a).via].id, b)
  assert.equal(graph.items[find(c).via].id, d)
  assert.equal(graph.items[find(c).via].hop, 1)
  assert.equal(find(e).unmet, 2)
  assert.ok(!/unique|transfer/i.test(JSON.stringify(graph)))
  const change = trace('note', note, { titles: true })
  assert.deepEqual(
    [change.root.version, change.items[0].title, change.items[0].hop, change.items.length],
    [1, 'A unique title', 1, 5],
  )
  assert.equal(change.items.find((i: Row) => i.id === e).hop, 3)
  assert.equal(change.direction, 'downstream')
  assert.equal(trace('suite', 'quality').root.digest.length, 64)
  assert.equal(trace('task', a).stop, 'complete')
  assert.throws(() => trace('note', note, { direction: 'upstream' }), code('invalid_input'))
  const partial = trace('task', a, { direction: 'downstream', limit: 2 })
  assert.equal(partial.stop, 'limit')
  assert.deepEqual(structuredClone(partial.next), { hop: 1, after: { from: a, to: [b, c].sort()[0] } })
  const more = send(worker, 'graph.links', {
    project,
    at: partial.cursor,
    from: { kind: 'tasks', ids: [a] },
    after: partial.next.after,
    direction: 'downstream',
  })
  assert.deepEqual(structuredClone(more.links), [{ from: a, to: [b, c].sort()[1] }])
  assert.equal(more.items[0].id, more.links[0].to)
  assert.deepEqual(trace('task', d, { depth: 1 }).next, { hop: 2 })
  assert.equal(trace('task', d, { depth: 1 }).stop, 'depth')
  assert.equal(trace('task', b, { limit: 2, depth: 1 }).stop, 'complete')
  assert.deepEqual(trace('task', b, { limit: 1 }).next, { hop: 1 })
  assert.equal(trace('task', e, { direction: 'downstream', limit: 1 }).stop, 'complete')
})

test('project cursors fence across edits and distinguish current links from a historical decision', () => {
  const { task, leases, submit, send, project, worker, owner, reviewer, suite } = fixture()
  suite()
  const input = { project, title: 'Source', body: 'Before' }
  const note = send(owner, 'note.save', { ...input, expected: 0 })
  const a = task({ notes: [note.id], suite: 'quality' }),
    b = task({ requires: [a] })
  const result = submit(leases(a)[0])
  send(reviewer, 'work.review', {
    task: a,
    expected: result.version,
    run: result.run,
    decision: 'accept',
    reason: 'Reviewed',
  })
  const root = { kind: 'run', id: result.run },
    opts = { project, root, direction: 'downstream' }
  const before = send(worker, 'graph.trace', opts)
  assert.equal(before.root.binding, 'selected')
  assert.deepEqual(
    [before.items[0].run, before.items[0].grade, before.items[0].state, before.items[0].latest],
    [result.run, 'pass', 'accepted', 1],
  )
  assert.equal(before.items[1].id, b)
  const lease = leases(b)[0]
  const at = send(worker, 'graph.trace', opts).cursor
  send(worker, 'work.step', {
    action: 'checkpoint',
    session: lease.session,
    task: b,
    progress: 'Still processing',
    next: 'Reinspect',
  })
  assert.equal(send(worker, 'graph.trace', { ...opts, at }).cursor, at)
  send(owner, 'note.save', { ...input, id: note.id, expected: 1, body: 'After' })
  assert.throws(() => send(worker, 'graph.trace', { ...opts, at }), code('snapshot_changed'))
  assert.throws(
    () =>
      send(worker, 'graph.links', {
        project,
        at,
        direction: 'downstream',
        from: { kind: 'tasks', ids: [a] },
      }),
    code('snapshot_changed'),
  )
  const after = send(worker, 'graph.trace', opts)
  assert.equal(after.root.binding, 'historical')
  assert.equal(after.items[0].run, undefined)
  assert.equal(after.items[1].unmet, 1)
  assert.equal(
    send(worker, 'graph.trace', { project, root: { kind: 'note', id: note.id } }).root.version,
    2,
  )
})

test('a private note or different project cannot anchor a trace or a page, including a mixed frontier', () => {
  const { send, project, owner, worker, task } = fixture()
  const other = send(owner, 'project.create', { name: 'Elsewhere', goal: 'Do not include' }).id
  const hidden = send(owner, 'work.plan', {
    project: other,
    tasks: [{ title: 'Elsewhere', acceptance: 'Unrelated' }],
  }).tasks[0].id
  const a = task()
  const cursor = send(worker, 'graph.trace', { project, root: { kind: 'task', id: a } }).cursor
  const links = (from: Row, opts: Row = {}) =>
    send(worker, 'graph.links', { project, at: cursor, direction: 'downstream', from, ...opts })
  for (const p of [undefined, other]) {
    const id = send(owner, 'note.save', {
      ...(p ? { project: p } : {}),
      title: 'Private',
      body: 'Private',
      expected: 0,
    }).id
    const root = { kind: 'note', id }
    for (const who of [owner, worker])
      assert.throws(() => send(who, 'graph.trace', { project, root }), code('not_found'))
    assert.throws(() => links(root), code('not_found'))
  }
  for (const p of [project, other])
    assert.throws(
      () => send(worker, 'graph.trace', { project: p, root: { kind: 'task', id: hidden } }),
      code('not_found'),
    )
  assert.throws(() => links({ kind: 'tasks', ids: [a, hidden] }), code('not_found'))
  assert.throws(
    () => links({ kind: 'tasks', ids: [a] }, { after: { from: hidden, to: a } }),
    code('invalid_cursor'),
  )
  assert.throws(() => links({ kind: 'tasks', ids: [a, a] }), code('not_found'))
  assert.throws(() => links({ kind: 'tasks', ids: [a] }, { at: undefined }), code('invalid_input'))
  assert.throws(
    () => send({ ...worker, permissions: [] }, 'graph.trace', { project, root: { kind: 'task', id: a } }),
    code('scope_required'),
  )
})

test('5,000 dependents use a bounded indexed lookup, then keyset pages reach the exact set once', () => {
  const { task, owner, worker, send, project, db, suite } = fixture()
  suite()
  const note = send(owner, 'note.save', { project, title: 'Index', body: 'Input', expected: 0 }).id
  const hub = task()
  const plan = { title: 'Work', acceptance: 'Checked', requires: [hub], suite: 'quality', notes: [note] }
  const ids: string[] = []
  for (let n = 0; n < 50; n++)
    ids.push(
      ...send(owner, 'work.plan', { project, tasks: Array(100).fill(plan) }).tasks.map((t: Row) => t.id),
    )
  ids.sort()
  const direction = 'downstream'
  const statements = db.statements,
    reads = db.reads
  const p = send(worker, 'graph.trace', { project, root: { kind: 'task', id: hub }, direction, limit: 8 })
  assert.equal(p.stop, 'limit')
  assert.deepEqual(
    p.items.slice(1).map((r: Row) => r.id),
    ids.slice(0, 7),
  )
  assert.ok(db.statements - statements < 12 && db.reads - reads < 32)
  for (const from of [
    { kind: 'tasks', ids: [hub] },
    { kind: 'note', id: note },
    { kind: 'suite', id: 'quality' },
  ]) {
    let after: Row | undefined
    const actual: string[] = []
    do {
      const page = send(worker, 'graph.links', {
        project,
        at: p.cursor,
        from,
        direction,
        limit: 193,
        after,
      })
      after = page.next
      actual.push(...page.items.map((r: Row) => r.id))
    } while (after)
    assert.deepEqual(actual, ids)
  }
})

test('metadata cursor skips the last task, carries no text and requires its original snapshot', () => {
  const { send, owner, project, worker, task } = fixture()
  const note = send(owner, 'note.save', {
    project,
    expected: 0,
    title: 'Not in projection',
    body: 'Private',
  })
  const a = task({ title: 'Not in projection', notes: [note.id] }),
    b = task({ requires: [a] }),
    c = task()
  const opts = { project, projection: true, limit: 1 }
  const first = send(worker, 'graph', opts)
  assert.deepEqual(Object.keys(first.items[0]).sort(), ['id', 'priority', 'state', 'unmet', 'version'])
  assert.equal(first.next, a)
  assert.equal(first.inputs[0].version, 1)
  const at = first.cursor
  const second = send(worker, 'graph', { ...opts, at, after: a })
  assert.equal(second.items[0].id, b)
  assert.equal(second.edges[0].requires, a)
  assert.equal(second.next, b)
  const last = send(worker, 'graph', { ...opts, at, after: b })
  assert.equal(last.items[0].id, c)
  assert.equal(last.next, null)
  assert.throws(() => send(worker, 'graph', { ...opts, after: a }), code('invalid_cursor'))
  assert.throws(() => send(worker, 'graph', { ...opts, at, after: a, offset: 1 }), code('invalid_cursor'))
  task()
  assert.throws(() => send(worker, 'graph', { ...opts, at, after: a }), code('snapshot_changed'))
})

test('a dense frontier preserves every edge when task indexes repeat across packed continuations', () => {
  const { project, worker, send, task, db } = fixture()
  const ids = Array.from({ length: 24 }, () => task())
  const next = Array.from({ length: 85 }, () => task({ requires: ids }))
  const at = send(worker, 'graph.trace', { project, root: { kind: 'task', id: ids[0] } }).cursor
  const opts = {
    project,
    at,
    direction: 'downstream',
    from: { kind: 'tasks', ids },
    packed: true,
    limit: 1024,
  }
  const seen: string[] = []
  let after: Row | undefined
  do {
    const part = send(worker, 'graph.links', { ...opts, after })
    assert.equal(part.packed, 1)
    for (const [i, j] of part.links) seen.push(ids[i] + '/' + part.items[j][0])
    after = part.next
  } while (after)
  assert.deepEqual(seen, ids.flatMap((id) => next.map((n) => id + '/' + n)).sort())
  assert.throws(() => send(worker, 'graph.links', { ...opts, titles: true }), code('invalid_input'))
  const steps = db.statements
  const result = send(worker, 'graph.trace', {
    project,
    root: { kind: 'task', id: next[0] },
    limit: 25,
    depth: 1,
  })
  assert.equal(result.stop, 'complete')
  assert.equal(result.items.length, 25)
  assert.ok(db.statements - steps < 12)
})
