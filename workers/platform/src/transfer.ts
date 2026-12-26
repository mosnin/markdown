import { z } from 'zod'
import {
  packFormat,
  chunkBytes,
  chunkRows,
  maxRows,
  maxBytes,
  stable,
  type PackageRow,
  type Header,
} from '../shared/package'
import { layerLimit } from '../shared/library'
import type { Context } from './context'
import {
  check,
  canonical,
  digest,
  id,
  clock,
  parse,
  version,
  title,
  description,
  newId,
  json,
  type Row,
} from './model'
import { libraryTick, folderInfo, edgeInfo } from './library'
import { revisionSchema, typeSpec, revisionText } from './library-content'
import { projectCreate } from './planning'

const header = z.strictObject({
  format: z.literal(packFormat),
  name: title,
  scope: z.enum(['project', 'box', 'native']),
  created: clock,
  count: z.number().int().min(1).max(maxRows),
})
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const attrs = z.strictObject({
  tags: z.array(z.string().max(100)).max(64),
  summary: z.string().max(4000).optional(),
  description: z.string().max(4000).optional(),
  language: z.string().max(128).optional(),
  origin: z.string().max(80).optional(),
  reusable: z.boolean().optional(),
  guide: z.boolean().optional(),
})
const record = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('folder'), id, parent: id.nullable(), ...folderInfo.shape }),
  z.strictObject({
    kind: z.literal('source'),
    id,
    ...revisionSchema.shape,
    attributes: attrs.optional(),
    type: typeSpec.optional(),
    version,
    digest: hash,
  }),
  z.strictObject({ kind: z.literal('link'), target: id, parent: id }),
  z.strictObject({ kind: z.literal('relation'), source: id, target: id, ...edgeInfo }),
])
const position = z.number().int().min(0).safe()
const actions = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('export'), project: id, box: id.optional() }),
  z.strictObject({ action: z.literal('start'), header, name: title, goal: description, sha256: hash }),
  z.strictObject({
    action: z.literal('stage'),
    id,
    step: position,
    page: z.array(record).min(1).max(chunkRows),
  }),
  z.strictObject({ action: z.literal('import'), id, sha256: hash, confirm: z.literal('new_project') }),
  z.strictObject({ action: z.literal('close'), id }),
])
const transferLifetime = 1800000
function openTransfer(c: Context, key: string) {
  const t = c.must('SELECT * FROM library_transfers WHERE id=? AND actor=?', key, c.actor.actor)
  check(
    t.expires > c.now,
    409,
    'transfer_expired',
    'Start the transfer again. Temporary transfers expire in 30 minutes.',
  )
  return t
}
export function expireTransfers(c: Context) {
  c.query(
    'DELETE FROM library_transfers WHERE id IN (SELECT id FROM library_transfers WHERE expires<=? ORDER BY expires LIMIT 2)',
    c.now,
  )
}
function checkRoom(c: Context) {
  expireTransfers(c)
  check(
    c.must('SELECT count(*) n FROM library_transfers WHERE expires>?', c.now).n < 16 &&
      c.must('SELECT count(*) n FROM library_transfers WHERE actor=? AND expires>?', c.actor.actor, c.now)
        .n < 4,
    429,
    'transfer_busy',
    'Finish a transfer or let the temporary copies expire before starting another.',
  )
}
const maxRecord = maxRows + 1
function prepare(c: Context, project: string, box?: string) {
  checkRoom(c)
  const p = c.project(project)
  const scope = box
    ? c.must("SELECT * FROM library_folders WHERE project=? AND id=? AND parent=''", project, box)
    : p
  check(
    !c.one("SELECT 1 FROM search_scan WHERE kind='note'"),
    409,
    'index_busy',
    'Wait for source indexing before making a copy.',
  )
  const key = newId('pack'),
    expires = c.now + transferLifetime
  c.query(
    `INSERT INTO library_transfers(id,actor,mode,project,version,header,expires) VALUES(?,?,'export',?,?,'{}',?)`,
    key,
    c.actor.actor,
    project,
    libraryTick(c, project),
    expires,
  )
  // A frozen list of identifiers and a generation check. Never duplicate an
  // entire text corpus into staging just to let a browser download it.
  if (box) {
    c.query(
      `WITH RECURSIVE tree(id) AS (
     SELECT ? UNION ALL SELECT f.id FROM library_folders f JOIN tree ON f.parent=tree.id WHERE f.project=? LIMIT ?
    ) INSERT INTO library_selection(batch,kind,target) SELECT ?,'folder',id FROM tree`,
      box,
      project,
      maxRecord,
      key,
    )
    c.query(
      `INSERT INTO library_selection(batch,kind,target)
    SELECT ?,'link',r.id FROM library_selection s JOIN library_refs r ON r.parent=s.target AND r.project=?
    WHERE s.batch=? AND s.kind='folder' LIMIT ?`,
      key,
      project,
      key,
      maxRecord,
    )
    c.query(
      `INSERT OR IGNORE INTO library_selection(batch,kind,target)
    SELECT ?,'source',r.target FROM library_selection s JOIN library_refs r ON r.id=s.target AND r.project=?
    WHERE s.batch=? AND s.kind='link' LIMIT ?`,
      key,
      project,
      key,
      maxRecord,
    )
  } else {
    c.query(
      "INSERT INTO library_selection(batch,kind,target) SELECT ?,'folder',id FROM library_folders WHERE project=? LIMIT ?",
      key,
      project,
      maxRecord,
    )
    c.query(
      "INSERT INTO library_selection(batch,kind,target) SELECT ?,'link',id FROM library_refs WHERE project=? LIMIT ?",
      key,
      project,
      maxRecord,
    )
    c.query(
      `INSERT INTO library_selection(batch,kind,target) SELECT ?,'source',ref FROM search_docs
     WHERE project=? AND kind IN ('note','file','agent','skill') LIMIT ?`,
      key,
      project,
      maxRecord,
    )
  }
  c.query(
    `INSERT INTO library_selection(batch,kind,target) SELECT ?,'relation',e.id FROM library_relations e
   JOIN library_selection a ON a.target=e.source AND a.batch=? AND a.kind='source'
   JOIN library_selection b ON b.target=e.target AND b.batch=? AND b.kind='source'
   WHERE e.project=? LIMIT ?`,
    key,
    key,
    key,
    project,
    maxRecord,
  )
  const count = c.must('SELECT count(*) n FROM library_selection WHERE batch=?', key).n
  check(count > 0, 409, 'empty_library', 'Add a box or project source first.')
  check(
    count <= maxRows,
    413,
    'library_too_large',
    'Choose a box with at most 10,000 sources, folders and links together.',
  )
  const value: Header = {
    format: packFormat,
    name: scope.name,
    scope: box ? 'box' : 'project',
    created: c.now,
    count,
  }
  c.query('UPDATE library_transfers SET header=? WHERE id=?', json(value), key)
  c.event('library.export', key, project, { scope: value.scope, count, box: box ?? null })
  return { id: key, expires, header: value }
}
export function packagePage(c: Context, input: unknown) {
  c.requireManager()
  const a = parse(z.strictObject({ id, after: position.default(0) }), input)
  const t = openTransfer(c, a.id)
  check(
    t.mode === 'export' && libraryTick(c, t.project) === t.version,
    409,
    'source_changed',
    'The library changed. Start the export again to include one consistent version.',
  )
  c.project(t.project)
  const rows = c.query(
    `SELECT position,kind,target FROM library_selection WHERE batch=? AND position>? ORDER BY position LIMIT ?`,
    a.id,
    a.after,
    chunkRows + 1,
  )
  // Using the selected keyset bounds bytes before the response is assembled.
  const page: PackageRow[] = []
  let after = a.after,
    bytes = 2
  // Look up each type by primary key. A page can have 100 lightweight
  // references but we keep at most 24 full source texts in each group.
  const get = (kind: string, keys: string[]) => {
    const select =
      kind === 'folder'
        ? 'SELECT f.id,f.parent,f.name,f.description FROM json_each(?) j CROSS JOIN library_folders f ON f.id=j.value WHERE f.project=?'
        : kind === 'link'
          ? 'SELECT l.id,l.parent,l.target FROM json_each(?) j CROSS JOIN library_refs l ON l.id=j.value WHERE l.project=?'
          : kind === 'relation'
            ? 'SELECT r.id,r.source,r.target,r.relation,r.comment FROM json_each(?) j CROSS JOIN library_relations r ON r.id=j.value WHERE r.project=?'
            : `SELECT n.id,n.title,n.body,n.source,n.version,n.digest,a.details,t.kind category,t.format,t.filename,t.agent_type
    FROM json_each(?) j CROSS JOIN notes n ON n.id=j.value AND n.version=(SELECT max(version) FROM notes WHERE id=j.value)
    LEFT JOIN library_types t ON n.id=t.note LEFT JOIN library_attributes a ON a.note=n.id
    WHERE n.project=?`
    return new Map(c.query(select, json(keys), t.project).map((r) => [r.id, r]))
  }
  read: for (let start = 0; start < Math.min(rows.length, chunkRows);) {
    const kind = rows[start]!.kind,
      cap = kind === 'source' ? 24 : chunkRows
    let end = start + 1
    while (end < Math.min(rows.length, chunkRows, start + cap) && rows[end]!.kind === kind) end++
    const chunk = rows.slice(start, end)
    start = end
    const data = get(
      kind,
      chunk.map((r) => r.target),
    )
    for (const selected of chunk) {
      const r = data.get(selected.target)
      check(r, 409, 'source_changed', 'Start the export again.')
      let line: PackageRow
      if (kind === 'folder')
        line = { kind, id: r.id, name: r.name, description: r.description, parent: r.parent || null }
      else if (kind === 'source')
        line = {
          kind,
          id: r.id,
          title: r.title,
          body: r.body,
          version: r.version,
          digest: r.digest,
          ...(r.source ? { source: r.source } : {}),
          ...(r.details ? { attributes: JSON.parse(r.details) } : {}),
          ...(r.category
            ? {
                type: {
                  kind: r.category,
                  format: r.format,
                  filename: r.filename,
                  ...(r.agent_type ? { agentType: r.agent_type } : {}),
                },
              }
            : {}),
        }
      else if (kind === 'link') line = { kind, target: r.target, parent: r.parent }
      else line = { kind, source: r.source, target: r.target, relation: r.relation, comment: r.comment }
      const size = Buffer.byteLength(json(line)) + 1
      if (bytes + size > chunkBytes) break read
      bytes += size
      page.push(line)
      after = selected.position
    }
  }
  check(page.length || !rows.length, 413, 'source_too_large', 'A source is too large for this transfer.')
  return { page, hash: digest(stable(page)), after: rows.length > page.length ? after : null }
}

const sequence = (previous: string, page: unknown) => digest(previous + ':' + digest(stable(page)))
const mismatch = 'The records do not match the package. Get a clean copy.'
const ancestryError = 'Every folder and relationship must resolve inside this package.'
function restore(c: Context, t: Row) {
  const h = JSON.parse(t.header) as Header
  const ids = new Map<string, string>(),
    folders = new Map<string, Row>(),
    sources = new Set<string>()
  const refs: Row[] = [],
    edges: Row[] = []
  const names = new Set<string>()
  const page = (i: number) =>
    JSON.parse(
      c.must('SELECT data FROM library_pages WHERE batch=? AND step=?', t.id, i).data,
    ) as PackageRow[]
  let chain = digest(stable(h)),
    count = 0
  // Validate all identities and the complete structural graph before creating
  // the new project. Leave text on disk between pages, even for large files.
  for (let i = 0; i < t.step; i++) {
    const records = page(i)
    chain = sequence(chain, records)
    count += records.length
    for (const r of records) {
      if (r.kind === 'link') {
        refs.push(r)
        continue
      }
      if (r.kind === 'relation') {
        edges.push(r)
        continue
      }
      check(!ids.has(r.id), 400, 'duplicate_object', 'The same object is defined twice in the package.')
      if (r.kind === 'folder') {
        const k = json([r.parent, r.name.toLowerCase()])
        check(!names.has(k), 409, 'name_taken', 'Two sibling folders share the same name.')
        names.add(k)
        ids.set(r.id, newId(r.parent ? 'fld' : 'box'))
        folders.set(r.id, r)
      } else {
        ids.set(r.id, newId('note'))
        sources.add(r.id)
      }
    }
  }
  check(count === h.count && chain === t.want, 409, 'checksum_mismatch', mismatch)
  for (const f of folders.values()) {
    let current = f,
      depth = 1
    while (current.parent) {
      const parent = folders.get(current.parent)
      check(parent, 400, 'broken_reference', ancestryError)
      check(++depth <= layerLimit, 400, 'folder_loop', 'Check for a loop or more than eight folder levels.')
      current = parent
    }
  }
  const pairs = new Set<string>()
  for (const r of refs) {
    const k = json([r.parent, r.target])
    check(
      folders.has(r.parent) && sources.has(r.target) && !pairs.has(k),
      400,
      'broken_reference',
      ancestryError,
    )
    pairs.add(k)
  }
  for (const r of edges) {
    const k = json([r.source, r.target, r.relation])
    check(
      sources.has(r.source) && sources.has(r.target) && r.source !== r.target && !pairs.has(k),
      400,
      'broken_reference',
      ancestryError,
    )
    pairs.add(k)
  }
  const p = projectCreate(c, { name: t.name, goal: t.goal })
  const user = c.actor.actor,
    now = c.now
  const batch = (rows: unknown[], sql: string) => {
    for (let n = 0; n < rows.length; n += 50) c.query(sql, json(rows.slice(n, n + 50)))
  }
  batch(
    Array.from(folders.values(), (f) => [
      ids.get(f.id),
      p.id,
      f.parent ? ids.get(f.parent) : '',
      f.name,
      f.description,
      user,
      now,
    ]),
    `INSERT INTO library_folders
 SELECT value->>0,value->>1,value->>2,value->>3,value->>4,1,value->>5,value->>6,value->>6 FROM json_each(?)`,
  )
  for (let i = 0; i < t.step; i++) {
    const rows = page(i).filter((r) => r.kind === 'source')
    const typed = rows.filter((r) => r.type)
    batch(
      typed.map((r) => [
        ids.get(r.id),
        p.id,
        r.type.kind,
        r.type.format,
        r.type.filename,
        r.type.agentType ?? null,
      ]),
      `INSERT INTO library_types(note,project,kind,format,filename,agent_type)
   SELECT value->>0,value->>1,value->>2,value->>3,value->>4,value->>5 FROM json_each(?)`,
    )
    batch(
      rows.map((r) => [ids.get(r.id), p.id, user, r.title, r.body, r.digest, r.source ?? null, now]),
      `INSERT INTO notes
   SELECT value->>0,1,value->>1,value->>2,value->>3,value->>4,value->>5,value->>6,value->>2,value->>7 FROM json_each(?)`,
    )
    batch(
      rows.filter((r) => r.attributes).map((r) => [ids.get(r.id), json(r.attributes)]),
      `INSERT INTO library_attributes(note,details) SELECT value->>0,value->>1 FROM json_each(?)`,
    )
  }
  batch(
    refs.map((r) => [newId('ref'), p.id, ids.get(r.parent), ids.get(r.target), user, now]),
    `INSERT INTO library_refs
 SELECT value->>0,value->>1,value->>2,value->>3,1,value->>4,value->>5,value->>5 FROM json_each(?)`,
  )
  batch(
    edges.map((r) => [
      newId('rel'),
      p.id,
      ids.get(r.source),
      ids.get(r.target),
      r.relation,
      r.comment,
      user,
      now,
    ]),
    `INSERT INTO library_relations
 SELECT value->>0,value->>1,value->>2,value->>3,value->>4,value->>5,value->>6,value->>7 FROM json_each(?)`,
  )
  const summary = {
    project: p.id,
    folders: folders.size,
    sources: sources.size,
    links: refs.length,
    relations: edges.length,
    sha256: chain,
  }
  c.query('DELETE FROM library_transfers WHERE id=?', t.id)
  c.event('library.import', p.id, p.id, summary)
  return summary
}
export function transfer(c: Context, input: unknown) {
  c.requireManager()
  const a = parse(actions, input)
  if (a.action === 'export') return prepare(c, a.project, a.box)
  if (a.action === 'start') {
    checkRoom(c)
    const key = newId('pack'),
      expires = c.now + transferLifetime
    c.query(
      `INSERT INTO library_transfers(id,actor,mode,header,expires,name,goal,want,chain) VALUES(?,?,'import',?,?,?,?,?,?)`,
      key,
      c.actor.actor,
      json(a.header),
      expires,
      a.name,
      a.goal,
      a.sha256,
      digest(stable(a.header)),
    )
    c.event('library.staged', key, null, { count: a.header.count, expires }, c.actor.actor)
    return { id: key, expires, step: 0 }
  }
  const t = openTransfer(c, a.id)
  if (a.action === 'close') {
    c.query('DELETE FROM library_transfers WHERE id=?', a.id)
    return { closed: true }
  }
  check(t.mode === 'import', 400, 'wrong_transfer', 'Choose an import session.')
  const h = JSON.parse(t.header) as Header
  if (a.action === 'stage') {
    c.expected(t.step, a.step)
    const data = json(a.page),
      size = Buffer.byteLength(data)
    const bytes = t.bytes + size,
      received = t.received + a.page.length
    check(
      size <= chunkBytes && bytes <= maxBytes && received <= h.count && t.step < 300,
      413,
      'package_limit',
      'Choose a smaller library or group rows into larger pages.',
    )
    for (const r of a.page) {
      if (r.kind !== 'source') continue
      if (r.type) revisionText(r.body, r.type)
      const actual = digest(canonical({ title: r.title, body: r.body, source: r.source ?? null }))
      check(actual === r.digest, 400, 'source_mismatch', mismatch)
    }
    const chain = sequence(t.chain, a.page)
    c.query('INSERT INTO library_pages VALUES(?,?,?)', t.id, t.step, data)
    c.query(
      'UPDATE library_transfers SET received=?,bytes=?,chain=?,step=step+1 WHERE id=?',
      received,
      bytes,
      chain,
      t.id,
    )
    return { id: t.id, received, bytes, step: t.step + 1, chain }
  }
  check(
    t.received === h.count && t.want === a.sha256 && t.chain === a.sha256,
    409,
    'checksum_mismatch',
    mismatch,
  )
  return restore(c, t)
}
