import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, base, person } from './database'
import { Problem, type Row } from '../src/model'
import {
  groupRows,
  seal,
  checkPackage,
  type LibraryPackage,
  type PackageRow,
  type Header,
} from '../shared/package'
const fails = (code: string) => (e: unknown) => e instanceof Problem && e.code === code
function example() {
  const f = fixture()
  const { send, owner, project } = f
  const write = (input: Row, k?: string) => send(owner, 'library.transfer', input, k)
  const folder = (name: string, parent?: string) =>
    send(owner, 'library.folder', { action: 'create', project, name, ...(parent ? { parent } : {}) }).id
  const a = folder('Launch'),
    b = folder('Checklists', a),
    c = folder('Team')
  const skill = send(owner, 'library.create', {
    project,
    parent: b,
    title: 'Review status',
    type: { kind: 'skill', filename: 'SKILL.md', format: 'markdown' },
    body: '   Read evidence 📦\r\n',
  })
  const detail = send(owner, 'library.create', {
    project,
    parent: b,
    title: 'Acceptance',
    type: { kind: 'file', filename: 'verdict.json', format: 'json' },
    body: '{"valid":true}\n',
  })
  const note = send(owner, 'note.save', {
    project,
    expected: 0,
    title: 'Unfiled',
    body: 'Outside this box',
  })
  send(owner, 'note.save', { expected: 0, title: 'Private', body: 'Not exportable' })
  send(owner, 'library.link', { project, parent: c, target: skill.id, action: 'add' })
  const edge = (source: string, target: string) =>
    send(owner, 'library.relate', {
      project,
      action: 'add',
      source,
      target,
      relation: 'explains',
      comment: 'Compare this edition.',
    })
  edge(skill.id, detail.id)
  edge(note.id, detail.id)
  const start = (pack: LibraryPackage) =>
    write({
      action: 'start',
      header: pack.header,
      sha256: pack.sha256,
      name: 'Imported',
      goal: 'Verify the restored sources.',
    }).id
  const stage = (key: string, pages: PackageRow[][]) =>
    pages.map((page, step) => write({ action: 'stage', id: key, step, page }))
  const finish = (id: string, pack: LibraryPackage, k?: string) =>
    write({ action: 'import', id, sha256: pack.sha256, confirm: 'new_project' }, k)
  const download = async (box?: string) => {
    const receipt = write({ action: 'export', project, ...(box ? { box } : {}) })
    const pages: PackageRow[][] = []
    let after = 0
    for (let n = 0; n < 200; n++) {
      const reply = send(owner, 'library.page', { id: receipt.id, after })
      pages.push(reply.page)
      if (reply.after === null) break
      assert(reply.after > after)
      after = reply.after
    }
    write({ action: 'close', id: receipt.id })
    return seal(receipt.header as Header, pages)
  }
  return { ...f, write, a, b, c, skill, detail, note, start, stage, finish, download }
}

test('a full library imports once under fresh IDs with exact bytes, topology and no private source or grants', async () => {
  const { owner, project, download, start, stage, finish, skill, detail, db, send } = example()
  const pack = await download()
  assert.equal(pack.header.count, 11)
  assert.doesNotMatch(JSON.stringify(pack), /Private|Not exportable|actor:|user:owner/)
  await checkPackage(pack)
  const id = start(pack)
  stage(id, pack.pages)
  assert.equal(db.query('SELECT count(*) n FROM projects')[0]!.n, 1)
  const r = finish(id, pack, 'one-restore')
  assert.deepEqual(finish(id, pack, 'one-restore'), r)
  assert.notEqual(r.project, project)
  assert.equal(r.links, 3)
  assert.equal(r.relations, 2)
  assert.equal(r.folders, 3)
  assert.equal(r.sources, 3)
  const target = r.project
  const items = send(owner, 'library', { project: target, view: 'all' }).items as Row[]
  const found = items.find((n) => n.kind === 'skill')!
  assert.notEqual(found.id, skill.id)
  assert.equal(found.digest, skill.digest)
  const s = send(owner, 'note', { id: found.id })
  assert.equal(s.locations.length, 2)
  assert.equal(s.body, '   Read evidence 📦\r\n')
  const linked = send(owner, 'related', { id: found.id }).items[0]
  assert.notEqual(linked.target, detail.id)
  assert.equal(linked.title, 'Acceptance')
  assert.equal(linked.direction, 'out')
  assert.equal(send(owner, 'library', { project: target }).items[0].title, 'Unfiled')
  assert.equal(send(owner, 'search.status', { project: target }).enabled, false)
  assert.equal(db.query('SELECT * FROM library_transfers').length, 0)
  assert.equal(db.query('SELECT * FROM library_pages').length, 0)
  assert.equal(db.query('SELECT * FROM library_selection').length, 0)
  assert.equal(db.query('SELECT * FROM library_types').length, 4)
  assert.doesNotMatch(JSON.stringify(db.query('SELECT response FROM requests')), /Read evidence/)
})
test('a box copy includes only reachable sources and internal relations. The cursor is live-authorized and expires.', async () => {
  const { owner, reviewer, worker, project, send, download, write, a, skill, db, engine, tick } = example()
  const pack = await download(a)
  assert.equal(pack.header.count, 7)
  assert.doesNotMatch(JSON.stringify(pack), /Outside this box|Team/)
  const { id } = write({ action: 'export', project })
  const other = { ...person('other'), role: 'admin' as const }
  assert.throws(() => send(other, 'library.page', { id }), fails('not_found'))
  assert.throws(() => send(reviewer, 'library.page', { id }), fails('manager_required'))
  assert.throws(() => send(worker, 'library.page', { id }), fails('manager_required'))
  assert.throws(
    () => send(reviewer, 'library.transfer', { project, action: 'export' }),
    fails('manager_required'),
  )
  send(owner, 'note.save', { project, id: skill.id, expected: 1, title: 'Edited', body: 'Next' })
  assert.throws(() => send(owner, 'library.page', { id }), fails('source_changed'))
  tick(2000000)
  assert.throws(() => send(owner, 'library.page', { id }), fails('transfer_expired'))
  engine.maintain(base + 2000000)
  assert.equal(db.query('SELECT * FROM library_selection').length, 0)
})
test('no partially staged, modified, broken or cyclic archive can publish data into a project', async () => {
  const { start, stage, finish, download, db, write } = example()
  const pack = await download()
  const rows = pack.pages.flat()
  for (const name of [null, {}, ' ', 'a'.repeat(181)]) {
    await assert.rejects(
      checkPackage({ ...pack, header: { ...pack.header, name } } as LibraryPackage),
      /supported Poggle/,
    )
  }
  for (const row of [null, { kind: 'source', body: [], title: 'test' }, { kind: 'folder', name: {} }]) {
    await assert.rejects(checkPackage({ ...pack, pages: [[row]] } as LibraryPackage), /invalid type/)
  }
  const bad = structuredClone(pack)
  bad.pages[0]!.find((r) => r.kind === 'source')!.body = '{}'
  await assert.rejects(checkPackage(bad))
  const key = start(bad)
  assert.throws(() => stage(key, bad.pages), fails('source_mismatch'))
  assert.throws(() => finish(key, bad), fails('checksum_mismatch'))
  write({ action: 'close', id: key })
  for (const code of ['folder_loop', 'duplicate_object', 'broken_reference']) {
    const modified = structuredClone(rows)
    if (code === 'folder_loop') {
      const node = modified.find((r) => r.kind === 'folder')!
      node.parent = node.id
    } else if (code === 'duplicate_object') modified.push(modified.find((r) => r.kind === 'folder')!)
    else modified.find((r) => r.kind === 'link')!.target = 'note_unknown'
    const next = await seal({ ...pack.header, count: modified.length }, groupRows(modified))
    const id = start(next)
    stage(id, next.pages)
    assert.throws(() => finish(id, next), fails(code))
    write({ action: 'close', id })
    assert.equal(db.query('SELECT count(*) n FROM projects')[0]!.n, 1)
  }
})

test('native 1.0 activates only current source text and preserves metadata, file names, box guide and object links', async () => {
  const { nativePackage } = await import('../shared/native-package')
  const old = {
    version: '1.0',
    workspace: { id: 'native', slug: 'old', name: 'Operations' },
    exported_at: '2026-10-10T00:00:00Z',
    boxes: [{ id: 'bx1', name: 'Launch', status: 'active', guide_note_id: 'n1' }],
    folders: [
      { id: 'fd1', box_id: 'bx1', name: 'Leaf', parent_folder_id: 'fd2', status: 'active' },
      { id: 'fd2', box_id: 'bx1', name: 'Parent', status: 'active' },
    ],
    notes: [
      {
        id: 'n1',
        title: 'Read me',
        markdown_content: 'Current release.',
        box_id: 'bx1',
        folder_id: null,
        status: 'active',
        tags: ['release'],
        summary: 'Check release',
      },
      { id: 'n9', title: 'Do not share', markdown_content: 'Draft copy.', status: 'draft' },
    ],
    files: [
      {
        id: 'f1',
        name: 'Review',
        box_id: 'bx1',
        folder_id: 'fd1',
        status: 'active',
        path_cache: 'path/check.ts',
        source_content: ' // file\n',
        canonical_format: 'typescript',
      },
      { id: 'f2', name: 'Image', status: 'active', canonical_format: 'binary', source_content: 'raw' },
    ],
    agents: [
      {
        id: 'a1',
        name: 'Analyst',
        source_content: 'Use the report.',
        agent_type: 'analysis',
        status: 'active',
        canonical_format: 'markdown',
      },
    ],
    skills: [],
    object_links: [{ source_object_id: 'n1', target_object_id: 'f1', relationship_type: 'depends_on' }],
    note_links: [{ source_note_id: 'n1', target_note_id: 'n9', relationship_type: 'explains' }],
  }
  const { pack, inactive, linksSkipped, unsupported } = await nativePackage(old)
  assert.deepEqual([inactive, linksSkipped, unsupported], [1, 1, 1])
  assert.doesNotMatch(JSON.stringify(pack), /Draft copy/)
  const { start, stage, finish, send, owner } = example()
  const id = start(pack)
  stage(id, pack.pages)
  const copy = finish(id, pack)
  const read = (view: string) => send(owner, 'library', { project: copy.project, view }).items[0]
  assert.equal(read('file').filename, 'check.ts')
  assert.equal(read('agent').title, 'Analyst')
  const note = send(owner, 'note', { id: read('note').id })
  assert.equal(note.attributes.guide, true)
  assert.equal(note.attributes.summary, 'Check release')
  assert.equal(note.attributes.tags[0], 'release')
  assert.equal(send(owner, 'related', { id: note.id }).items[0].target, read('file').id)
  assert.deepEqual(
    send(owner, 'library', {
      project: copy.project,
      folder: send(owner, 'note', { id: read('file').id }).locations[0].id,
    }).trail.map((r: Row) => r.name),
    ['Launch', 'Parent', 'Leaf'],
  )
})
