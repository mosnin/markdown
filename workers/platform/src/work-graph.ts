import { z } from 'zod'
import type { Context } from './context'
import { check, id, parse, slug, type Row } from './model'

const cursorSchema = z.number().int().nonnegative().safe()
const source = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('note'), id }),
  z.strictObject({ kind: z.literal('suite'), id: slug }),
])
const anchor = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('task'), id }),
  z.strictObject({ kind: z.literal('run'), id }),
  ...source.options,
])
const tasks = z.strictObject({ kind: z.literal('tasks'), ids: z.array(id).min(1).max(512) })
const edgesFrom = z.union([source, tasks])
const direction = z.enum(['upstream', 'downstream'])
const pair = z.strictObject({ from: z.union([id, slug]), to: id })
const titles = z.boolean().default(false)
type Edge = z.infer<typeof pair>
type Parent = z.infer<typeof edgesFrom>
type Direction = z.infer<typeof direction>

export function graphCursor(c: Context, project: string, at?: number): number {
  c.project(project)
  const cursor = c.must(
    "SELECT coalesce(max(seq),0) cursor FROM events WHERE project=? AND private_to IS NULL AND kind<>'session.checkpoint'",
    project,
  ).cursor
  check(
    at === undefined || at === cursor,
    409,
    'snapshot_changed',
    'The work graph changed. Read a new snapshot from the first page.',
  )
  return cursor
}

function rootDetails(c: Context, project: string, root: z.infer<typeof anchor>, includeTitles = false) {
  switch (root.kind) {
    case 'task':
      c.must('SELECT id FROM tasks WHERE project=? AND id=?', project, root.id)
      return { ...root, task: root.id }
    case 'run': {
      const r = c.must(
        `SELECT r.task,r.verdict grade,r.suite_version AS suiteVersion,
     CASE WHEN t.result=r.id THEN 'selected' ELSE 'historical' END AS binding
     FROM runs r JOIN tasks t ON t.id=r.task AND t.project=r.project WHERE r.project=? AND r.id=?`,
        project,
        root.id,
      )
      return { ...root, task: r.task, grade: r.grade, suiteVersion: r.suiteVersion, binding: r.binding }
    }
    case 'note':
      return {
        ...root,
        ...c.must(
          `SELECT version,digest${includeTitles ? ',title' : ''} FROM notes WHERE project=? AND id=? ORDER BY version DESC LIMIT 1`,
          project,
          root.id,
        ),
      }
    case 'suite':
      return {
        ...root,
        ...c.must(
          `SELECT version,digest${includeTitles ? ',name AS title' : ''} FROM suites WHERE project=? AND slug=? ORDER BY version DESC LIMIT 1`,
          project,
          root.id,
        ),
      }
  }
}
function checkDirection(parent: Parent, dir: Direction) {
  check(
    parent.kind === 'tasks' || dir === 'downstream',
    400,
    'invalid_input',
    'Notes and suites link downstream to the tasks that use them.',
  )
}

// Keyset pages in index order. The two parts of a continuation are always
// checked against the authorized frontier. No recursive path enumeration.
function adjacency(
  c: Context,
  project: string,
  from: Parent,
  dir: Direction,
  limit: number,
  after?: Edge,
): Edge[] {
  const tail = after?.to ?? ''
  if (from.kind !== 'tasks') {
    check(!after || after.from === from.id, 400, 'invalid_cursor', 'Resume from the same source.')
    if (from.kind === 'suite')
      return c.query<Edge>(
        'SELECT suite AS "from",id AS "to" FROM tasks WHERE project=? AND suite=? AND id>? ORDER BY id LIMIT ?',
        project,
        from.id,
        tail,
        limit,
      )
    return c.query<Edge>(
      `SELECT i.note AS "from",i.task AS "to" FROM inputs i CROSS JOIN tasks t ON t.id=i.task
     WHERE i.note=? AND i.task>? AND t.project=? ORDER BY i.task LIMIT ?`,
      from.id,
      tail,
      project,
      limit,
    )
  }
  const [a, b] = dir === 'upstream' ? ['task', 'requires'] : ['requires', 'task']
  check(!after || from.ids.includes(after.from), 400, 'invalid_cursor', 'Resume from the same frontier.')
  const rows: Edge[] = []
  // Seek on the second column of the first (possibly very wide) list.
  // SQLite otherwise rescans all earlier children on every continuation.
  if (after) {
    rows.push(
      ...c.query<Edge>(
        `SELECT e.${a} AS "from",e.${b} AS "to" FROM edges e CROSS JOIN tasks t ON t.id=e.${b}
      WHERE e.${a}=? AND e.${b}>? AND t.project=? ORDER BY e.${b} LIMIT ?`,
        after.from,
        tail,
        project,
        limit,
      ),
    )
  }
  const remaining = after ? from.ids.filter((x) => x > after.from) : from.ids
  if (remaining.length && rows.length < limit)
    rows.push(
      ...c.query<Edge>(
        `SELECT e.${a} AS "from",e.${b} AS "to" FROM edges e CROSS JOIN tasks t ON t.id=e.${b}
   WHERE e.${a} IN (SELECT value FROM json_each(?)) AND t.project=? ORDER BY e.${a},e.${b} LIMIT ?`,
        JSON.stringify(remaining),
        project,
        limit - rows.length,
      ),
    )
  return rows
}

// Return decision references only. Reading this view never verifies a signature.
function details(c: Context, project: string, ids: string[], includeTitles: boolean) {
  if (!ids.length) return new Map<string, Row>()
  const rows = c.query(
    `SELECT t.id,t.state,t.version,t.unmet,${includeTitles ? 't.title,' : ''}
   t.result AS run,r.verdict AS grade,r.suite_version AS suiteVersion,t.suite,
   CASE WHEN t.suite IS NOT NULL THEN (SELECT s.version FROM suites s WHERE s.project=t.project AND s.slug=t.suite ORDER BY s.version DESC LIMIT 1) END AS latest
   FROM json_each(?) k CROSS JOIN tasks t ON t.id=k.value
   LEFT JOIN runs r ON t.result=r.id AND r.task=t.id AND r.project=t.project
   WHERE t.project=?`,
    JSON.stringify(ids),
    project,
  )
  check(rows.length === ids.length, 409, 'graph_incomplete', 'The requested work graph is incomplete.')
  return new Map<string, Row>(
    rows.map((row) => [
      row.id,
      Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)),
    ]),
  )
}

export function graphLinks(c: Context, input: unknown) {
  const a = parse(
    z.strictObject({
      project: id,
      at: cursorSchema,
      from: edgesFrom,
      direction,
      after: pair.optional(),
      limit: z.number().int().min(1).max(1024).default(128),
      packed: z.boolean().default(false),
      titles,
    }),
    input,
  )
  const cursor = graphCursor(c, a.project, a.at)
  check(
    a.limit <= 256 || (a.packed && !a.titles),
    400,
    'invalid_input',
    'Larger pages require packed rows without titles.',
  )
  checkDirection(a.from, a.direction)
  if (a.from.kind === 'tasks') {
    const n = c.must(
      'SELECT count(*) n FROM json_each(?) k CROSS JOIN tasks t ON t.id=k.value WHERE t.project=?',
      JSON.stringify(a.from.ids),
      a.project,
    ).n
    check(
      n === a.from.ids.length && n === new Set(a.from.ids).size,
      404,
      'not_found',
      'Choose distinct tasks from this project.',
    )
  } else rootDetails(c, a.project, a.from)
  const rows = adjacency(c, a.project, a.from, a.direction, a.limit + 1, a.after)
  const more = rows.length > a.limit
  if (more) rows.pop()
  const ids = [...new Set(rows.map((r) => r.to))]
  const info = details(c, a.project, ids, a.titles)
  if (a.packed) {
    const starts = a.from.kind === 'tasks' ? a.from.ids : [a.from.id]
    const from = new Map(starts.map((s, i) => [s, i]))
    const to = new Map(ids.map((s, i) => [s, i]))
    // Index endpoints into the two arrays so an edge never repeats two IDs.
    return {
      project: a.project,
      cursor,
      packed: 1,
      items: ids.map((id) => {
        const { state, version, unmet, ...extra } = info.get(id)!
        delete extra.id
        return [id, state, version, unmet, ...(Object.keys(extra).length ? [extra] : [])]
      }),
      links: rows.map((e) => [from.get(e.from), to.get(e.to)]),
      next: more ? rows.at(-1) : null,
    }
  }
  return {
    project: a.project,
    cursor,
    items: ids.map((key) => info.get(key)),
    links: rows,
    next: more ? rows.at(-1) : null,
  }
}

export function traceGraph(c: Context, input: unknown) {
  const a = parse(
    z.strictObject({
      project: id,
      root: anchor,
      direction: direction.optional(),
      depth: z.number().int().min(1).max(32).default(6),
      limit: z.number().int().min(1).max(128).default(24),
      at: cursorSchema.optional(),
      titles,
    }),
    input,
  )
  const cursor = graphCursor(c, a.project, a.at)
  const root = rootDetails(c, a.project, a.root, a.titles)
  const dir = a.direction ?? ('task' in root ? 'upstream' : 'downstream')
  const items: { id: string; hop: number; via?: number }[] = []
  const seen = new Map<string, number>()
  const add = (key: string, hop: number, via?: number) => {
    seen.set(key, items.length)
    items.push({ id: key, hop, ...(via === undefined ? {} : { via }) })
  }
  let layer: Parent
  if ('task' in root) {
    add(root.task, 0)
    layer = { kind: 'tasks', ids: [root.task] }
  } else layer = a.root as z.infer<typeof source>
  checkDirection(layer, dir)
  const result = (stop: 'complete' | 'limit' | 'depth', next: { hop: number; after?: Edge } | null) => {
    const info = details(
      c,
      a.project,
      items.map((i) => i.id),
      a.titles,
    )
    return {
      project: a.project,
      cursor,
      root,
      direction: dir,
      items: items.map((i) => ({ ...i, ...info.get(i.id) })),
      stop,
      next,
    }
  }
  // With 24 prerequisites per task, no more than 24 * limit + 1
  // dependency rows need inspection, even on an exponentially branching DAG.
  for (let hop = 1; ; hop++) {
    const ids: string[] = []
    let after: Edge | undefined
    const size = Math.min(256, a.limit + 1)
    for (;;) {
      const rows = adjacency(c, a.project, layer, dir, size, after)
      for (const e of rows) {
        if (!seen.has(e.to)) {
          if (hop > a.depth || items.length >= a.limit)
            return result(hop > a.depth ? 'depth' : 'limit', { hop, ...(after ? { after } : {}) })
          add(e.to, hop, seen.get(e.from))
          ids.push(e.to)
        }
        after = e
      }
      if (rows.length < size) break
    }
    if (!ids.length) return result('complete', null)
    layer = { kind: 'tasks', ids }
  }
}
