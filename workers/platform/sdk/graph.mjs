// Bounded host traversal. Frontier cursors and artifacts stay out of model context.
import { PoggleError } from './errors.mjs'
const need = (ok, code = 'graph_mismatch') => {
  if (!ok) throw new PoggleError(code)
}
const bounded = (n, low, high) => Number.isSafeInteger(n) && n >= low && n <= high
const taskId = (id) => typeof id === 'string' && /^tsk_[a-f0-9]{32}$/.test(id)
const advance = (a, b) => !a || a.from < b.from || (a.from === b.from && a.to < b.to)
const node = (r) =>
  taskId(r?.id) &&
  bounded(r.version, 1, Number.MAX_SAFE_INTEGER) &&
  ['queued', 'active', 'review', 'accepted', 'blocked', 'cancelled'].includes(r.state) &&
  bounded(r.unmet, 0, 24)

export async function walkGraph(
  client,
  root,
  {
    direction,
    at,
    titles = false,
    maxTasks = 4096,
    maxDepth = 128,
    maxPages = 256,
    expectedRun,
    signal,
    ...unknown
  } = {},
) {
  need(
    !Object.keys(unknown).length &&
      bounded(maxTasks, 1, 100000) &&
      bounded(maxDepth, 1, 4096) &&
      bounded(maxPages, 1, 10000) &&
      typeof titles === 'boolean' &&
      (expectedRun === undefined ||
        (root?.kind === 'task' &&
          typeof expectedRun === 'string' &&
          /^run_[a-f0-9]{32}$/.test(expectedRun))) &&
      [undefined, 'upstream', 'downstream'].includes(direction),
    'invalid_graph_limits',
  )
  const limit = Math.min(maxTasks, 128),
    depth = Math.min(maxDepth, 32)
  const current = await client.read(
    'graph.trace',
    {
      root,
      limit,
      depth,
      titles,
      ...(direction ? { direction } : {}),
      ...(at === undefined ? {} : { at }),
    },
    { signal },
  )
  const { items, cursor } = current
  const anchored = ['task', 'run'].includes(root.kind)
  const dir = direction ?? (anchored ? 'upstream' : 'downstream')
  need(
    current.root?.kind === root.kind &&
      current.root.id === root.id &&
      current.project === client.project &&
      bounded(cursor, 0, Number.MAX_SAFE_INTEGER) &&
      (at === undefined || at === cursor) &&
      current.direction === dir &&
      Array.isArray(items) &&
      items.length <= limit &&
      (!anchored ||
        (items.length > 0 &&
          items[0].id === current.root.task &&
          (root.kind !== 'task' || items[0].id === root.id))),
  )
  // A known old root can never satisfy a delivery check. Decline it on
  // the first page even when the upstream project is very large.
  if (expectedRun !== undefined) need(items[0].run === expectedRun)
  const seen = new Map(),
    layers = []
  function remember(r, i) {
    need(
      node(r) &&
        !seen.has(r.id) &&
        bounded(r.hop, anchored ? 0 : 1, maxDepth) &&
        (i === 0 ? r.hop === (anchored ? 0 : 1) : r.hop >= items[i - 1].hop) &&
        (r.hop === (anchored ? 0 : 1)
          ? r.via === undefined && (!anchored || i === 0)
          : bounded(r.via, 0, i - 1) && items[r.via].hop === r.hop - 1),
    )
    seen.set(r.id, i)
    ;(layers[r.hop] ??= []).push(r.id)
  }
  items.forEach(remember)
  let pages = 1
  const result = (stop) => ({
    project: client.project,
    cursor,
    root: current.root,
    direction: dir,
    items,
    stop,
    pages,
  })
  if (current.stop === 'complete') {
    need(current.next === null)
    return result('complete')
  }
  need(
    items.length &&
      ['depth', 'limit'].includes(current.stop) &&
      (current.stop === 'limit' ? items.length === limit : items.at(-1).hop === depth),
  )
  if (current.stop === 'limit' && items.length === maxTasks) return result('limit')
  if (current.stop === 'depth' && depth === maxDepth) return result('depth')
  let { hop, after } = current.next ?? {}
  need(bounded(hop, 1, items.at(-1).hop + 1) && hop >= items.at(-1).hop)
  const width = 512,
    perPage = titles ? 256 : 1024
  for (; hop <= maxDepth + 1; hop++) {
    const isSource = hop === 1 && !anchored
    const parents = isSource ? [root.id] : layers[hop - 1].sort()
    for (let i = 0; i < parents.length; i += width) {
      const ids = parents.slice(i, i + width)
      const from = isSource ? root : { kind: 'tasks', ids }
      if (after) need(ids.includes(after.from) && taskId(after.to))
      do {
        if (pages === maxPages) return result('pages')
        const page = await client.read(
          'graph.links',
          {
            at: cursor,
            from,
            direction: dir,
            packed: true,
            limit: perPage,
            titles,
            ...(after ? { after } : {}),
          },
          { signal },
        )
        pages++
        need(
          page.project === client.project &&
            page.cursor === cursor &&
            Array.isArray(page.links) &&
            page.packed === 1 &&
            page.links.length <= perPage &&
            Array.isArray(page.items) &&
            page.items.length <= page.links.length,
        )
        const nodes = page.items.map((row) => {
          need(Array.isArray(row) && [4, 5].includes(row.length))
          const [id, state, version, unmet, extra = {}] = row
          need(
            extra &&
              typeof extra === 'object' &&
              Object.keys(extra).every((k) =>
                ['title', 'run', 'grade', 'suiteVersion', 'suite', 'latest'].includes(k),
              ),
          )
          const result = { id, state, version, unmet, ...extra }
          need(node(result))
          return result
        })
        const found = new Set()
        let last = after
        for (const pair of page.links) {
          need(
            Array.isArray(pair) &&
              pair.length === 2 &&
              bounded(pair[0], 0, ids.length - 1) &&
              bounded(pair[1], 0, nodes.length - 1),
          )
          const record = nodes[pair[1]]
          const e = { from: ids[pair[0]], to: record.id }
          need(advance(last, e))
          last = e
          found.add(e.to)
          if (seen.has(e.to)) continue
          if (hop > maxDepth) return result('depth')
          if (items.length === maxTasks) return result('limit')
          const r = { ...record, hop, ...(isSource ? {} : { via: seen.get(e.from) }) }
          remember(r, items.length)
          items.push(r)
        }
        need(
          page.items.length === found.size &&
            (page.next === null ||
              (page.links.length === perPage && page.next?.from === last.from && page.next.to === last.to)),
        )
        after = page.next
      } while (after)
    }
    if (!layers[hop]) return result('complete')
  }
  return result('depth')
}
