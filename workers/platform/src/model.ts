import { createHash } from 'node:crypto'
import { z } from 'zod'
import { cues, defaultSounds } from '../shared/cues'

export type Capability = 'read' | 'work' | 'plan' | 'verify' | 'witness'
export type Principal = {
  org: string
  workspace: string
  actor: string
  name: string
  kind: 'person' | 'agent'
  role: 'owner' | 'admin' | 'member' | 'agent'
  permissions: Capability[]
  // Only a browser signed in through Admetos can change grants and policy or approve.
  browser: boolean
  project?: string
  expires: number
  personal?: boolean
  sponsor?: string
  subject?: string
}
export type Command = { op: string; key?: string; input?: Record<string, unknown> }
export type Row = Record<string, any>
export type Atom = string | number | null
export type Sql = {
  query<T extends Row = Row>(sql: string, ...params: Atom[]): T[]
  transaction<T>(f: () => T): T
}
export class Problem extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message)
  }
}
export function check(
  value: unknown,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): asserts value {
  if (!value) throw new Problem(status, code, message, details)
}
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data)
  if (!result.success) {
    const fields = result.error.issues
      .slice(0, 8)
      .map((i) => ({ field: i.path.join('.').slice(0, 96), reason: i.code }))
    throw new Problem(400, 'invalid_input', 'Check the fields and try again.', fields)
  }
  return result.data
}
export const keyPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{7,119}$/
export const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,95}$/)
export const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
export const title = z.string().trim().min(1).max(180)
export const description = z.string().trim().min(1).max(4000)
export const version = z.number().int().min(1).max(2147483647)
export const pageSize = z.number().int().min(1).max(100).default(25)
export const clock = z.number().int().nonnegative().max(8640000000000000)
// Match @admetos/contracts Slug + ObjectUrn, checked across repositories.
export const urn = z
  .string()
  .max(256)
  .regex(/^urn:admetos:[a-z][a-z0-9-]{0,38}[a-z0-9]:[a-z][a-z0-9_]{0,39}:[a-zA-Z0-9_.~-]{1,128}$/)
export const newId = (prefix: string) => prefix + '_' + crypto.randomUUID().replaceAll('-', '')
export function canonical(v: unknown, depth = 0): string {
  check(depth <= 24, 400, 'too_deep', 'Use at most 24 nested levels.')
  if (Array.isArray(v)) return '[' + v.map((item) => canonical(item, depth + 1)).join(',') + ']'
  if (v && typeof v === 'object')
    return (
      '{' +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical((v as Row)[k], depth + 1))
        .join(',') +
      '}'
    )
  check(
    v === null ||
      typeof v === 'string' ||
      typeof v === 'boolean' ||
      (typeof v === 'number' && Number.isFinite(v)),
    400,
    'bad_value',
    'Only finite JSON values are accepted.',
  )
  return JSON.stringify(v)
}
export const digest = (s: string) => createHash('sha256').update(s).digest('hex')
export const json = (v: unknown) => JSON.stringify(v)
export const cap = (n: number, max: number) => Math.min(Math.max(n, 0), max)

export const preferences = z.strictObject({
  theme: z.enum(['dark', 'light', 'system']).default('dark'),
  density: z.enum(['compact', 'regular', 'roomy']).default('regular'),
  start: z
    .enum(['overview', 'projects', 'work', 'sessions', 'handoffs', 'review', 'notes', 'activity'])
    .default('overview'),
  accent: z.enum(['blue', 'green', 'violet', 'amber', 'graphite']).default('blue'),
  sounds: z.boolean().default(true),
  soundMap: z
    .strictObject({
      review: z.enum(cues),
      blocked: z.enum(cues),
      accepted: z.enum(cues),
      handoff: z.enum(cues),
      updates: z.enum(cues),
    })
    .default(defaultSounds),
  volume: z.number().int().min(0).max(100).default(38),
  notify: z
    .array(z.enum(['review', 'blocked', 'accepted', 'handoff', 'updates']))
    .max(5)
    .default(['review', 'blocked', 'accepted', 'handoff']),
  desktop: z.boolean().default(false),
  motion: z.enum(['system', 'reduced']).default('system'),
  timezone: z
    .string()
    .max(64)
    .refine((s) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: s })
        return true
      } catch {
        return false
      }
    })
    .default('UTC'),
  sidebar: z.enum(['full', 'compact']).default('full'),
  digestDays: z.union([z.literal(7), z.literal(14), z.literal(30)]).default(14),
  sort: z.enum(['priority', 'recent', 'due']).default('priority'),
})
export const policy = z.strictObject({
  maxActive: z.number().int().min(1).max(5000).default(32),
  maxPerActor: z.number().int().min(1).max(128).default(4),
  leaseSeconds: z.number().int().min(30).max(3600).default(300),
  reproduction: z.boolean().default(false),
  humanReview: z.boolean().default(true),
  allowAgents: z.boolean().default(true),
  allowPlanning: z.boolean().default(false),
  dailyTokens: z.number().int().min(0).max(1_000_000_000).default(0),
  dailyCents: z.number().int().min(0).max(100_000_000).default(0),
  pause: z.boolean().default(false),
  retentionDays: z.number().int().min(30).max(730).default(90),
})
export type Policy = z.infer<typeof policy>
export const tables = [
  `CREATE TABLE IF NOT EXISTS meta (id TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS projects (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, goal TEXT NOT NULL, source TEXT, status TEXT NOT NULL,
 max_active INTEGER NOT NULL, budget INTEGER NOT NULL, spent INTEGER NOT NULL DEFAULT 0,
 version INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, updated INTEGER NOT NULL, author TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS tasks (
 id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL, brief TEXT NOT NULL,
 acceptance TEXT NOT NULL, priority INTEGER NOT NULL, deadline INTEGER, skill TEXT, source TEXT, suite TEXT,
 needs_review INTEGER NOT NULL, tokens INTEGER NOT NULL, cents INTEGER NOT NULL, max_attempts INTEGER NOT NULL,
 state TEXT NOT NULL, unmet INTEGER NOT NULL DEFAULT 0 CHECK(unmet>=0), version INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, ready_at INTEGER NOT NULL,
 session TEXT, assignee TEXT, result TEXT, reason TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, author TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ready ON tasks(project,state,unmet,priority DESC,(deadline IS NULL),deadline,ready_at)`,
  `CREATE INDEX IF NOT EXISTS by_state ON tasks(state,updated DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS assigned_session ON tasks(session) WHERE session IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS by_suite ON tasks(project,suite)`,
  `CREATE TABLE IF NOT EXISTS edges(task TEXT REFERENCES tasks(id), requires TEXT REFERENCES tasks(id), PRIMARY KEY(task,requires), CHECK(task<>requires))`,
  `CREATE INDEX IF NOT EXISTS children ON edges(requires,task)`,
  // Materialize only the count of unfinished prerequisites. The full set and its
  // versions are checked at every lease and approval, independently of this index.
  `CREATE TRIGGER IF NOT EXISTS dependency_added AFTER INSERT ON edges
 WHEN NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id=NEW.requires AND t.state='accepted' AND t.result IS NOT NULL)
 BEGIN UPDATE tasks SET unmet=unmet+1 WHERE id=NEW.task; END`,
  `CREATE TRIGGER IF NOT EXISTS dependency_changed AFTER UPDATE OF state,result ON tasks
 WHEN (OLD.state='accepted' AND OLD.result IS NOT NULL) <> (NEW.state='accepted' AND NEW.result IS NOT NULL)
 BEGIN UPDATE tasks SET unmet=unmet+CASE WHEN NEW.state='accepted' AND NEW.result IS NOT NULL THEN -1 ELSE 1 END
 WHERE id IN (SELECT task FROM edges WHERE requires=NEW.id); END`,
  `CREATE TABLE IF NOT EXISTS inputs(task TEXT REFERENCES tasks(id), note TEXT NOT NULL, PRIMARY KEY(task,note))`,
  `CREATE INDEX IF NOT EXISTS consumers ON inputs(note,task)`,
  `CREATE TABLE IF NOT EXISTS sessions(
 id TEXT PRIMARY KEY, project TEXT NOT NULL, task TEXT NOT NULL, actor TEXT NOT NULL, agent_name TEXT NOT NULL, contributor TEXT NOT NULL,
 state TEXT NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
 tokens INTEGER NOT NULL DEFAULT 0, cents INTEGER NOT NULL DEFAULT 0, reserved_tokens INTEGER NOT NULL, reserved_cents INTEGER NOT NULL,
 input_digest TEXT NOT NULL, inputs TEXT NOT NULL, last_note TEXT, next_step TEXT, attempt INTEGER NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_lease ON sessions(task) WHERE state='active'`,
  `CREATE INDEX IF NOT EXISTS leases ON sessions(state,expires)`,
  `CREATE INDEX IF NOT EXISTS actor_recent ON sessions(actor,updated DESC)`,
  `CREATE INDEX IF NOT EXISTS actor_lease ON sessions(actor,state)`,
  `CREATE INDEX IF NOT EXISTS project_lease ON sessions(project,state)`,
  `CREATE INDEX IF NOT EXISTS reservations ON sessions(state,project,reserved_cents,cents,reserved_tokens,tokens) WHERE state='active'`,
  `CREATE INDEX IF NOT EXISTS task_sessions ON sessions(task,created DESC)`,
  `CREATE INDEX IF NOT EXISTS recent_sessions ON sessions(project,updated DESC)`,
  `CREATE TABLE IF NOT EXISTS checkpoints(id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id),
 task TEXT NOT NULL, progress TEXT NOT NULL, next_step TEXT NOT NULL, created INTEGER NOT NULL, kind TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS checkpoints_task ON checkpoints(task,created DESC)`,
  `CREATE TABLE IF NOT EXISTS notes(id TEXT NOT NULL, version INTEGER NOT NULL, project TEXT, owner TEXT NOT NULL, title TEXT NOT NULL,
 body TEXT NOT NULL, digest TEXT NOT NULL, source TEXT, author TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(id,version))`,
  `CREATE INDEX IF NOT EXISTS scoped_notes ON notes(project,owner,created DESC)`,
  `CREATE TABLE IF NOT EXISTS suites(id TEXT PRIMARY KEY, project TEXT NOT NULL, slug TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL,
 definition TEXT NOT NULL,digest TEXT NOT NULL, author TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(project,slug,version))`,
  `CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, project TEXT NOT NULL, task TEXT, session TEXT, subject TEXT NOT NULL, revision TEXT NOT NULL,
 suite TEXT, suite_version INTEGER, verdict TEXT NOT NULL, body TEXT NOT NULL, artifact TEXT NOT NULL, created INTEGER NOT NULL, actor TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS run_order ON runs(project,created DESC)`,
  `CREATE INDEX IF NOT EXISTS task_runs ON runs(task,created DESC)`,
  `CREATE TABLE IF NOT EXISTS task_reproduction(task TEXT PRIMARY KEY REFERENCES tasks(id))`,
  `CREATE TABLE IF NOT EXISTS session_subjects(session TEXT PRIMARY KEY REFERENCES sessions(id),subject TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reproductions(
    run TEXT PRIMARY KEY REFERENCES runs(id), task TEXT NOT NULL REFERENCES tasks(id), project TEXT NOT NULL,
    submitted INTEGER NOT NULL, session TEXT, attempts INTEGER NOT NULL DEFAULT 0,
    outcome TEXT, observed TEXT, method TEXT, finished INTEGER,
    CHECK(outcome IN ('matched','mismatch','unresolved') OR outcome IS NULL))`,
  `CREATE INDEX IF NOT EXISTS pending_reproduction ON reproductions(project,submitted) WHERE outcome IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS checking_session ON reproductions(session) WHERE session IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS reproduction_attempts(session TEXT PRIMARY KEY REFERENCES sessions(id),run TEXT NOT NULL REFERENCES runs(id))`,
  `CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY, task TEXT NOT NULL, run TEXT NOT NULL, decision TEXT NOT NULL,
 reason TEXT NOT NULL, actor TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(run))`,
  `CREATE TABLE IF NOT EXISTS events(
 seq INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT, private_to TEXT, actor TEXT NOT NULL, name TEXT NOT NULL,
 kind TEXT NOT NULL, ref TEXT NOT NULL, detail TEXT NOT NULL, created INTEGER NOT NULL, request TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS feed ON events(project,seq DESC)`,
  `CREATE INDEX IF NOT EXISTS event_time ON events(created)`,
  `CREATE TABLE IF NOT EXISTS requests(actor TEXT NOT NULL, key TEXT NOT NULL, authority TEXT NOT NULL, fingerprint TEXT NOT NULL, response TEXT NOT NULL,
 created INTEGER NOT NULL, PRIMARY KEY(actor,key))`,
  `CREATE INDEX IF NOT EXISTS request_time ON requests(created)`,
  `CREATE TABLE IF NOT EXISTS usage(day TEXT PRIMARY KEY, tokens INTEGER NOT NULL, cents INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS expenses(id TEXT PRIMARY KEY, at INTEGER, project TEXT NOT NULL, task TEXT NOT NULL, tokens INTEGER, cents INTEGER)`,
  `CREATE INDEX IF NOT EXISTS expense_time ON expenses(at)`,
  `CREATE TABLE IF NOT EXISTS activity_bins(day TEXT NOT NULL, project TEXT NOT NULL, event TEXT NOT NULL, count INTEGER NOT NULL,
 PRIMARY KEY(day,project,event))`,
]
export function migrate(db: Sql, org: string) {
  db.transaction(() => {
    for (const stmt of tables) db.query(stmt)
    db.query("INSERT OR IGNORE INTO meta(id,value) VALUES('org',?)", org)
    check(
      db.query("SELECT value FROM meta WHERE id='org'")[0]?.value === org,
      403,
      'wrong_workspace',
      'Workspace is unavailable.',
    )
  })
}
