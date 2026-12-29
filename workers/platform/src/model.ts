import { incidentTables } from './incident-schema'
import { builtinSkill } from '../shared/builtin'
import { readerTables } from './reader-schema'
import { readerSkill } from '../shared/reading'
import { builtinTables } from './builtin-schema'
import { metricTables, metricTriggers } from './meter'
import { effectTables } from './effect-schema'
import { streamTables } from './stream-schema'
import { workflowTables } from './workflow-schema'
import { startLibrary } from './library-schema'
import { searchTables, startSearch } from './search-schema'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { cues, defaultSounds } from '../shared/cues'

export type Capability =
  'read' | 'work' | 'plan' | 'verify' | 'witness' | 'propose' | 'observe' | 'invoke' | 'deliver'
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
  grantVersion?: number
  surface?: 'ui' | 'api' | 'mcp'
  release?: string
  project?: string
  expires: number
  personal?: boolean
  sponsor?: string
  subject?: string
  gateway?: {
    listed: boolean
    registeredEndpoint: boolean
    read: boolean
    write: boolean
    pinned: string[]
    slug: string
  }
}
export type Command = { op: string; key?: string; input?: Record<string, unknown> }
import type { Row, Sql } from './storage'
export type { Row, Sql, Atom } from './storage'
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
    .enum([
      'overview',
      'projects',
      'work',
      'workflows',
      'library',
      'sessions',
      'handoffs',
      'review',
      'notes',
      'activity',
    ])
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
      incidents: z.enum(cues).default(defaultSounds.incidents),
    })
    .default(defaultSounds),
  volume: z.number().int().min(0).max(100).default(38),
  notify: z
    .array(z.enum(['review', 'blocked', 'accepted', 'handoff', 'updates', 'incidents']))
    .max(6)
    .default(['review', 'blocked', 'accepted', 'handoff', 'incidents']),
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
  readersPerDay: z.number().int().min(0).max(5000).default(0),
  builtinsPerDay: z.number().int().min(0).max(50000).default(0),
  voiceMinutes: z.number().int().min(0).max(480).default(0),
  dailyTokens: z.number().int().min(0).max(1_000_000_000).default(0),
  dailyCents: z.number().int().min(0).max(100_000_000).default(0),
  pause: z.boolean().default(false),
  retentionDays: z.number().int().min(30).max(730).default(90),
})
export type Policy = z.infer<typeof policy>
// Keep the availability summary proportional to distinct resource sets.
// This is a read projection only. Dispatch checks the actual tasks, dependency
// versions and exclusive locks atomically, regardless of the projection.
const eligible = (p: string) =>
  `${p}.skill IS NOT '${builtinSkill}' AND ${p}.skill IS NOT '${readerSkill}' AND ${p}.state='queued' AND ${p}.unmet=0 AND ${p}.attempts<${p}.max_attempts`
const keysFor = (p: string) => `coalesce((SELECT resources FROM task_resources WHERE task=${p}.id),'[]')`
const addReady = (project: string, resources: string, at: string) => `
 INSERT INTO ready_totals VALUES(${project},${resources},1,${at})
 ON CONFLICT(project,resources) DO UPDATE SET n=n+1,latest=max(latest,excluded.latest);`
const removeReady = (project: string, resources: string) => `
 UPDATE ready_totals SET n=n-1 WHERE project=${project} AND resources=${resources};
 DELETE FROM ready_totals WHERE project=${project} AND resources=${resources} AND n=0;`
const queuedResource = (p: string) =>
  `EXISTS(SELECT 1 FROM tasks t WHERE t.id=${p}.task AND ${eligible('t')})`
const resourceAt = (p: string) => `(SELECT ready_at FROM tasks WHERE id=${p}.task)`
const availability = [
  `CREATE TABLE IF NOT EXISTS ready_totals(
   project TEXT NOT NULL, resources TEXT NOT NULL, n INTEGER NOT NULL CHECK(n>=0), latest INTEGER NOT NULL, PRIMARY KEY(project,resources))`,
  `CREATE TRIGGER IF NOT EXISTS queue_insert AFTER INSERT ON tasks WHEN ${eligible('NEW')} BEGIN ${addReady('NEW.project', keysFor('NEW'), 'NEW.ready_at')} END`,
  `CREATE TRIGGER IF NOT EXISTS queue_enter AFTER UPDATE OF state,unmet,attempts,max_attempts ON tasks
    WHEN NOT (${eligible('OLD')}) AND ${eligible('NEW')} BEGIN ${addReady('NEW.project', keysFor('NEW'), 'NEW.ready_at')} END`,
  `CREATE TRIGGER IF NOT EXISTS queue_leave AFTER UPDATE OF state,unmet,attempts,max_attempts ON tasks
    WHEN ${eligible('OLD')} AND NOT (${eligible('NEW')}) BEGIN ${removeReady('OLD.project', keysFor('OLD'))} END`,
  `CREATE TRIGGER IF NOT EXISTS queue_time AFTER UPDATE OF ready_at ON tasks
    WHEN ${eligible('OLD')} AND ${eligible('NEW')} AND OLD.ready_at<NEW.ready_at
    BEGIN UPDATE ready_totals SET latest=max(latest,NEW.ready_at) WHERE project=NEW.project AND resources=${keysFor('NEW')}; END`,
  `CREATE TRIGGER IF NOT EXISTS queue_resources AFTER INSERT ON task_resources
    WHEN ${queuedResource('NEW')} BEGIN ${removeReady('NEW.project', "'[]'")} ${addReady('NEW.project', 'NEW.resources', resourceAt('NEW'))} END`,
  `CREATE TRIGGER IF NOT EXISTS queue_unbind AFTER DELETE ON task_resources
    WHEN ${queuedResource('OLD')} BEGIN ${removeReady('OLD.project', 'OLD.resources')} ${addReady('OLD.project', "'[]'", resourceAt('OLD'))} END`,
]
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
  // Indexed heads for narrow queues. Only eligible work needs an entry.
  `CREATE INDEX IF NOT EXISTS ready_skill ON tasks(project,skill,priority DESC,(deadline IS NULL),deadline,ready_at)
    WHERE state='queued' AND unmet=0 AND attempts<max_attempts`,
  `CREATE INDEX IF NOT EXISTS ready_profile ON tasks(project,skill,suite,priority DESC,(deadline IS NULL),deadline,ready_at)
    WHERE state='queued' AND unmet=0 AND attempts<max_attempts AND suite IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS by_state ON tasks(state,updated DESC)`,
  `CREATE INDEX IF NOT EXISTS project_graph ON tasks(project)`,
  `CREATE INDEX IF NOT EXISTS project_recent ON tasks(project,updated DESC,id)`,
  `CREATE INDEX IF NOT EXISTS project_priority ON tasks(project,priority DESC,ready_at,id) WHERE state='queued' AND unmet=0 AND attempts<max_attempts`,
  `CREATE UNIQUE INDEX IF NOT EXISTS assigned_session ON tasks(session) WHERE session IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS suite_tasks ON tasks(project,suite,id) WHERE suite IS NOT NULL`,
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
  `CREATE TABLE IF NOT EXISTS task_resources(
   task TEXT PRIMARY KEY REFERENCES tasks(id), project TEXT NOT NULL, resources TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS project_resources ON task_resources(project)`,
  ...availability,
  ...workflowTables,
  ...builtinTables,
  ...readerTables,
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
  // One global row and one per project. Keep reservations and active counts
  // transactionally aligned even when a mass interruption skips the hot path.
  `CREATE TABLE IF NOT EXISTS reservations_live(
    scope TEXT PRIMARY KEY, active INTEGER NOT NULL CHECK(active>=0),
    tokens INTEGER NOT NULL CHECK(tokens>=0), cents INTEGER NOT NULL CHECK(cents>=0))`,
  `CREATE TRIGGER IF NOT EXISTS reserve_session AFTER INSERT ON sessions WHEN NEW.state='active'
    BEGIN
    INSERT INTO reservations_live VALUES
       ('',1,NEW.reserved_tokens-NEW.tokens,NEW.reserved_cents-NEW.cents),
       (NEW.project,1,NEW.reserved_tokens-NEW.tokens,NEW.reserved_cents-NEW.cents)
    ON CONFLICT(scope) DO UPDATE SET active=active+1,tokens=tokens+excluded.tokens,cents=cents+excluded.cents;
    END`,
  `CREATE TRIGGER IF NOT EXISTS spend_session AFTER UPDATE OF tokens,cents ON sessions
   WHEN OLD.state='active' AND NEW.state='active' AND (OLD.tokens<>NEW.tokens OR OLD.cents<>NEW.cents)
    BEGIN
    UPDATE reservations_live SET tokens=tokens+OLD.tokens-NEW.tokens,cents=cents+OLD.cents-NEW.cents
      WHERE scope IN ('',OLD.project);
    END`,
  `CREATE TRIGGER IF NOT EXISTS close_session AFTER UPDATE OF state ON sessions
   WHEN OLD.state='active' AND NEW.state<>'active'
    BEGIN
    UPDATE reservations_live SET active=active-1,tokens=tokens-OLD.reserved_tokens+OLD.tokens,
     cents=cents-OLD.reserved_cents+OLD.cents WHERE scope IN ('',OLD.project);
    END`,
  `CREATE TABLE IF NOT EXISTS active_resources(
      project TEXT NOT NULL, resource TEXT NOT NULL,task TEXT NOT NULL,session TEXT NOT NULL REFERENCES sessions(id),
      PRIMARY KEY(project,resource))`,
  `CREATE INDEX IF NOT EXISTS owned_resources ON active_resources(session)`,
  `CREATE TABLE IF NOT EXISTS guidance(
    session TEXT NOT NULL REFERENCES sessions(id), version INTEGER NOT NULL,kind TEXT NOT NULL,
    actor TEXT NOT NULL, name TEXT NOT NULL,message TEXT NOT NULL,created INTEGER NOT NULL,acknowledged INTEGER,
    PRIMARY KEY(session,version))`,
  `CREATE TABLE IF NOT EXISTS tool_calls(
    id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),task TEXT NOT NULL REFERENCES tasks(id),
    session TEXT NOT NULL REFERENCES sessions(id),requester TEXT NOT NULL,tool TEXT NOT NULL,target TEXT NOT NULL,
    args TEXT NOT NULL,reason TEXT NOT NULL,initial_hash TEXT NOT NULL,
    decision TEXT,reviewer TEXT,reviewed INTEGER,resolved_args TEXT,hash TEXT,
    state TEXT NOT NULL,version INTEGER NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,expires INTEGER NOT NULL,
    started INTEGER,effect TEXT,evidence TEXT,resolver TEXT,resolution TEXT,resolved INTEGER)`,
  `CREATE INDEX IF NOT EXISTS tool_pending ON tool_calls(expires) WHERE state IN ('pending','approved')`,
  `CREATE INDEX IF NOT EXISTS tool_task ON tool_calls(task,updated DESC)`,
  `CREATE INDEX IF NOT EXISTS tool_session ON tool_calls(session,created DESC)`,
  `CREATE INDEX IF NOT EXISTS tool_project ON tool_calls(project,state,updated DESC)`,
  `CREATE INDEX IF NOT EXISTS tool_recent ON tool_calls(state,updated DESC)`,
  `CREATE INDEX IF NOT EXISTS held_targets ON tool_calls(project,task) WHERE state IN ('started','unknown')`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_tool_per_session ON tool_calls(session)
    WHERE state IN ('pending','approved','started','unknown')`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_use_per_target ON tool_calls(project,tool,target)
    WHERE state IN ('started','unknown')`,
  `CREATE TABLE IF NOT EXISTS tool_alerts(id TEXT PRIMARY KEY REFERENCES tool_calls(id))`,
  `CREATE TRIGGER IF NOT EXISTS interrupted_tool_alert AFTER UPDATE OF state ON tool_calls
    WHEN OLD.state='started' AND NEW.state='unknown' AND NEW.evidence IS NULL
    BEGIN INSERT OR IGNORE INTO tool_alerts VALUES(NEW.id); END`,
  `CREATE TRIGGER IF NOT EXISTS close_session_tools AFTER UPDATE OF state ON sessions
    WHEN OLD.state='active' AND NEW.state<>'active'
    BEGIN
      UPDATE tool_calls SET state=CASE state WHEN 'started' THEN 'unknown' ELSE 'cancelled' END,
        version=version+1,updated=NEW.updated WHERE session=OLD.id AND state IN ('pending','approved','started');
      DELETE FROM active_resources WHERE session=OLD.id AND NOT EXISTS (
        SELECT 1 FROM tool_calls WHERE session=OLD.id AND state='unknown');
    END`,
  `CREATE TABLE IF NOT EXISTS checkpoints(id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id),
 task TEXT NOT NULL, progress TEXT NOT NULL, next_step TEXT NOT NULL, created INTEGER NOT NULL, kind TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS checkpoints_session ON checkpoints(session)`,
  `CREATE INDEX IF NOT EXISTS checkpoints_task ON checkpoints(task,created DESC)`,
  `CREATE TABLE IF NOT EXISTS notes(id TEXT NOT NULL, version INTEGER NOT NULL, project TEXT, owner TEXT NOT NULL, title TEXT NOT NULL,
 body TEXT NOT NULL, digest TEXT NOT NULL, source TEXT, author TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(id,version))`,
  `CREATE INDEX IF NOT EXISTS scoped_notes ON notes(project,owner,created DESC)`,
  `CREATE TABLE IF NOT EXISTS proposals(
    id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),title TEXT NOT NULL,reason TEXT NOT NULL,
    actor TEXT NOT NULL,sponsor TEXT NOT NULL,subject TEXT,state TEXT NOT NULL,version INTEGER NOT NULL,
    digest TEXT NOT NULL,rule INTEGER NOT NULL,quorum INTEGER NOT NULL,gate TEXT,gate_version INTEGER,goal_digest TEXT NOT NULL,
    inverse_of TEXT REFERENCES proposals(id),created INTEGER NOT NULL,updated INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS project_proposals ON proposals(project,state,updated DESC)`,
  `CREATE INDEX IF NOT EXISTS sponsor_proposals ON proposals(sponsor,state)`,
  `CREATE TABLE IF NOT EXISTS proposal_edits(
    proposal TEXT REFERENCES proposals(id), note TEXT NOT NULL,base INTEGER NOT NULL,base_digest TEXT NOT NULL,
    title TEXT NOT NULL,body TEXT NOT NULL,source TEXT,digest TEXT NOT NULL,run TEXT,verdict TEXT,
    PRIMARY KEY(proposal,note), FOREIGN KEY(note,base) REFERENCES notes(id,version))`,
  `CREATE INDEX IF NOT EXISTS proposed_note ON proposal_edits(note,proposal)`,
  `CREATE TABLE IF NOT EXISTS proposal_log(
    proposal TEXT REFERENCES proposals(id),version INTEGER NOT NULL,action TEXT NOT NULL,
    actor TEXT NOT NULL,name TEXT NOT NULL,reason TEXT NOT NULL,digest TEXT NOT NULL,created INTEGER NOT NULL,
    PRIMARY KEY(proposal,version))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS peer_approval ON proposal_log(proposal,actor) WHERE action='approve'`,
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
  `CREATE INDEX IF NOT EXISTS reproduction_task ON reproductions(task)`,
  `CREATE INDEX IF NOT EXISTS pending_reproduction ON reproductions(project,submitted) WHERE outcome IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS checking_session ON reproductions(session) WHERE session IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS reproduction_attempts(session TEXT PRIMARY KEY REFERENCES sessions(id),run TEXT NOT NULL REFERENCES runs(id))`,
  `CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY, task TEXT NOT NULL, run TEXT NOT NULL, decision TEXT NOT NULL,
 reason TEXT NOT NULL, actor TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(run))`,
  `CREATE TABLE IF NOT EXISTS rollouts(
    id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),task TEXT NOT NULL REFERENCES tasks(id),
    run TEXT NOT NULL REFERENCES runs(id),build TEXT NOT NULL,title TEXT NOT NULL,stage TEXT NOT NULL,
    version INTEGER NOT NULL,snapshot TEXT NOT NULL,contract_digest TEXT NOT NULL,head TEXT NOT NULL,
    due INTEGER,created INTEGER NOT NULL,updated INTEGER NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS rollout_build ON rollouts(project,build) WHERE stage NOT IN ('halted','complete')`,
  `CREATE INDEX IF NOT EXISTS rollout_deadline ON rollouts(due) WHERE due IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS rollout_project ON rollouts(project,updated DESC,id)`,
  `CREATE INDEX IF NOT EXISTS rollout_task ON rollouts(task,updated DESC,id)`,
  `CREATE TABLE IF NOT EXISTS rollout_log(
    rollout TEXT REFERENCES rollouts(id),version INTEGER NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,name TEXT NOT NULL,
    stage TEXT NOT NULL,evidence TEXT NOT NULL,measurement TEXT,previous TEXT,digest TEXT NOT NULL,created INTEGER NOT NULL,snapshotDigest TEXT NOT NULL,
    PRIMARY KEY(rollout,version))`,
  `CREATE TABLE IF NOT EXISTS rollout_watch(
    key TEXT NOT NULL, rollout TEXT NOT NULL REFERENCES rollouts(id), PRIMARY KEY(key,rollout))`,
  `CREATE INDEX IF NOT EXISTS rollout_watch_owner ON rollout_watch(rollout)`,
  ...['tasks', 'projects', 'proposals', 'notes'].map(
    (table) =>
      `CREATE TRIGGER IF NOT EXISTS check_rollout_${table} AFTER ${table === 'notes' ? 'INSERT' : 'UPDATE OF version'} ON ${table}
    WHEN EXISTS (SELECT 1 FROM rollout_watch WHERE key=NEW.id)
    BEGIN UPDATE rollouts SET due=1 WHERE id IN (SELECT rollout FROM rollout_watch WHERE key=NEW.id)
      AND stage NOT IN ('halted','complete'); END`,
  ),
  `CREATE TABLE IF NOT EXISTS events(
 seq INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT, private_to TEXT, actor TEXT NOT NULL, name TEXT NOT NULL,
 kind TEXT NOT NULL, ref TEXT NOT NULL, detail TEXT NOT NULL, created INTEGER NOT NULL, request TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS feed ON events(project,seq DESC)`,
  `CREATE INDEX IF NOT EXISTS event_time ON events(created)`,
  ...streamTables,
  ...effectTables,
  // Keep the high-water mark even after content expires. A stale sender
  // cannot silently replace an erased page or reopen a sealed conversation.
  `CREATE TABLE IF NOT EXISTS session_logs(session TEXT PRIMARY KEY REFERENCES sessions(id),
    project TEXT NOT NULL, cursor INTEGER NOT NULL, sealed INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS log_segments(
    id INTEGER PRIMARY KEY AUTOINCREMENT,session TEXT NOT NULL REFERENCES session_logs(session),
    project TEXT NOT NULL,seq INTEGER NOT NULL,kind TEXT NOT NULL,content TEXT NOT NULL,importance INTEGER NOT NULL,
    paths TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,UNIQUE(session,seq))`,
  `CREATE INDEX IF NOT EXISTS log_time ON log_segments(expires)`,
  `CREATE INDEX IF NOT EXISTS project_log ON log_segments(project,id DESC)`,
  `CREATE TABLE IF NOT EXISTS log_files(project TEXT NOT NULL,path TEXT NOT NULL,
    segment INTEGER NOT NULL REFERENCES log_segments(id) ON DELETE CASCADE,PRIMARY KEY(project,path,segment))`,
  `CREATE INDEX IF NOT EXISTS log_parent ON log_files(segment)`,
  `CREATE TABLE IF NOT EXISTS requests(actor TEXT NOT NULL, key TEXT NOT NULL, authority TEXT NOT NULL, fingerprint TEXT NOT NULL, response TEXT NOT NULL,
 created INTEGER NOT NULL, PRIMARY KEY(actor,key))`,
  `CREATE INDEX IF NOT EXISTS request_time ON requests(created)`,
  `CREATE TABLE IF NOT EXISTS voice_meter(actor TEXT NOT NULL,id TEXT NOT NULL,day TEXT NOT NULL,created INTEGER NOT NULL,seconds INTEGER NOT NULL,PRIMARY KEY(actor,id))`,
  `CREATE INDEX IF NOT EXISTS voice_window ON voice_meter(day,seconds)`,
  `CREATE INDEX IF NOT EXISTS voice_person ON voice_meter(actor,created)`,
  `CREATE INDEX IF NOT EXISTS voice_cleanup ON voice_meter(created)`,
  `CREATE TABLE IF NOT EXISTS usage(day TEXT PRIMARY KEY, tokens INTEGER NOT NULL, cents INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS expenses(id TEXT PRIMARY KEY, at INTEGER, project TEXT NOT NULL, task TEXT NOT NULL, tokens INTEGER, cents INTEGER)`,
  `CREATE INDEX IF NOT EXISTS expense_time ON expenses(at)`,
  `CREATE INDEX IF NOT EXISTS submitted_runs ON runs(session) WHERE session IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS deliveries(
    run TEXT PRIMARY KEY REFERENCES runs(id),session TEXT NOT NULL UNIQUE REFERENCES sessions(id),
    grant_version INTEGER, actor TEXT NOT NULL,request TEXT NOT NULL,
    checkpoint TEXT NOT NULL UNIQUE REFERENCES checkpoints(id),expense TEXT UNIQUE REFERENCES expenses(id),
    FOREIGN KEY(actor,request) REFERENCES requests(actor,key) DEFERRABLE INITIALLY DEFERRED)`,
  // Resolving the deferred delivery reference must seek one (actor, key)
  // when the receipt is inserted, even with millions of old deliveries.
  `CREATE INDEX IF NOT EXISTS request_delivery ON deliveries(actor,request)`,
  `CREATE TABLE IF NOT EXISTS activity_bins(day TEXT NOT NULL, project TEXT NOT NULL, event TEXT NOT NULL, count INTEGER NOT NULL,
 PRIMARY KEY(day,project,event))`,
  ...metricTables,
  ...incidentTables,
  ...metricTriggers,
]
export function migrate(db: Sql, org: string) {
  db.transaction(() => {
    for (const stmt of tables) db.query(stmt)
    // Refresh older availability triggers before creating the first reader.
    // Existing rows cannot use this new reserved skill.
    if (!db.query("SELECT 1 FROM meta WHERE id='reader_clock_v1'")[0]) {
      for (const sql of availability) {
        const trigger = /CREATE TRIGGER IF NOT EXISTS (queue_[a-z_]+)/.exec(sql)?.[1]
        if (trigger) {
          db.query('DROP TRIGGER IF EXISTS ' + trigger)
          db.query(sql)
        }
      }
      db.query("INSERT INTO meta(id,value) VALUES('reader_clock_v1','true')")
    }
    startLibrary(db)
    for (const stmt of searchTables) db.query(stmt)
    // Older workspaces always released resources at lease loss. Preserve
    // reservations until any in-flight tool has been reconciled instead.
    db.query('DROP TRIGGER IF EXISTS release_resources')
    db.query("INSERT OR IGNORE INTO meta(id,value) VALUES('org',?)", org)
    check(
      db.query("SELECT value FROM meta WHERE id='org'")[0]?.value === org,
      403,
      'wrong_workspace',
      'Workspace is unavailable.',
    )
    startSearch(db)
    if (!db.query("SELECT 1 FROM meta WHERE id='ready_totals_v1'")[0]) {
      db.query(`INSERT INTO ready_totals SELECT t.project,coalesce(r.resources,'[]'),count(*),max(t.ready_at)
         FROM tasks t LEFT JOIN task_resources r ON r.task=t.id WHERE ${eligible('t')}
         GROUP BY t.project,coalesce(r.resources,'[]')`)
      db.query("INSERT INTO meta(id,value) VALUES('ready_totals_v1','true')")
    }
    if (!db.query("SELECT 1 FROM reservations_live WHERE scope=''")[0]) {
      db.query(`INSERT INTO reservations_live
        SELECT '',count(*),coalesce(sum(reserved_tokens-tokens),0),coalesce(sum(reserved_cents-cents),0)
        FROM sessions WHERE state='active'`)
      db.query(`INSERT INTO reservations_live
        SELECT project,count(*),sum(reserved_tokens-tokens),sum(reserved_cents-cents)
        FROM sessions WHERE state='active' GROUP BY project`)
    }
  })
}
