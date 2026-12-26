import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { fixture, LocalDB } from './database'
import { Engine } from '../src/engine'
import type { Row, Atom } from '../src/model'

function plan(db: LocalDB, sql: string, ...args: Atom[]) {
  return db
    .query('EXPLAIN QUERY PLAN ' + sql, ...args)
    .map((r) => r.detail as string)
    .join('\n')
}

test('inserting current work never scans history to resolve a child reference', () => {
  const { db, task, owner, leases, submit, suite, send } = fixture()
  suite()
  const id = task({ suite: 'quality' })
  const [lease] = leases(id)
  const key = 'historical-submission'
  const { run } = submit(lease, 'verified', key)
  // Upgrade the populated store twice. Keep the original response and
  // exercise the FK with existing evidence, not just an empty schema.
  const indexes = [
    'request_delivery',
    'effect_task',
    'reproduction_task',
    'checkpoints_session',
    'library_parent',
  ]
  for (const i of indexes) db.query('DROP INDEX ' + i)
  assert.match(plan(db, 'INSERT INTO requests DEFAULT VALUES'), /SCAN deliveries/)
  new Engine(db, owner.org)
  new Engine(db, owner.org)
  for (const name of [
    'tasks',
    'sessions',
    'requests',
    'library_folders',
    'events',
    'runs',
    'workflow_runs',
    'notes',
  ]) {
    const result = plan(db, 'INSERT INTO ' + name + ' DEFAULT VALUES')
    assert.doesNotMatch(result, /\bSCAN\b/, name + '\n' + result)
  }
  assert.match(plan(db, 'INSERT INTO requests DEFAULT VALUES'), /request_delivery/)
  assert.equal(submit(lease, 'verified', key).run, run)
  assert.equal(send(owner, 'task', { id }).result, run)
  assert.deepEqual(db.query('PRAGMA foreign_key_check'), [])
})

test('revisions and pinned inputs drive lookups from the bounded task set', () => {
  const { db, task, owner, project, leases, send } = fixture()
  const add = (title: string) => send(owner, 'note.save', { project, title, body: title, expected: 0 })
  const a = add('First'),
    b = add('Second')
  const n = send(owner, 'note.save', { id: b.id, project, title: 'Revised', body: 'Changed', expected: 1 })
  const calls: string[] = []
  const query = db.query.bind(db)
  db.query = <T extends Row>(s: string, ...args: Atom[]) => {
    if (
      s.includes('FROM inputs i') ||
      s.includes('FROM json_each(?) j WHERE EXISTS (SELECT 1 FROM notes')
    ) {
      calls.push(
        query('EXPLAIN QUERY PLAN ' + s, ...args)
          .map((r) => r.detail)
          .join('\n'),
      )
    }
    return query<T>(s, ...args)
  }
  const id = task({ notes: [b.id, a.id, b.id] })
  const [r] = leases(id)
  const current = send(owner, 'task', { id })
  assert.deepEqual(
    r.notes.map((x: unknown[]) => x.slice(0, 2)),
    [
      [a.id, 1],
      [n.id, 2],
    ].sort(),
  )
  assert.equal(current.labels.notes[n.id], 'Revised')
  assert.ok(calls.length >= 3)
  for (const p of calls) {
    assert.doesNotMatch(p, /scoped_notes|USE TEMP B-TREE|SCAN (notes|i |n )/)
    assert.match(p, /SEARCH n .*id=\?/)
  }
})
