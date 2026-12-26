import { z } from 'zod'
import { hybridScore } from '../../../src/server/services/hybrid_rank'
import { budgeted } from './memory'
import type { Context } from './context'
import { id, json, parse } from './model'
import { type Meaning, searchStatus } from './semantic'

const terms = (q: string) => q.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []
export const querySchema = z.strictObject({
  project: id,
  q: z
    .string()
    .trim()
    .min(1)
    .max(192)
    .refine((s) => terms(s).length > 0 && terms(s).length <= 16),
  kind: z.enum(['task', 'note', 'entry', 'file', 'skill', 'agent', 'all']).default('all'),
  mode: z.enum(['terms', 'any', 'phrase', 'hybrid']).default('terms'),
  limit: z.number().int().min(1).max(40).default(8),
  cacheOnly: z.boolean().default(false),
  budget: z.number().int().min(32).max(16384).default(1000),
})
export type Query = z.infer<typeof querySchema>
const common = new Set(
  'a am an and are as at be by do does for from had has have how i in is it may me my of on or our should that the their this to us was we what when where which who why will with would you your'.split(
    ' ',
  ),
)
function expression(a: Query, prefix: boolean) {
  // Only generated column selectors and quoted Unicode word tokens reach
  // MATCH. Project membership is always rechecked against the base tables.
  const raw = terms(a.q)
  const specific = a.mode === 'hybrid' ? raw.filter((w) => !common.has(w.toLowerCase())) : raw
  const words = specific.length ? specific : raw
  // In hybrid mode a lone overlapping word is not a complete keyword
  // match. Otherwise a match on one common word can invert a closer
  // semantic match. Explicit "any" remains available for broad recall.
  const match =
    a.mode === 'phrase'
      ? '"' + words.join(' ') + '"'
      : words.map((w) => '"' + w + '"' + (prefix ? '*' : '')).join(a.mode !== 'any' ? ' AND ' : ' OR ')
  return `project:"${a.project}" AND ${a.kind === 'all' ? '' : 'kind:"' + a.kind + '" AND '}{title body}:(${match})`
}
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
// A global BM25 sort walks every posting even for a three-row answer.
// Ask for recent complete-token matches first, then fill with prefixes.
// An exact title is looked up independently, so it can win even when
// tens of thousands of more recent records mention it in their body.
function lexical(c: Context, a: Query) {
  const max = Math.max(96, a.limit * 4)
  const words = terms(fold(a.q)),
    wanted = words.join(' ')
  const rows = new Map<number, { id: number; lex: number; sim: number }>()
  const label = (id: number, s: string, prefix: boolean) => {
    if (rows.has(id)) return
    const title = terms(fold(s)),
      phrase = title.join(' ')
    const coverage =
      words.reduce((n, w) => n + Number(title.some((t) => (prefix ? t.startsWith(w) : t === w))), 0) /
      words.length
    const weight =
      phrase === wanted ? 1 : (phrase.includes(wanted) ? 0.87 : 0.42 + 0.34 * coverage) * (prefix ? 0.8 : 1)
    rows.set(id, { id, lex: weight, sim: 0 })
  }
  for (const r of c.query(
    `SELECT id,label FROM search_docs WHERE project=? AND label=? COLLATE NOCASE AND (?='all' OR kind=?) ORDER BY id DESC LIMIT ?`,
    a.project,
    a.q,
    a.kind,
    a.kind,
    max,
  ))
    label(r.id, r.label, false)
  let broad = rows.size === max
  for (const prefix of [false, true]) {
    if (broad || (prefix && a.mode !== 'terms' && a.mode !== 'any')) break
    const hits = c.query(
      `SELECT d.id,d.label FROM (
    SELECT rowid AS id FROM project_terms WHERE project_terms MATCH ? ORDER BY rowid DESC LIMIT ?
   ) q CROSS JOIN search_docs d ON d.id=q.id WHERE d.project=?`,
      expression(a, prefix),
      max,
      a.project,
    )
    for (const r of hits) label(r.id, r.label, prefix)
    broad = hits.length >= max
  }
  const top = Math.max(0.01, ...Array.from(rows.values(), (r) => r.lex))
  for (const r of rows.values()) r.lex /= top
  return { rows, broad }
}
function preview(text: string, words: string[]) {
  const s = text.replace(/\s+/g, ' ').trim()
  if (s.length <= 176) return s
  const body = s.toLowerCase()
  const start = Math.max(
    0,
    Math.min(...words.map((w) => body.indexOf(w.toLowerCase())).filter((x) => x >= 0), body.length + 1) -
      48,
  )
  const at = start >= body.length - 48 ? 0 : Math.min(s.length - 176, start)
  return (at ? '…' : '') + s.slice(at, at + 176).trim() + (at + 176 < s.length ? '…' : '')
}
export function discover(c: Context, input: unknown, meaning?: Meaning) {
  const a = parse(querySchema, input)
  c.project(a.project)
  const vector = a.mode === 'hybrid' && (a.kind === 'all' || a.kind === 'note')
  const settings = vector ? searchStatus(c, { project: a.project }) : undefined
  const valid = meaning && settings?.allowed && settings.version === meaning.version
  const { rows, broad } = lexical(c, a)
  if (valid) for (const [id, sim] of meaning.hits) rows.set(id, { id, lex: rows.get(id)?.lex ?? 0, sim })
  const ranked = [...rows.values()].map((x) => ({ ...x, score: hybridScore(x.lex, x.sim) }))
  ranked.sort((a, b) => b.score - a.score || b.id - a.id)
  // Oversample to tolerate expired entries between an alarm and the next
  // sweep. A missing row can never return a detached excerpt.
  const docs = ranked.length
    ? c.query(
        `SELECT d.id,d.ref,d.kind,d.part,d.revision,
  CASE d.kind WHEN 'task' THEN t.title WHEN 'entry' THEN s.kind ELSE n.title END title,
  CASE d.kind WHEN 'task' THEN t.brief||' '||t.acceptance WHEN 'entry' THEN s.content ELSE n.body END body,
  t.state,t.version,s.expires
 FROM json_each(?) q CROSS JOIN search_docs d ON d.id=q.value
 LEFT JOIN tasks t ON d.kind='task' AND t.id=d.ref AND t.project=d.project
 LEFT JOIN notes n ON d.kind IN ('note','file','skill','agent') AND n.id=d.ref AND n.version=d.revision AND n.project=d.project
 LEFT JOIN log_segments s ON d.kind='entry' AND s.session=d.ref AND s.seq=d.part AND s.project=d.project AND s.expires>?
 WHERE d.project=? AND (t.id IS NOT NULL OR n.id IS NOT NULL OR s.id IS NOT NULL)
   AND (?='all' OR d.kind=?) ORDER BY q.key LIMIT ?`,
        json(ranked.map((r) => r.id)),
        c.now,
        a.project,
        a.kind,
        a.kind,
        a.limit + 1,
      )
    : []
  const words = terms(a.q)
  const hits = docs.slice(0, a.limit).map((r) => {
    const via = rows.get(r.id)!
    return {
      kind: r.kind,
      id: r.ref,
      ...(r.kind === 'task'
        ? { state: r.state, version: r.version }
        : r.kind !== 'entry'
          ? { version: r.revision }
          : { seq: r.part, expires: r.expires }),
      title: r.title,
      excerpt: preview(r.body, words),
      match: via.sim > 0 ? (via.lex > 0 ? 'both' : 'semantic') : 'keyword',
    }
  })
  const page = budgeted(hits, a.budget)
  const semantic = !vector
    ? a.mode === 'hybrid'
      ? 'notes_only'
      : undefined
    : !settings?.allowed
      ? settings?.enabled
        ? 'restricted'
        : 'off'
      : !settings?.indexed
        ? 'not_indexed'
        : valid
          ? meaning.state
          : 'unavailable'
  return {
    project: a.project,
    ...page,
    more: broad || docs.length > a.limit || hits.length > page.items.length,
    ...(broad ? { broad: true } : {}),
    indexing: !!c.one('SELECT 1 FROM search_scan LIMIT 1'),
    ...(semantic ? { semantic, ...(valid && meaning.cached ? { cached: true } : {}) } : {}),
  }
}
