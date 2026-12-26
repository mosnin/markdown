import { z } from 'zod'
import { layerLimit } from '../shared/library'
import type { Context } from './context'
import { check, digest, id, newId, pageSize, parse, version, type Row } from './model'
import { insertRevision, revisionSchema, typeSpec } from './library-content'
import { noteFor } from './planning'

const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((s) => !['.', '..'].includes(s) && !/[/\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s))
const metadata = { name, description: z.string().trim().max(1000).default('') }
const folderEdit = z.discriminatedUnion('action', [
  z.strictObject({ project: id, action: z.literal('create'), parent: id.optional(), ...metadata }),
  z.strictObject({
    project: id,
    action: z.literal('update'),
    id,
    expected: version,
    ...metadata,
    parent: id.optional(),
  }),
  z.strictObject({ project: id, action: z.literal('remove'), id, expected: version }),
])
const refEdit = z.discriminatedUnion('action', [
  z.strictObject({ project: id, action: z.literal('add'), parent: id, target: id }),
  z.strictObject({ project: id, action: z.literal('move'), id, expected: version, parent: id }),
  z.strictObject({ project: id, action: z.literal('remove'), id, expected: version }),
])
export const folderInfo = z.strictObject(metadata)

function folder(c: Context, project: string, key: string) {
  return c.must('SELECT * FROM library_folders WHERE project=? AND id=?', project, key)
}
function ancestry(c: Context, project: string, key: string) {
  const trail: Row[] = []
  let next = key
  while (next) {
    check(trail.length < layerLimit, 409, 'folder_depth', 'Choose a shorter path.')
    const current = folder(c, project, next)
    trail.unshift(current)
    next = current.parent
  }
  return trail
}
const controls = (c: Context, p: Row, r: Row) =>
  c.human && (c.manager || p.author === c.actor.actor || r.author === c.actor.actor)

function checkPlacement(c: Context, p: string, parent: string, label: string, key = '') {
  check(
    !c.one(
      'SELECT 1 FROM library_folders WHERE project=? AND parent=? AND name=? COLLATE NOCASE AND id<>?',
      p,
      parent,
      label,
      key,
    ),
    409,
    'name_taken',
    'A folder or box with this name already exists here.',
  )
  const trail = ancestry(c, p, parent)
  check(!trail.some((f) => f.id === key), 409, 'folder_loop', 'A folder cannot contain itself.')
  let below = 0
  if (key)
    below = c.must(
      `WITH RECURSIVE tree(id,depth) AS (
   SELECT ?,0 UNION ALL SELECT f.id,tree.depth+1 FROM tree JOIN library_folders f ON f.parent=tree.id
    WHERE f.project=? AND tree.depth<?) SELECT max(depth) height FROM tree`,
      key,
      p,
      layerLimit,
    ).height
  check(
    trail.length + 1 + below <= layerLimit,
    409,
    'folder_depth',
    'Use at most eight folders inside a box.',
  )
}
export function insertFolder(c: Context, project: string, parent: string, fields: unknown) {
  const data = parse(folderInfo, fields)
  checkPlacement(c, project, parent, data.name)
  const key = newId(parent ? 'fld' : 'box')
  c.query(
    'INSERT INTO library_folders VALUES(?,?,?,?,?,1,?,?,?)',
    key,
    project,
    parent,
    data.name,
    data.description,
    c.actor.actor,
    c.now,
    c.now,
  )
  return { id: key, parent: parent || null, version: 1, kind: parent ? 'folder' : 'box' }
}
export function organize(c: Context, input: unknown) {
  c.requireHuman()
  const a = parse(folderEdit, input)
  const p = c.project(a.project, true)
  let value: Row
  if (a.action === 'create') {
    value = insertFolder(c, a.project, a.parent ?? '', { name: a.name, description: a.description })
  } else {
    const existing = folder(c, p.id, a.id)
    check(
      controls(c, p, existing),
      403,
      'owner_required',
      'Ask the creator, project owner or administrator.',
    )
    c.expected(existing.version, a.expected)
    const parent = a.action === 'update' ? (a.parent ?? existing.parent) : existing.parent
    if (a.action === 'update') {
      check(
        Boolean(parent) === Boolean(existing.parent),
        409,
        'invalid_parent',
        'Keep boxes at the root and folders inside a box.',
      )
      checkPlacement(c, p.id, parent, a.name, a.id)
      c.query(
        'UPDATE library_folders SET version=version+1,parent=?,name=?,description=?,updated=? WHERE id=?',
        parent,
        a.name,
        a.description,
        c.now,
        a.id,
      )
    } else {
      check(
        !c.one('SELECT 1 FROM library_folders WHERE project=? AND parent=? LIMIT 1', p.id, a.id) &&
          !c.one('SELECT 1 FROM library_refs WHERE project=? AND parent=? LIMIT 1', p.id, a.id),
        409,
        'not_empty',
        'Move the nested folders and remove the source links first.',
      )
      c.query('DELETE FROM library_folders WHERE id=?', a.id)
    }
    value = { id: a.id, version: a.expected + 1, kind: parent ? 'folder' : 'box', parent: parent || null }
  }
  c.event('library.folder.' + a.action, value.id, p.id, value)
  return value
}
export function addReference(c: Context, project: string, parent: string, target: string) {
  folder(c, project, parent)
  check(
    c.one('SELECT 1 FROM notes WHERE id=? AND project=? LIMIT 1', target, project),
    404,
    'not_found',
    'Choose a shared source from this project.',
  )
  check(
    !c.one('SELECT 1 FROM library_refs WHERE project=? AND parent=? AND target=?', project, parent, target),
    409,
    'already_linked',
    'The source is already in this location.',
  )
  const key = newId('ref')
  c.query(
    'INSERT INTO library_refs VALUES(?,?,?,?,1,?,?,?)',
    key,
    project,
    parent,
    target,
    c.actor.actor,
    c.now,
    c.now,
  )
  return { id: key, target, parent, version: 1 }
}
export function place(c: Context, input: unknown) {
  c.requireHuman()
  const a = parse(refEdit, input)
  const p = c.project(a.project, true)
  let value: Row
  if (a.action === 'add') {
    value = addReference(c, p.id, a.parent, a.target)
  } else {
    const row = c.must('SELECT * FROM library_refs WHERE id=? AND project=?', a.id, p.id)
    check(
      controls(c, p, row) || controls(c, p, folder(c, p.id, row.parent)),
      403,
      'owner_required',
      'Ask the creator, folder owner or project lead.',
    )
    c.expected(row.version, a.expected)
    const parent = a.action === 'move' ? a.parent : row.parent
    if (a.action === 'move') {
      folder(c, p.id, parent)
      check(
        !c.one(
          'SELECT 1 FROM library_refs WHERE project=? AND parent=? AND target=?',
          p.id,
          parent,
          row.target,
        ),
        409,
        'already_linked',
        'The source is already in this location.',
      )
      c.query(
        'UPDATE library_refs SET parent=?,updated=?,version=version+1 WHERE id=?',
        parent,
        c.now,
        a.id,
      )
    } else c.query('DELETE FROM library_refs WHERE id=?', a.id)
    value = { id: a.id, target: row.target, version: a.expected + 1, parent }
  }
  c.event('library.link.' + a.action, value.id, p.id, value)
  return value
}

export function createSource(c: Context, input: unknown) {
  c.requireHuman()
  const a = parse(
    z.strictObject({ project: id, parent: id.optional(), type: typeSpec, ...revisionSchema.shape }),
    input,
  )
  const p = c.project(a.project, true)
  const result = insertRevision(c, p.id, { title: a.title, body: a.body, source: a.source }, a.type)
  if (a.parent) addReference(c, p.id, a.parent, result.id)
  c.event('library.source', result.id, p.id, {
    kind: a.type.kind,
    format: a.type.format,
    version: 1,
    bytes: result.bytes,
    parent: a.parent ?? null,
  })
  return result
}
export function locations(c: Context, project: string, key: string) {
  return c.query(
    `SELECT f.id,f.name,l.id AS link,l.version FROM library_refs l JOIN library_folders f ON f.id=l.parent AND f.project=l.project
 WHERE l.project=? AND l.target=? ORDER BY f.name COLLATE NOCASE LIMIT 50`,
    project,
    key,
  )
}
export function sourceWindow(c: Context, input: unknown) {
  const a = parse(
    z.strictObject({
      id,
      version: version.optional(),
      start: z.number().int().min(0).max(50000).default(0),
      limit: z.number().int().min(2).max(50000).default(1200),
    }),
    input,
  )
  const n = noteFor(c, a.id, a.version)
  check(n.project, 404, 'not_found', 'Choose a shared project source.')
  // Do not split a Unicode pair. Offsets use JavaScript string indices.
  const start = a.start
  check(
    start <= n.body.length && !/[\udc00-\udfff]/.test(n.body[start] || ''),
    400,
    'invalid_offset',
    'Continue from the previous next offset.',
  )
  let end = Math.min(n.body.length, start + a.limit)
  if (/[\udc00-\udfff]/.test(n.body[end] || '')) end--
  return {
    id: n.id,
    version: n.version,
    title: n.title,
    project: n.project,
    kind: n.kind ?? 'note',
    format: n.format ?? 'markdown',
    ...(n.filename ? { filename: n.filename } : {}),
    ...(n.agentType ? { agentType: n.agentType } : {}),
    ...(n.source ? { source: n.source } : {}),
    digest: n.digest,
    contentHash: digest(n.body),
    bytes: Buffer.byteLength(n.body),
    start,
    next: end < n.body.length ? end : null,
    body: n.body.slice(start, end),
  }
}

export function libraryTick(c: Context, project: string) {
  return c.one('SELECT tick FROM library_clock WHERE project=?', project)?.tick ?? 0
}
const offset = z.number().int().min(0).max(1000000).default(0)
const scope = z.enum(['tree', 'all', 'unfiled', 'note', 'file', 'skill', 'agent', 'folders'])
export function library(c: Context, input: unknown) {
  const a = parse(
    z.strictObject({
      project: id,
      folder: id.optional(),
      view: scope.default('tree'),
      q: z.string().trim().max(120).default(''),
      limit: pageSize,
      offset,
      folderOffset: offset,
    }),
    input,
  )
  const p = c.project(a.project)
  const editable = c.human && p.status === 'active'
  const tree = a.view === 'tree' || a.view === 'folders'
  check(!a.folder || tree, 400, 'invalid_input', 'Only tree and folders views take a folder ID.')
  const trail = ancestry(c, p.id, a.folder || '')
  const here = trail.at(-1)
  const query = a.q.toLowerCase()
  const loadFolders = tree
    ? c.query(
        `SELECT id,parent,name,description,author,version,updated,
  (SELECT count(*) FROM library_folders child WHERE child.project=f.project AND child.parent=f.id) children,
  (SELECT count(*) FROM library_refs WHERE project=f.project AND parent=f.id) sources
  FROM library_folders f WHERE project=? AND parent=? AND instr(lower(name||' '||description),?)>0 ORDER BY name COLLATE NOCASE LIMIT ? OFFSET ?`,
        p.id,
        a.folder ?? '',
        query,
        a.limit + 1,
        a.folderOffset,
      )
    : []
  const all = `d.kind IN ('note','file','agent','skill')`
  const from = here
    ? 'library_refs r JOIN search_docs d ON d.ref=r.target AND d.project=r.project LEFT JOIN library_types t ON t.note=d.ref'
    : 'search_docs d LEFT JOIN library_types t ON t.note=d.ref'
  const within = here
    ? 'r.project=? AND r.parent=? AND ' + all
    : 'd.project=? AND ' +
      (a.view === 'tree' || a.view === 'unfiled'
        ? all + ' AND NOT EXISTS(SELECT 1 FROM library_refs WHERE project=d.project AND target=d.ref)'
        : a.view === 'all'
          ? all
          : 'd.kind=?')
  const args = [
    p.id,
    ...(here ? [here.id] : tree || a.view === 'all' || a.view === 'unfiled' ? [] : [a.view]),
  ]
  const local =
    a.view !== 'folders'
      ? c.query(
          `SELECT d.ref id,d.kind,d.revision version,d.label title,
  ${here ? 'r.id link,r.author,r.version placement,' : ''}t.filename,coalesce(t.format,'markdown') format,
  (SELECT digest FROM notes WHERE id=d.ref AND version=d.revision) digest
 FROM ${from} WHERE ${within} AND instr(lower(d.label||' '||coalesce(t.filename,'')),?)>0
 ORDER BY ${here ? 'r.updated DESC,r.id' : 'd.id DESC'} LIMIT ? OFFSET ?`,
          ...args,
          query,
          a.limit + 1,
          a.offset,
        )
      : []
  return {
    project: p.id,
    version: libraryTick(c, p.id),
    editable,
    manager: !!(editable && (c.manager || p.author === c.actor.actor)),
    indexing: !!c.one("SELECT 1 FROM search_scan WHERE kind='note'"),
    trail: trail.map((f) => ({ id: f.id, name: f.name })),
    ...(here ? { folder: { ...here, canEdit: editable && controls(c, p, here) } } : {}),
    folders: loadFolders
      .slice(0, a.limit)
      .map(({ author, ...f }) => ({ ...f, canEdit: editable && controls(c, p, { author }) })),
    nextFolder: loadFolders.length > a.limit ? a.folderOffset + a.limit : null,
    items: local.slice(0, a.limit).map(({ author, ...r }) => ({
      ...r,
      ...(r.link ? { canMove: editable && (controls(c, p, { author }) || controls(c, p, here!)) } : {}),
    })),
    next: local.length > a.limit ? a.offset + a.limit : null,
  }
}

export const edgeInfo = { relation: z.string().trim().min(1).max(80), comment: z.string().trim().max(1000) }
export function relate(c: Context, input: unknown) {
  c.requireHuman()
  const a = parse(
    z.discriminatedUnion('action', [
      z.strictObject({ project: id, action: z.literal('add'), source: id, target: id, ...edgeInfo }),
      z.strictObject({ project: id, action: z.literal('remove'), id }),
    ]),
    input,
  )
  const p = c.project(a.project, true)
  if (a.action === 'remove') {
    const r = c.must('SELECT * FROM library_relations WHERE id=? AND project=?', a.id, p.id)
    check(controls(c, p, r), 403, 'owner_required', 'Ask the creator or a project lead.')
    c.query('DELETE FROM library_relations WHERE id=?', r.id)
    c.event('library.relation.removed', r.source, p.id, { target: r.target })
    return { id: a.id, removed: true }
  }
  check(a.source !== a.target, 400, 'invalid_link', 'Choose two different sources.')
  for (const key of [a.source, a.target])
    check(
      c.one('SELECT 1 FROM notes WHERE id=? AND project=? LIMIT 1', key, p.id),
      404,
      'not_found',
      'Choose a shared source in this project.',
    )
  check(
    !c.one(
      'SELECT 1 FROM library_relations WHERE project=? AND source=? AND target=? AND relation=?',
      p.id,
      a.source,
      a.target,
      a.relation,
    ),
    409,
    'already_linked',
    'The relationship already exists.',
  )
  const key = newId('rel')
  c.query(
    'INSERT INTO library_relations VALUES(?,?,?,?,?,?,?,?)',
    key,
    p.id,
    a.source,
    a.target,
    a.relation,
    a.comment,
    c.actor.actor,
    c.now,
  )
  c.event('library.relation.added', a.source, p.id, { target: a.target })
  return { id: key }
}
export function relationships(c: Context, input: unknown) {
  const a = parse(z.strictObject({ id, limit: pageSize, offset }), input)
  const n = noteFor(c, a.id)
  check(n.project, 404, 'not_found', 'Choose a shared source in this project.')
  const p = c.project(n.project)
  const list = c.query(
    `SELECT r.id,r.relation,r.comment,r.author,n.id target,n.title,n.version,
   CASE WHEN r.source=? THEN 'out' ELSE 'in' END direction
   FROM library_relations r JOIN notes n ON n.id=CASE WHEN r.source=? THEN r.target ELSE r.source END
   AND n.project=r.project AND n.version=(SELECT max(version) FROM notes WHERE id=n.id)
   WHERE r.project=? AND (r.source=? OR r.target=?) ORDER BY r.created DESC,r.id LIMIT ? OFFSET ?`,
    n.id,
    n.id,
    p.id,
    n.id,
    n.id,
    a.limit + 1,
    a.offset,
  )
  return {
    items: list
      .slice(0, a.limit)
      .map(({ author, ...r }) => ({
        ...r,
        canRemove: p.status === 'active' && controls(c, p, { author }),
      })),
    next: list.length > a.limit ? a.offset + a.limit : null,
  }
}
