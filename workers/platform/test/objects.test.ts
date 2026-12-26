import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, agent } from './database'
import { Problem, type Row } from '../src/model'
import { manifest } from '../src/mcp'

test('Admetos projections return scoped record addresses and paginated links without private text', () => {
  const { db, owner, worker, project, send, task, leases, submit } = fixture()
  const source = 'urn:admetos:operate:task:active_1'
  const make = (kind: string, id: string) => 'urn:admetos:poggle:' + kind + ':' + id
  const read = (urn: string, offset = 0) => send(worker, 'object', { urn, offset })
  const policy = send(owner, 'note.save', {
    title: 'Runbook',
    body: 'Unpublished excerpt',
    project,
    expected: 0,
    source,
  })
  const privateNote = send(owner, 'note.save', { title: 'Private', body: 'Not exposed', expected: 0 })
  const item = read(make('note', policy.id))
  assert.deepEqual(item.data.object, { is: 'document', title: 'Runbook' })
  assert.equal(JSON.stringify(item).includes('Unpublished excerpt'), false)
  assert.equal(item.data.links[0].urn, source)
  const notFound = (fn: () => unknown) =>
    assert.throws(fn, (e: unknown) => e instanceof Problem && e.status === 404)
  for (const actor of [worker, owner])
    notFound(() => send(actor, 'object', { urn: make('note', privateNote.id) }))
  const refs = Array.from({ length: 24 }, () => task())
  const main = task({ requires: refs, notes: [policy.id], source })
  const first = read(make('task', main))
  assert.equal(first.data.links.length, 20)
  const more = read(first.subject, first.next)
  assert.equal(more.next, null)
  assert.equal(new Set([...first.data.links, ...more.data.links].map((x) => x.urn)).size, 27)
  assert.equal(more.data.links.at(-1).urn, make('note', policy.id))
  const other = agent('other', send(owner, 'project.create', { name: 'Other', goal: 'Scoped' }).id)
  notFound(() => send(other, 'object', { urn: first.subject }))
  notFound(() => read(source))
  const report = submit(leases(refs[0])[0])
  const held = read(make('run', report.run))
  assert.equal(held.status, 'hold')
  assert.equal(held.data.object, undefined)
  assert.equal(held.data.links[1].urn, make('task', refs[0]!))
  const edit = send(owner, 'change.propose', {
    project,
    title: 'Fix',
    reason: 'Clarification',
    changes: [{ note: policy.id, base: 1, body: 'Additional detail.' }],
  })
  const proposal = read(make('proposal', edit.id))
  assert.equal(proposal.data.object.state, 'open')
  assert.equal(proposal.url, 'https://poggle.admetos.si/app/change/' + edit.id)
  assert.equal(read(make('project', project)).data.object.state, 'active')
  assert.equal(manifest.objects.length, 5)
  assert.ok(
    manifest.objects.every(
      (x: Row) => x.url.startsWith('https://poggle.admetos.si/app/') && x.url.includes('{id}'),
    ),
  )
  assert.deepEqual(db.query('PRAGMA foreign_key_check'), [])
})
