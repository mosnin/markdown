import { measure } from './meter'
import { z } from 'zod'
import { redactString } from '../../../src/server/services/session_event_redaction'
import type { Context } from './context'
import type { EmbeddingService } from './inference'
export type { EmbeddingService } from './inference'
import { searchCapacity as capacity } from './search-schema'
import { check, digest, id, parse, type Row, type Sql } from './model'

export const embeddingModel = '@cf/qwen/qwen3-embedding-0.6b'
type Query = { project: string; q: string; cacheOnly: boolean }
const modelDimensions = 1024
const dimension = 512
export const queryPrompt =
  'Instruct: Given a project question, retrieve the most relevant supporting note.\nQuery: '
// Poggle keeps this projection inside the workspace. Limit cold scans to
// 8192 current notes. Full-text retrieval has no such document ceiling.
const perDay = 5000
const page = 16
const utc = (time: number) => new Date(time).toISOString().slice(0, 10)
const tomorrow = (at: number) => Math.floor(at / 86400000 + 1) * 86400000
const projection = (title: string, body: string) =>
  redactString((title + '\n' + body).trim()).slice(0, 1200)
const totals = (db: Sql, project: string, at: number) =>
  db.query(
    `SELECT
 coalesce(sum(documents+queries),0) total,
 coalesce(sum(CASE WHEN project=? THEN documents ELSE 0 END),0) documents,
 coalesce(sum(CASE WHEN project=? THEN queries ELSE 0 END),0) queries,
 coalesce(sum(CASE WHEN project=? THEN errors ELSE 0 END),0) errors,
 coalesce(sum(CASE WHEN project=? THEN bytes ELSE 0 END),0) bytes
 FROM semantic_usage WHERE day=?`,
    project,
    project,
    project,
    project,
    utc(at),
  )[0]!
function capacityLeft(db: Sql, project: string, max: number, now: number) {
  const t = totals(db, project, now)
  return Math.max(0, Math.min(perDay - t.total, max - t.documents - t.queries))
}
export function searchStatus(c: Context, input: unknown) {
  const { project } = parse(z.strictObject({ project: id }), input)
  const p = c.project(project)
  const r = c.one('SELECT * FROM semantic_projects WHERE project=?', project)
  const { total, ...usage } = totals(c.db, project, c.now)
  const available = !c.one('SELECT 1 FROM search_scan LIMIT 1')
  const notes = c.must("SELECT count(*) n FROM search_docs WHERE kind='note' AND project=?", project).n
  const enabled = !!r?.enabled
  const indexed = enabled
    ? r!.size -
      c.must(
        'SELECT count(*) n FROM semantic_vectors INDEXED BY semantic_queue WHERE project=? AND vector IS NULL',
        project,
      ).n
    : 0
  return {
    project,
    model: embeddingModel,
    manager: c.manager,
    version: r?.version ?? 0,
    enabled,
    agents: !!r?.agents,
    allowed: enabled && p.status === 'active' && (c.human || !!r?.agents),
    max: r?.daily ?? 250,
    capacity,
    notes,
    indexed,
    backfill: !available,
    next: r?.due ?? null,
    updated: r?.updated ?? null,
    ...(c.manager
      ? {
          usage: {
            ...usage,
            remaining: enabled
              ? Math.max(0, Math.min(perDay - total, r!.daily - usage.documents - usage.queries))
              : 0,
            resets: tomorrow(c.now),
          },
          retrying: !!r?.attempts,
        }
      : {}),
  }
}
export function configureSearch(c: Context, input: unknown) {
  c.requireManager()
  const a = parse(
    z.strictObject({
      project: id,
      expected: z.number().int().nonnegative(),
      enabled: z.boolean(),
      agents: z.boolean().default(false),
      max: z.number().int().min(1).max(perDay),
      consent: z.boolean().default(false),
    }),
    input,
  )
  const p = c.project(a.project, a.enabled)
  const state = c.one('SELECT version,enabled FROM semantic_projects WHERE project=?', p.id)
  c.expected(state?.version ?? 0, a.expected)
  check(
    !a.enabled || a.consent,
    400,
    'consent_required',
    'Authorize the selected project and the search input limit.',
  )
  const version = a.expected + 1
  c.query(
    `INSERT INTO semantic_projects(project,version,enabled,agents,daily,due)
 VALUES(?,?,?,?,?,?) ON CONFLICT(project) DO UPDATE SET version=excluded.version,
 enabled=excluded.enabled,agents=excluded.agents,daily=excluded.daily,due=excluded.due,attempts=0,epoch=epoch+1`,
    p.id,
    version,
    +a.enabled,
    +(a.enabled && a.agents),
    a.max,
    a.enabled ? c.now + 250 : null,
  )
  // Populate a bounded, ordered queue only on first opt-in. Note revisions
  // enter it through the search_docs trigger. Reconfiguring a budget or
  // grant must not cause a second inference for an existing vector.
  if (a.enabled && !state?.enabled)
    c.query(
      `INSERT INTO semantic_vectors(doc,project)
    SELECT id,project FROM search_docs WHERE project=? AND kind='note' ORDER BY id DESC LIMIT ?`,
      p.id,
      capacity,
    )
  if (!a.enabled) c.query('DELETE FROM semantic_vectors WHERE project=?', p.id)
  const result = { project: p.id, version, enabled: a.enabled, agents: a.enabled && a.agents, max: a.max }
  c.event('search.policy', p.id, p.id, result)
  return result
}

export type Hit = [doc: number, similarity: number]
export type Meaning = {
  state: 'ready' | 'limit' | 'unavailable' | 'filtered' | 'cache_miss'
  version: number
  hits: Hit[]
  cached?: boolean
}
// Qwen supports Matryoshka prefixes. Normalize again after taking a prefix.
// Symmetric int8 per document needs 512 bytes plus the storage encoding.
// Query vectors stay floating point. Compare with the actual packed norm.
function normalize(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.length !== modelDimensions ||
    !value.every((n) => Number.isFinite(n) && Math.abs(n) < 1e20)
  )
    throw Error('embedding_invalid')
  const prefix = value.slice(0, dimension)
  const scale = Math.hypot(...prefix)
  if (scale < 1e-20) throw Error('embedding_empty')
  return Float32Array.from(prefix, (n) => n / scale)
}
function encode(v: Float32Array) {
  let peak = 0
  for (const x of v) peak = Math.max(peak, Math.abs(x))
  const packed = Int8Array.from(v, (x) => Math.round((127 * x) / peak))
  return Buffer.from(packed.buffer).toString('base64')
}
function decode(s: string) {
  const b = Buffer.from(s, 'base64')
  if (b.byteLength !== dimension) throw Error('embedding_corrupt')
  const values = new Int8Array(b.buffer, b.byteOffset, dimension)
  let square = 0
  for (let i = 0; i < values.length; i++) square += values[i]! * values[i]!
  const mag = Math.sqrt(square)
  if (!mag) throw Error('embedding_corrupt')
  return { values, scale: 1 / mag }
}
function dot(a: Float32Array, b: ReturnType<typeof decode>) {
  let n = 0
  const v = b.values
  for (let i = 0; i < dimension; i++) n += a[i]! * v[i]!
  return n * b.scale
}
async function infer(ai: EmbeddingService, text: string[]) {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const r = (await Promise.race([
      ai.run(embeddingModel, { text }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(Error('embedding_timeout')), 12000)
      }),
    ])) as Row
    if (!Array.isArray(r?.data) || r.data.length !== text.length) throw Error('incomplete_embedding')
    return r.data.map(normalize) as Float32Array[]
  } finally {
    clearTimeout(timeout)
  }
}

function charge(db: Sql, project: string, now: number, text: string[], query = false) {
  measure(db, now, query ? 'queryInputs' : 'indexInputs', text.length)
  db.query(
    `INSERT INTO semantic_usage(project,day,documents,queries,bytes) VALUES(?,?,?,?,?)
 ON CONFLICT(project,day) DO UPDATE SET documents=documents+excluded.documents,queries=queries+excluded.queries,bytes=bytes+excluded.bytes`,
    project,
    utc(now),
    query ? 0 : text.length,
    +query,
    text.reduce((total, x) => total + Buffer.byteLength(x), 0),
  )
}
function recordFailure(db: Sql, project: string, at: number) {
  measure(db, Date.now(), 'embeddingErrors')
  db.query('UPDATE semantic_usage SET errors=errors+1 WHERE project=? AND day=?', project, utc(at))
}
type Vector = { id: number; v: ReturnType<typeof decode> }

export class SemanticIndex {
  // Per-workspace transient cache. No raw queries. Changing policy creates
  // a distinct namespace. Every hit must still resolve to a current document.
  private recent = new Map<string, { project: string; expires: number; promise: Promise<Float32Array> }>()
  private snapshot?: {
    project: string
    epoch: number
    version: number
    rows: Vector[]
    ranked: WeakMap<Float32Array, Hit[]>
  }
  constructor(
    private db: Sql,
    private ai?: EmbeddingService,
  ) {}
  drop(project: string) {
    if (this.snapshot?.project === project) this.snapshot = undefined
    for (const [k, v] of this.recent) if (v.project === project) this.recent.delete(k)
  }
  async update(at = Date.now()) {
    const db = this.db
    const work = db.transaction(() => {
      const job = db.query(
        'SELECT * FROM semantic_projects WHERE due<=? ORDER BY due,project LIMIT 1',
        at,
      )[0]
      if (!job?.enabled) return
      const { project, version } = job
      const active = db.query("SELECT 1 FROM projects WHERE id=? AND status='active'", project)[0]
      if (!active) {
        db.query('UPDATE semantic_projects SET due=NULL WHERE project=?', project)
        return
      }
      const limit = Math.min(page, capacityLeft(db, project, job.daily, at))
      const docs = db.query(
        `SELECT v.doc id,n.title,substr(n.body,1,1800) body FROM semantic_vectors v INDEXED BY semantic_queue
         CROSS JOIN search_docs e ON e.id=v.doc
         CROSS JOIN notes n ON n.id=e.ref AND n.version=e.revision AND n.project=v.project
         WHERE v.project=? AND v.vector IS NULL ORDER BY v.doc DESC LIMIT ?`,
        project,
        Math.max(1, limit),
      )
      if (!docs.length) {
        db.query('UPDATE semantic_projects SET due=NULL,attempts=0 WHERE project=?', project)
        return
      }
      if (!limit) {
        db.query('UPDATE semantic_projects SET due=? WHERE project=?', tomorrow(at), project)
        return
      }
      const text = docs.map((x) => projection(x.title, x.body))
      // Reserve before I/O. A timed-out model request may still have run.
      charge(db, project, at, text)
      db.query('UPDATE semantic_projects SET due=? WHERE project=?', at + 60000, project)
      return { project, version, docs, text, attempts: job.attempts }
    })
    if (!work) return
    const { project, version, docs, text, attempts } = work
    try {
      if (!this.ai) throw Error('no_embedding_service')
      const vectors = await infer(this.ai, text)
      db.transaction(() => {
        if (
          !db.query(
            'SELECT 1 FROM semantic_projects WHERE project=? AND version=? AND enabled=1',
            project,
            version,
          )[0]
        )
          return
        for (const [i, doc] of docs.entries()) {
          // A new revision always has a fresh, non-reused projection id.
          db.query(
            `UPDATE semantic_vectors SET vector=? WHERE doc=? AND project=? AND vector IS NULL`,
            encode(vectors[i]!),
            doc.id,
            project,
          )
        }
        db.query(
          'UPDATE semantic_projects SET epoch=epoch+1,updated=?,due=?,attempts=0 WHERE project=?',
          at,
          at + 1500,
          project,
        )
        this.snapshot = undefined
      })
      return { project, ok: true, count: docs.length }
    } catch {
      db.transaction(() => {
        recordFailure(db, project, at)
        db.query(
          `UPDATE semantic_projects SET due=?,attempts=attempts+1 WHERE project=? AND version=?`,
          at + Math.min(21600000, 60000 * 2 ** Math.min(9, attempts)),
          project,
          version,
        )
      })
      return { project, ok: false, count: docs.length }
    }
  }
  private nearest(project: string, version: number, v: Float32Array): Hit[] {
    const generation = this.db.query(
      'SELECT epoch FROM semantic_projects WHERE project=? AND version=? AND enabled=1',
      project,
      version,
    )[0]
    if (!generation) return []
    const epoch = generation.epoch
    let snapshot = this.snapshot
    if (
      !snapshot ||
      snapshot.project !== project ||
      snapshot.epoch !== epoch ||
      snapshot.version !== version
    ) {
      const rows: Vector[] = []
      for (let offset = 0; offset < capacity; offset += 256) {
        const data = this.db.query(
          'SELECT doc,vector FROM semantic_vectors WHERE project=? AND vector IS NOT NULL AND doc>? ORDER BY doc LIMIT 256',
          project,
          rows.at(-1)?.id ?? 0,
        )
        for (const { doc, vector } of data) rows.push({ id: doc, v: decode(vector) })
        if (data.length < 256) break
      }
      snapshot = { project, version, epoch, rows, ranked: new WeakMap() }
      this.snapshot = snapshot
    }
    // Memoize only document ids and scores by the lifetime of the cached
    // vector. A changed epoch invalidates all ranks even on a query hit.
    const previous = snapshot.ranked.get(v)
    if (previous) return previous
    const found: Hit[] = []
    for (const row of snapshot.rows) {
      const similarity = dot(v, row.v)
      // A match is a retrieval hint, never a verdict or an authorization.
      if (similarity >= 0.42) found.push([row.id, Math.min(1, similarity)])
    }
    const top = found.sort((a, b) => b[1] - a[1] || b[0] - a[0]).slice(0, 80)
    snapshot.ranked.set(v, top)
    return top
  }
  async query(scope: Row, a: Query, now: number): Promise<Meaning> {
    const { project, q } = a,
      version = scope.version
    const fail = (state: Meaning['state']): Meaning => ({ state, version, hits: [] })
    if (!this.ai || !scope.allowed || scope.project !== project || !scope.indexed)
      return fail('unavailable')
    if (redactString(q) !== q) return fail('filtered')
    const k = digest(jsonKey(project, version, q))
    const saved = this.recent.get(k)
    let promise = saved && saved.expires > now ? saved.promise : null
    const cached = !!promise
    if (!promise) {
      if (a.cacheOnly) return fail('cache_miss')
      const allowed = this.db.transaction(() => {
        const r = this.db.query(
          'SELECT daily FROM semantic_projects WHERE project=? AND enabled=1 AND version=?',
          project,
          version,
        )[0]
        if (!r || !capacityLeft(this.db, project, r.daily, now)) return false
        charge(this.db, project, now, [queryPrompt + q], true)
        return true
      })
      if (!allowed) return fail('limit')
      const db = this.db
      promise = infer(this.ai, [queryPrompt + q])
        .then((rows) => rows[0]!)
        .catch((e) => {
          this.recent.delete(k)
          recordFailure(db, project, now)
          throw e
        })
      if (this.recent.size >= 128) this.recent.delete(this.recent.keys().next().value!)
      this.recent.set(k, { project, expires: now + 300000, promise })
    }
    try {
      const vector = await promise
      return { state: 'ready', hits: this.nearest(project, version, vector), version, cached }
    } catch {
      return fail('unavailable')
    }
  }
}
const jsonKey = (project: string, version: number, q: string) => JSON.stringify([project, version, q])
