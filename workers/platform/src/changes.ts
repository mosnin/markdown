// Immutable review branches for shared project notes. Candidates carry a
// compare-and-swap base. Even an undo is a new proposal with new approvals.
import { z } from 'zod'
import {
  canonical,
  check,
  description,
  digest,
  id,
  newId,
  pageSize,
  parse,
  slug,
  title,
  urn,
  version,
  type Row,
} from './model'
import type { Context } from './context'
import { noteFor } from './planning'
import { content, revisionText } from './library-content'
import { grade, resolveSuite } from './verification'
const rulesSchema = z.strictObject({
  protected: z.boolean().default(false),
  allowAgents: z.boolean().default(false),
  approvals: z.number().int().min(1).max(5).default(1),
  suite: slug.nullable().default(null),
})
const editSchema = z.strictObject({
  note: id,
  base: version,
  title: title.optional(),
  source: urn.nullable().optional(),
  body: content.optional(),
  edits: z
    .array(z.strictObject({ find: z.string().min(1).max(10000), replace: z.string().max(10000) }))
    .min(1)
    .max(32)
    .optional(),
})
const stageSchema = z.strictObject({
  project: id,
  title,
  reason: description,
  changes: z.array(editSchema).min(1).max(12),
})
const decision = z.strictObject({
  id,
  expected: version,
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  reason: description,
  action: z.enum(['approve', 'return', 'comment', 'withdraw', 'promote', 'undo']),
})
const projectGoal = (p: Row) => digest(canonical({ goal: p.goal, source: p.source }))
const signature = (n: Row) => digest(canonical({ title: n.title, body: n.body, source: n.source }))
const keyFor = (project: string) => 'change.rules:' + project
const manages = (c: Context, p: Row) => c.human && (c.manager || p.author === c.actor.actor)
export function rules(c: Context, project: string) {
  const p = c.project(project)
  const saved = c.setting(keyFor(project))
  return { project, version: saved.version, ...rulesSchema.parse(saved.data), manager: manages(c, p) }
}
export function setRules(c: Context, body: unknown) {
  c.requireHuman()
  const a = parse(
    z.strictObject({ project: id, expected: z.number().int().nonnegative(), values: rulesSchema }),
    body,
  )
  const p = c.project(a.project, true)
  check(manages(c, p), 403, 'forbidden', 'Project owners and workspace administrators manage note review.')
  if (a.values.suite) resolveSuite(c, p.id, a.values.suite)
  const before = rules(c, p.id)
  c.expected(before.version, a.expected)
  if (
    canonical(
      rulesSchema.parse({
        protected: before.protected,
        allowAgents: before.allowAgents,
        approvals: before.approvals,
        suite: before.suite,
      }),
    ) === canonical(a.values)
  )
    return before
  const result = c.set(keyFor(p.id), a.values, a.expected)
  c.event('change.rules', p.id, p.id, { version: result.version, ...a.values })
  return rules(c, p.id)
}

function applyEdit(note: Row, change: z.infer<typeof editSchema>) {
  check(
    !(change.body !== undefined && change.edits),
    400,
    'ambiguous_patch',
    'Supply either full text or exact edits.',
  )
  let body: string = change.body ?? note.body
  for (const edit of change.edits || []) {
    const at = body.indexOf(edit.find)
    check(
      at !== -1 && at === body.lastIndexOf(edit.find),
      409,
      'ambiguous_patch',
      'Each search must match exactly once in the current text.',
    )
    body = body.slice(0, at) + edit.replace + body.slice(at + edit.find.length)
    check(body.length <= 50000, 400, 'too_large', 'The result exceeds 50,000 characters.')
  }
  const next = {
    title: change.title ?? note.title,
    body: revisionText(body, note),
    source: change.source === undefined ? note.source : change.source,
  }
  const hash = signature(next)
  check(
    hash !== note.digest,
    400,
    'no_changes',
    'Each proposed revision must change the source, title or content.',
  )
  return { ...next, digest: hash, note: note.id, base: note.version, base_digest: note.digest }
}
function log(c: Context, r: Row, action: string, reason: string) {
  c.query(
    'INSERT INTO proposal_log VALUES(?,?,?,?,?,?,?,?)',
    r.id,
    r.version,
    action,
    c.actor.actor,
    c.actor.name,
    reason,
    r.digest,
    c.now,
  )
  c.event('change.' + action, r.id, r.project, { version: r.version, state: r.state, files: r.count })
}
function stage(c: Context, a: z.infer<typeof stageSchema>, inverse?: string) {
  const project = c.project(a.project, true)
  const rule = rules(c, project.id)
  if (!c.human) {
    c.permit('propose')
    check(rule.allowAgents, 403, 'proposals_off', 'Agent proposals are disabled for this project.')
    check(
      !c.one(
        "SELECT 1 FROM proposals WHERE sponsor=? AND state IN ('open','approved') AND project=? LIMIT 1 OFFSET 99",
        c.principal,
        project.id,
      ),
      409,
      'proposal_limit',
      'Resolve earlier proposals in this project first.',
    )
  }
  check(
    new Set(a.changes.map((x) => x.note)).size === a.changes.length,
    400,
    'duplicate_note',
    'Include each note once.',
  )
  const items = a.changes.map((edit) => {
    const n = noteFor(c, edit.note)
    check(n.project === a.project, 404, 'not_found', 'Choose a shared note in this project.')
    c.expected(n.version, edit.base)
    return applyEdit(n, edit)
  })
  check(
    new TextEncoder().encode(canonical(items)).length <= 300000,
    413,
    'too_large',
    'Use a smaller group of changes.',
  )
  const gate = rule.suite ? resolveSuite(c, project.id, rule.suite) : null
  const goal = projectGoal(project)
  const id = newId('chg')
  const hash = digest(
    canonical({
      org: c.actor.org,
      project: project.id,
      goal,
      rule: rule.version,
      gate: gate?.digest ?? null,
      title: a.title,
      reason: a.reason,
      changes: items.map((x) => [x.note, x.base, x.base_digest, x.digest]),
      inverse: inverse ?? null,
    }),
  )
  c.query(
    `INSERT INTO proposals VALUES(?,?,?,?,?,?,?,'open',1,?,?,?,?,?,?,?,?,?)`,
    id,
    project.id,
    a.title,
    a.reason,
    c.actor.actor,
    c.principal,
    c.actor.subject ?? null,
    hash,
    rule.version,
    rule.approvals,
    rule.suite,
    gate?.version ?? null,
    goal,
    inverse ?? null,
    c.now,
    c.now,
  )
  const checks = []
  for (const x of items) {
    // The runner cannot supply its own passing output. Grade the actual candidate
    // text stored below. A changed standard requires a fresh proposal and review.
    const test = gate
      ? grade(
          c,
          project.id,
          'urn:admetos:poggle:change:' + id + '.' + x.note,
          { output: x.body },
          gate,
          undefined,
          undefined,
          x.digest,
        )
      : null
    c.query(
      'INSERT INTO proposal_edits VALUES(?,?,?,?,?,?,?,?,?,?)',
      id,
      x.note,
      x.base,
      x.base_digest,
      x.title,
      x.body,
      x.source,
      x.digest,
      test?.run_id ?? null,
      test?.verdict ?? null,
    )
    if (test) checks.push({ note: x.note, run: test.run_id, verdict: test.verdict })
  }
  const result = {
    id,
    version: 1,
    state: 'open',
    digest: hash,
    project: project.id,
    count: items.length,
    quorum: rule.approvals,
    checks,
    ...(inverse ? { inverseOf: inverse } : {}),
  }
  log(c, result, 'requested', a.reason)
  return result
}
export function propose(c: Context, body: unknown) {
  return stage(c, parse(stageSchema, body))
}
function accessible(c: Context, id: string) {
  const r = c.must('SELECT * FROM proposals WHERE id=?', id)
  const p = c.project(r.project)
  return { r, p }
}
function assess(c: Context, id: string) {
  const { r, p } = accessible(c, id)
  const policy = rules(c, r.project)
  const items = c.query(
    `SELECT e.note,e.base,e.base_digest,e.title,e.source,e.digest,e.run,e.verdict,n.version current,n.digest current_digest
 FROM proposal_edits e JOIN notes n ON n.id=e.note AND n.version=(SELECT max(version) FROM notes WHERE id=e.note)
 WHERE e.proposal=? ORDER BY e.rowid`,
    r.id,
  )
  const promoted = ['promoted', 'undone'].includes(r.state)
  const drift = items.filter((i) =>
    promoted
      ? i.current !== i.base + 1 || i.current_digest !== i.digest
      : i.current !== i.base || i.current_digest !== i.base_digest,
  )
  const conflicts: string[] = []
  if (p.status !== 'active') conflicts.push('Project is inactive.')
  if (drift.length) conflicts.push('A note has a newer revision.')
  if (policy.version !== r.rule) conflicts.push('Review rules changed.')
  if (projectGoal(p) !== r.goal_digest) conflicts.push('Project requirements changed.')
  if (r.gate) {
    if (resolveSuite(c, p.id, r.gate).version !== r.gate_version) conflicts.push('The standard changed.')
    if (items.some((x) => x.verdict !== 'pass')) conflicts.push('A required check did not pass.')
  }
  const peers = c.query(
    "SELECT actor FROM proposal_log WHERE proposal=? AND action='approve' AND digest=?",
    r.id,
    r.digest,
  )
  const independent = c.human && ![r.actor, r.sponsor, r.subject].includes(c.actor.actor)
  const voted = peers.some((x) => x.actor === c.actor.actor)
  const pending = ['open', 'approved'].includes(r.state)
  const active = p.status === 'active',
    manager = manages(c, p)
  const can = {
    approve: independent && active && !voted && r.state === 'open' && !conflicts.length,
    return: independent && active && pending,
    withdraw: c.human && active && pending && (manager || [r.actor, r.sponsor].includes(c.actor.actor)),
    comment: c.human && active && pending,
    promote: manager && r.state === 'approved' && !conflicts.length && peers.length >= r.quorum,
    undo: manager && active && r.state === 'promoted' && !drift.length,
  }
  return { r, items, conflicts, can, approvals: peers.length }
}

export function decide(c: Context, body: unknown): Row {
  c.requireHuman()
  const a = parse(decision, body)
  const { r, items, conflicts, can, approvals } = assess(c, a.id)
  c.expected(r.version, a.expected)
  check(r.digest === a.digest, 409, 'proposal_changed', 'Reopen the exact change before acting.')
  if (a.action === 'approve' || a.action === 'promote')
    check(
      !conflicts.length,
      409,
      'stale_change',
      'Resolve the review conflicts in a new proposal.',
      conflicts,
    )
  check(
    can[a.action],
    403,
    'decision_denied',
    'Your role or the current review state does not permit this decision.',
  )
  if (a.action === 'undo') {
    const changes = items.map((x) => {
      const base = noteFor(c, x.note, x.base)
      return { note: x.note, base: x.current, title: base.title, source: base.source, body: base.body }
    })
    // The inverse must meet today's policy and cannot overwrite a later change.
    return stage(
      c,
      { project: r.project, title: ('Undo ' + r.title).slice(0, 180), reason: a.reason, changes },
      r.id,
    )
  }
  let state = r.state
  let affected = 0
  if (a.action === 'approve' && approvals + 1 >= r.quorum) state = 'approved'
  if (a.action === 'return') state = 'returned'
  if (a.action === 'withdraw') state = 'withdrawn'
  if (a.action === 'promote') {
    state = 'promoted'
    const edits = c.query('SELECT * FROM proposal_edits WHERE proposal=? ORDER BY rowid', r.id)
    check(
      edits.length > 0 && edits.length === items.length,
      409,
      'missing_edit',
      'The proposal is incomplete.',
    )
    for (const x of edits) {
      const head = noteFor(c, x.note)
      check(
        head.project === r.project &&
          head.version === x.base &&
          head.digest === x.base_digest &&
          signature(x) === x.digest,
        409,
        'stale_change',
        'A reviewed revision no longer matches.',
      )
      c.query(
        'INSERT INTO notes VALUES(?,?,?,?,?,?,?,?,?,?)',
        x.note,
        x.base + 1,
        r.project,
        head.owner,
        x.title,
        x.body,
        x.digest,
        x.source,
        r.actor,
        c.now,
      )
    }
    affected = c.invalidate(
      { project: r.project, notes: edits.map((x) => x.note) },
      'Reviewed notes changed',
    )
    if (r.inverse_of) {
      const original = accessible(c, r.inverse_of).r
      check(
        original.state === 'promoted' && original.project === r.project,
        409,
        'stale_change',
        'The original change has already been undone.',
      )
      c.query(
        "UPDATE proposals SET state='undone',version=version+1,updated=? WHERE id=?",
        c.now,
        original.id,
      )
      log(
        c,
        { ...original, version: original.version + 1, state: 'undone', count: items.length },
        'undone',
        r.id,
      )
    }
  }
  const result = {
    id: r.id,
    project: r.project,
    version: r.version + 1,
    state,
    digest: r.digest,
    count: items.length,
    affected,
  }
  c.query('UPDATE proposals SET state=?,version=version+1,updated=? WHERE id=?', state, c.now, r.id)
  log(c, result, a.action, a.reason)
  return result
}

export function changes(c: Context, body: unknown) {
  const a = parse(
    z.strictObject({
      project: id.optional(),
      note: id.optional(),
      state: z
        .enum(['pending', 'open', 'approved', 'returned', 'withdrawn', 'promoted', 'undone'])
        .optional(),
      limit: pageSize,
      offset: z.number().int().nonnegative().safe().default(0),
    }),
    body,
  )
  const p = c.projectFilter(a.project)
  if (a.note) {
    const n = noteFor(c, a.note)
    check(n.project && (!p || p === n.project), 404, 'not_found', 'Choose a shared project note.')
  }
  const rows = c.query(
    `SELECT r.id,r.project,r.title,r.version,r.state,r.actor,r.updated,r.created,r.quorum,r.gate,r.inverse_of,
 (SELECT count(*) FROM proposal_edits e WHERE e.proposal=r.id) count,
 (SELECT count(*) FROM proposal_log l WHERE l.proposal=r.id AND l.action='approve') approvals
 FROM proposals r WHERE 1=1 ${p ? 'AND r.project=?' : ''}
 ${a.state === 'pending' ? "AND r.state IN ('open','approved')" : a.state ? 'AND r.state=?' : ''}
 ${a.note ? 'AND r.id IN (SELECT proposal FROM proposal_edits WHERE note=?)' : ''}
 ORDER BY r.updated DESC,r.rowid DESC LIMIT ? OFFSET ?`,
    ...(p ? [p] : []),
    ...(a.state && a.state !== 'pending' ? [a.state] : []),
    ...(a.note ? [a.note] : []),
    a.limit + 1,
    a.offset,
  )
  return { items: rows.slice(0, a.limit), next: rows.length > a.limit ? a.offset + a.limit : null }
}
export function change(c: Context, body: unknown) {
  const a = parse(
    z.strictObject({
      id,
      note: id.optional(),
      before: version.optional(),
      limit: z.number().int().min(1).max(40).default(12),
    }),
    body,
  )
  const { r, items, can, approvals, conflicts } = assess(c, a.id)
  const history = c.query(
    'SELECT version,actor,name,action,reason,created FROM proposal_log WHERE proposal=? AND version<? ORDER BY version DESC LIMIT ?',
    r.id,
    a.before ?? 2147483647,
    a.limit + 1,
  )
  const result: Row = {
    id: r.id,
    title: r.title,
    project: r.project,
    version: r.version,
    state: r.state,
    digest: r.digest,
    quorum: r.quorum,
    actor: r.actor,
    authorName: c.one('SELECT name FROM proposal_log WHERE proposal=? AND version=1', r.id)?.name,
    gate: r.gate,
    gateVersion: r.gate_version,
    inverseOf: r.inverse_of,
    items,
    approvals,
    conflicts,
    can,
    created: r.created,
    reason: r.reason,
    history: history.slice(0, a.limit),
    before: history.length > a.limit ? history[a.limit - 1]!.version : null,
  }
  if (a.note)
    result.preview = c.must(
      'SELECT note,base,title,body,source,digest FROM proposal_edits WHERE proposal=? AND note=?',
      r.id,
      a.note,
    )
  return result
}
export function readRules(c: Context, body: unknown) {
  const a = parse(z.strictObject({ project: id.optional() }), body)
  const p = c.projectFilter(a.project)
  check(p, 400, 'project_required', 'Choose a project first.')
  return rules(c, p)
}
