import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, agent } from './database'
import { Problem, digest, type Row } from '../src/model'

const fails = (s: string) => (e: unknown) => e instanceof Problem && e.code === s

function sample() {
  const f = fixture()
  const { send, owner, project, worker } = f
  const create = (name: string, parent?: string) =>
    send(owner, 'library.folder', { project, action: 'create', name, ...(parent ? { parent } : {}) })
  const list = (more: Row = {}) => send(worker, 'library', { project, ...more })
  const link = (parent: string, target: string) =>
    send(owner, 'library.link', { project, action: 'add', parent, target })
  const a = create('Operator guides')
  const b = create('Development')
  const c = create('Runbooks', a.id)
  const type = { kind: 'skill', format: 'markdown', filename: 'SKILL.md' }
  const body = '\n  # Validate 🌒\r\n\r\nUse the approved validator.  \r\n'
  const r = { project, title: 'Inspect receipts', body, type, parent: c.id }
  const x = send(owner, 'library.create', r, 'create-a-skill')
  return { ...f, create, list, link, a, b, c, type, body, r, x }
}

test('boxes separate structure from revision identity and permission. Refs move and detach without touching shared text', () => {
  const { send, owner, reviewer, worker, project, a, b, c, link, list, x, r, create } = sample()
  assert.equal(send(owner, 'library.create', r, 'create-a-skill').id, x.id)
  assert.equal(list().folders.length, 2)
  assert.equal(list().items.length, 0)
  assert.equal(list({ view: 'skill' }).items[0].id, x.id)
  assert.equal(list({ view: 'all', q: 'skill.md' }).items[0].kind, 'skill')
  assert.equal(list({ view: 'folders' }).items.length, 0)
  assert.equal(list({ folder: c.id }).trail[0].id, a.id)
  assert.equal(list({ folder: c.id }).items[0].title, r.title)
  assert.throws(() => create('development'), fails('name_taken'))
  assert.throws(() => link(c.id, x.id), fails('already_linked'))
  const added = link(b.id, x.id)
  assert.equal(send(worker, 'note', { id: x.id }).locations.length, 2)
  const toMove = { project, id: added.id, action: 'move', expected: 1, parent: a.id }
  assert.throws(() => send(reviewer, 'library.link', toMove), fails('owner_required'))
  const moved = send(owner, 'library.link', toMove)
  assert.equal(moved.version, 2)
  assert.throws(() => send(owner, 'library.link', toMove), fails('conflict'))
  assert.equal(list({ folder: a.id }).items[0].id, x.id)
  for (const parent of [c, a]) {
    const ref = list({ folder: parent.id }).items[0]
    send(owner, 'library.link', { project, action: 'remove', id: ref.link, expected: ref.placement })
  }
  assert.equal(list({ view: 'unfiled' }).items.length, 1)
  assert.equal(send(worker, 'note', { id: x.id }).version, 1)
  assert.equal(send(worker, 'note', { id: x.id }).locations.length, 0)
  const old = send(owner, 'note.save', {
    title: 'Legacy source',
    body: 'Project text',
    expected: 0,
    project,
  })
  link(a.id, old.id)
  assert.equal(list({ folder: a.id }).items[0].kind, 'note')
  assert.equal(list({ limit: 1 }).nextFolder, 1)
  assert.equal(list({ folderOffset: 1, limit: 1 }).folders[0].name, 'Operator guides')
  assert.equal(list({ view: 'all', limit: 1, offset: 1 }).items[0].id, x.id)
})
test('tree operations reject missing parents, cycles, excessive depth and changes outside the project', () => {
  const { send, owner, reviewer, worker, project, create, c, b, x, link } = sample()
  const sub = create('Child', c.id)
  const edit = { project, action: 'update', id: c.id, name: 'Checks', expected: 1 }
  const remove = { project, action: 'remove', id: c.id, expected: 1 }
  assert.throws(() => send(owner, 'library.folder', { ...edit, parent: sub.id }), fails('folder_loop'))
  assert.throws(() => send(owner, 'library.folder', remove), fails('not_empty'))
  assert.throws(() => send(reviewer, 'library.folder', edit), fails('owner_required'))
  const other = send(owner, 'project.create', { name: 'Another', goal: 'Isolation' })
  const foreign = send(owner, 'library.folder', { project: other.id, name: 'Foreign', action: 'create' })
  const secret = send(owner, 'note.save', { title: 'Private', body: 'Private', expected: 0 })
  assert.throws(() => link(c.id, secret.id), fails('not_found'))
  assert.throws(() => link(foreign.id, x.id), fails('not_found'))
  assert.throws(() => send(owner, 'library.folder', { ...edit, parent: foreign.id }), fails('not_found'))
  assert.throws(() => send(worker, 'library', { project: other.id }), fails('not_found'))
  assert.throws(() => send(agent('external', other.id), 'source', { id: x.id }), fails('not_found'))
  assert.throws(() => send(worker, 'library.folder', remove), fails('human_required'))
  assert.throws(() => send(worker, 'source', { id: secret.id }), fails('not_found'))
  let low = b
  for (let i = 0; i < 8; i++) low = create('L' + i, low.id)
  assert.throws(() => create('Lower', low.id), fails('folder_depth'))
  assert.throws(() => send(owner, 'library.folder', { ...edit, parent: low.id }), fails('folder_depth'))
  send(owner, 'library.folder', { ...remove, id: sub.id })
  send(owner, 'library.folder', { ...edit, parent: b.id })
  assert.equal(send(owner, 'library', { project, folder: c.id }).folder.name, 'Checks')
})
test('typed sources preserve bytes across UTF-16 windows, JSON edits and search, and stay outside the model', () => {
  const { send, project, worker, owner, body, r, x, list } = sample()
  const source = (start: number) => send(worker, 'source', { id: x.id, version: 1, start, limit: 3 })
  let start = 0,
    text = ''
  do {
    const part = source(start)
    assert.equal(part.contentHash, digest(body))
    assert.equal(part.digest, x.digest)
    assert.doesNotMatch(part.body, /[\ud800-\udfff]/u)
    assert.equal(part.bytes, Buffer.byteLength(body))
    text += part.body
    start = part.next
  } while (start !== null)
  assert.equal(text, body)
  assert.throws(() => source(body.indexOf('🌒') + 1), fails('invalid_offset'))
  assert.equal(send(worker, 'search', { project, q: 'validator' }).items[0].kind, 'skill')
  assert.equal(send(worker, 'search', { project, kind: 'note', q: 'validator' }).items.length, 0)
  send(owner, 'search.configure', { project, expected: 0, enabled: true, consent: true, max: 100 })
  assert.equal(send(owner, 'search.status', { project }).notes, 0)
  const file = { kind: 'file', format: 'json', filename: 'manifest.json' }
  const f = send(owner, 'library.create', { ...r, title: 'Config', type: file, body: '  {"name":"one"}\n' })
  const profile = send(owner, 'library.create', {
    ...r,
    type: { kind: 'agent', format: 'yaml', filename: 'probe.yaml', agentType: 'research' },
  })
  assert.equal(send(worker, 'source', { id: profile.id }).agentType, 'research')
  assert.equal(list({ view: 'agent' }).items.length, 1)
  assert.equal(send(owner, 'search.status', { project }).notes, 0)
  assert.equal(send(worker, 'notes', { project }).items[0].kind, 'agent')
  assert.throws(
    () => send(owner, 'library.create', { ...r, type: { ...file, filename: '../unexpected' } }),
    fails('invalid_input'),
  )
  assert.throws(() => send(owner, 'library.create', { ...r, type: file, body: '[' }), fails('invalid_json'))
  assert.throws(
    () => send(owner, 'note.save', { project, id: f.id, expected: 1, title: 'New', body: '[#]' }),
    fails('invalid_json'),
  )
  const next = '  {"number":42}\r\n\r\n'
  send(owner, 'note.save', { project, id: f.id, expected: 1, title: 'New', body: next })
  assert.equal(send(worker, 'source', { id: f.id, version: 2 }).body, next)
  assert.equal(send(worker, 'source', { id: f.id, version: 1 }).body, '  {"name":"one"}\n')
  assert.equal(list({ view: 'file' }).items[0].title, 'New')
})

test('a published source edit preserves whitespace, invalidates work and changes every link. Undo is a fresh reviewed revision', () => {
  const { send, project, owner, reviewer, worker, leases, task, x, r, body, b, c, link, list } = sample()
  const writer = agent('writer', project)
  writer.permissions = ['read', 'propose']
  link(b.id, x.id)
  const job = task({ notes: [x.id] })
  const lease = leases(job)[0]
  assert.equal(lease.notes[0][2], x.digest)
  send(owner, 'change.rules', { project, expected: 0, values: { protected: true, allowAgents: true } })
  assert.throws(
    () => send(owner, 'note.save', { id: x.id, expected: 1, project, title: r.title, body: 'Revision' }),
    fails('review_required'),
  )
  const edits = [{ note: x.id, base: 1, edits: [{ find: 'validator', replace: 'checker' }] }]
  const proposed = send(writer, 'change.propose', {
    project,
    title: 'Update names',
    reason: 'Align with policy',
    changes: edits,
  })
  const accept = (proposal: Row) => {
    const act = (user: typeof owner, row: Row, action: string) =>
      send(user, 'change.decide', {
        id: row.id,
        expected: row.version,
        digest: row.digest,
        reason: 'Compared with the source.',
        action,
      })
    const approval = act(reviewer, proposal, 'approve')
    return act(owner, approval, 'promote')
  }
  const publication = accept(proposed)
  const current = send(worker, 'source', { id: x.id })
  assert.equal(current.version, 2)
  assert.equal(current.body, body.replace('validator', 'checker'))
  assert.equal(send(worker, 'source', { id: x.id, version: 1 }).body, body)
  assert.deepEqual(
    [b.id, c.id].map((folder) => list({ folder }).items[0].version),
    [2, 2],
  )
  assert.equal(send(owner, 'task', { id: job }).state, 'queued')
  const undo = send(owner, 'change.decide', {
    id: publication.id,
    expected: publication.version,
    digest: publication.digest,
    action: 'undo',
    reason: 'Use the previous terms.',
  })
  accept(undo)
  const original = send(worker, 'source', { id: x.id })
  assert.equal(original.body, body)
  assert.equal(original.version, 3)
  assert.equal(original.digest, x.digest)
})
