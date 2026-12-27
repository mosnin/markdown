import { readerEnabled, readerPins } from './reader-config'
import { readerSkill } from '../shared/reading'
import { builtinSkill } from '../shared/builtin'
import { content, metadata, revisionText } from './library-content'
import { z } from 'zod'
import type { Context } from './context'
import {
  check,
  parse,
  canonical,
  digest,
  title,
  description,
  slug,
  id,
  urn,
  clock,
  version,
  newId,
  type Row,
} from './model'

const limit = z.number().int().min(1).max(5000)
const budget = z.number().int().min(0).max(100_000_000)
const field = z.string().trim().max(4000)
export function projectCreate(c: Context, body: unknown) {
  c.requireHuman()
  const a = parse(
    z.strictObject({
      name: title,
      goal: description,
      source: urn.optional(),
      maxActive: limit.default(16),
      budgetCents: budget.default(0),
    }),
    body,
  )
  const key = newId('prj')
  c.query(
    `INSERT INTO projects(id,name,goal,source,status,max_active,budget,created,updated,author)
   VALUES(?,?,?,?,'active',?,?,?,?,?)`,
    key,
    a.name,
    a.goal,
    a.source ?? null,
    a.maxActive,
    a.budgetCents,
    c.now,
    c.now,
    c.actor.actor,
  )
  c.event('project.created', key, key, { name: a.name })
  return c.project(key)
}
export function projectEdit(c: Context, body: unknown) {
  c.requireHuman()
  const a = parse(
    z.strictObject({
      id,
      expected: version,
      name: title,
      goal: description,
      source: urn.nullable().optional(),
      maxActive: limit,
      budgetCents: budget,
      status: z.enum(['active', 'paused', 'archived']),
    }),
    body,
  )
  const p = c.project(a.id)
  check(
    p.author === c.actor.actor || c.manager,
    403,
    'forbidden',
    'Only a project creator or workspace administrator can edit this project.',
  )
  c.expected(p.version, a.expected)
  if (a.status !== 'active' && p.status === 'active') {
    c.query(
      "UPDATE sessions SET state='interrupted',updated=? WHERE state='active' AND project=?",
      c.now,
      a.id,
    )
    c.query(
      `UPDATE tasks SET state=CASE WHEN attempts>=max_attempts THEN 'blocked' ELSE 'queued' END,session=NULL,assignee=NULL,reason='Project paused',updated=?,version=version+1 WHERE project=? AND state='active'`,
      c.now,
      a.id,
    )
  }
  c.query(
    `UPDATE projects SET name=?,goal=?,source=?,max_active=?,budget=?,status=?,updated=?,version=version+1 WHERE id=?`,
    a.name,
    a.goal,
    a.source ?? null,
    a.maxActive,
    a.budgetCents,
    a.status,
    c.now,
    a.id,
  )
  if (p.goal !== a.goal || (a.source ?? null) !== p.source) {
    c.invalidate({ project: a.id }, 'Project requirements changed')
  }
  c.event('project.changed', a.id, a.id, { status: a.status, version: a.expected + 1 })
  return c.project(a.id)
}
export const taskDef = z.strictObject({
  ref: slug.optional(),
  title,
  brief: field.default(''),
  acceptance: description,
  priority: z.number().int().min(0).max(4).default(2),
  deadline: clock.nullable().default(null),
  skill: slug.optional(),
  source: urn.optional(),
  suite: slug.optional(),
  review: z.boolean().default(true),
  reproduce: z.boolean().default(false),
  resources: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9][A-Za-z0-9_.:\/@-]{0,159}$/),
    )
    .max(12)
    .default([]),
  tokens: z.number().int().min(1).max(10_000_000).default(12000),
  cents: budget.default(100),
  attempts: z.number().int().min(1).max(25).default(3),
  requires: z.array(id.or(slug)).max(24).default([]),
  notes: z.array(id).max(24).default([]),
})
export const planSchema = z.strictObject({ project: id, tasks: z.array(taskDef).min(1).max(100) })
export function plan(c: Context, body: unknown) {
  c.permit('plan')
  check(
    c.human || c.policy.allowPlanning,
    403,
    'planning_off',
    'Agent planning is disabled in this workspace.',
  )
  return materialize(c, parse(planSchema, body))
}
// Only a versioned workflow with unmodified pins and a finite activation
// can materialize its approved definition from the workspace alarm.
export function materialize(
  c: Context,
  { project, tasks }: z.infer<typeof planSchema>,
  fromWorkflow = false,
  processorRefs?: ReadonlySet<string>,
  readerRefs?: ReadonlySet<string>,
) {
  const owner = c.project(project, true).author
  const refs = new Map<string, string>(),
    result: Row[] = []
  for (const t of tasks) {
    const key = newId('tsk')
    const managed = fromWorkflow && t.ref && processorRefs?.has(t.ref)
    if (t.ref)
      check(
        !refs.has(t.ref) && !t.ref.startsWith('tsk_'),
        400,
        'ambiguous_reference',
        'Use unique local references without the tsk_ prefix.',
      )
    if (t.suite) c.must('SELECT id FROM suites WHERE project=? AND slug=? LIMIT 1', project, t.suite)
    check(
      t.review || !!t.suite,
      400,
      'verification_required',
      'Automatic acceptance requires a published suite.',
    )
    check(
      t.review || fromWorkflow || c.human,
      403,
      'human_required',
      'Only a person may request automatic acceptance.',
    )
    check(
      t.review || fromWorkflow || c.manager || owner === c.actor.actor,
      403,
      'forbidden',
      'Project owners and workspace administrators control automatic acceptance.',
    )
    const requires = [...new Set(t.requires.map((ref) => refs.get(ref) ?? ref))]
    // A plan can link only to existing work or earlier entries in the same plan.
    // The graph stays acyclic by construction, even when many planners race.
    if (requires.length) {
      const found = c.must(
        `SELECT count(*) n FROM json_each(?) AS ids CROSS JOIN tasks t ON t.id=ids.value WHERE t.project=? AND t.state<>'cancelled'`,
        JSON.stringify(requires),
        project,
      )
      check(
        found.n === requires.length,
        400,
        'unknown_prerequisite',
        'List prerequisites first, within the same project.',
      )
    }
    const notes = [...new Set(t.notes)]
    if (notes.length) {
      const found = c.must(
        'SELECT count(*) n FROM json_each(?) j WHERE EXISTS (SELECT 1 FROM notes n WHERE n.id=j.value AND n.project=?)',
        JSON.stringify(notes),
        project,
      )
      check(found.n === notes.length, 400, 'unknown_input', 'Link shared notes from this project only.')
    }
    c.query(
      `INSERT INTO tasks(id,project,title,brief,acceptance,priority,deadline,skill,source,suite,needs_review,tokens,cents,max_attempts,state,version,ready_at,created,updated,author)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',1,?,?,?,?)`,
      key,
      project,
      t.title,
      t.brief,
      t.acceptance,
      t.priority,
      t.deadline,
      managed
        ? builtinSkill
        : fromWorkflow && t.ref && readerRefs?.has(t.ref)
          ? readerSkill
          : (t.skill ?? null),
      t.source ?? null,
      t.suite ?? null,
      +t.review,
      managed ? 0 : t.tokens,
      t.cents,
      t.attempts,
      c.now,
      c.now,
      c.now,
      c.actor.actor,
    )
    if (t.resources.length)
      c.query(
        'INSERT INTO task_resources VALUES(?,?,?)',
        key,
        project,
        JSON.stringify([...new Set(t.resources)].sort()),
      )
    if (t.reproduce) c.query('INSERT INTO task_reproduction VALUES(?)', key)
    for (const req of requires) c.query('INSERT INTO edges VALUES(?,?)', key, req)
    for (const note of notes) c.query('INSERT INTO inputs VALUES(?,?)', key, note)
    if (t.ref) refs.set(t.ref, key)
    result.push({ id: key, ...(t.ref ? { ref: t.ref } : {}), version: 1 })
  }
  c.event('work.planned', result[0]!.id, project, { count: result.length })
  return { tasks: result }
}
export function revise(c: Context, body: unknown) {
  c.requireHuman()
  const a = parse(
    z.strictObject({
      id,
      expected: version,
      action: z.enum(['cancel', 'reopen', 'revise']),
      approveReading: z.literal(true).optional(),
      reason: description,
      changes: taskDef.omit({ requires: true, ref: true, notes: true }).partial().optional(),
    }),
    body,
  )
  const task = c.task(a.id)
  c.project(task.project, true)
  c.expected(task.version, a.expected)
  const linked = c.one(
    'SELECT r.state FROM workflow_steps s JOIN workflow_runs r ON s.instance=r.id WHERE s.task=?',
    task.id,
  )
  if (linked) {
    check(
      linked.state === 'running' && a.action === 'reopen' && task.state === 'blocked',
      409,
      'workflow_locked',
      'Retry a blocked step, cancel this workflow run or publish a new revision.',
    )
    check(
      c.manager || c.project(task.project).author === c.actor.actor,
      403,
      'owner_required',
      'A project owner or administrator can authorize another attempt.',
    )
  }
  check(
    c.manager || task.author === c.actor.actor || c.project(task.project).author === c.actor.actor,
    403,
    'forbidden',
    'Only the planner, project creator or workspace admin can revise this work.',
  )
  if (task.skill === readerSkill) {
    check(
      !!linked && a.approveReading === true && readerEnabled(c),
      409,
      'reader_consent',
      'Approve one new hosted selection with the fixed inputs and question.',
    )
    const job = c.must('SELECT generation FROM reader_jobs WHERE task=?', task.id)
    check(
      job.generation === readerPins(c).generation,
      409,
      'reader_approval_changed',
      'Publish a new approval after disabling hosted reading.',
    )
    check(
      !c.one('SELECT 1 FROM reader_pending WHERE task=?', task.id),
      409,
      'reader_pending',
      'Wait for settlement of the previous request.',
    )
    c.query('INSERT OR IGNORE INTO reader_sponsors VALUES(?,?)', task.id, c.actor.actor)
    c.query('UPDATE reader_jobs SET last=NULL,summary=NULL,reason=NULL WHERE task=?', task.id)
  }
  // Zod defaults are appropriate for creation, but a PATCH must retain
  // the previous value for every key omitted by the caller.
  const changes =
    a.changes &&
    (Object.fromEntries(
      Object.entries(a.changes).filter(([key]) => Object.hasOwn((body as Row).changes, key)),
    ) as typeof a.changes)
  if (changes) {
    check(Object.keys(changes).length > 0, 400, 'missing_changes', 'Choose at least one field to revise.')
    if (changes.review === false || !task.needs_review)
      check(
        c.manager || c.project(task.project).author === c.actor.actor,
        403,
        'forbidden',
        'Only the project owner or an administrator may revise an automatic gate.',
      )
  }
  check(
    (a.action === 'revise') === !!changes,
    400,
    'missing_changes',
    'Provide task changes only for a revision.',
  )
  if (changes?.suite)
    c.must('SELECT id FROM suites WHERE project=? AND slug=? LIMIT 1', task.project, changes.suite)
  if (changes?.resources !== undefined) {
    const names = [...new Set(changes.resources)].sort()
    if (JSON.stringify(names) !== JSON.stringify(task.resources ?? [])) {
      check(
        c.manager || c.project(task.project).author === c.actor.actor,
        403,
        'forbidden',
        'Only a project owner or administrator can change reserved resources.',
      )
      c.query('DELETE FROM task_resources WHERE task=?', task.id)
      if (names.length)
        c.query('INSERT INTO task_resources VALUES(?,?,?)', task.id, task.project, JSON.stringify(names))
    }
  }
  if (changes?.reproduce !== undefined && !!task.reproduce !== changes.reproduce) {
    check(
      c.manager || c.project(task.project).author === c.actor.actor,
      403,
      'forbidden',
      'Only a project owner or administrator can change reproduction requirements.',
    )
    if (changes.reproduce) c.query('INSERT INTO task_reproduction VALUES(?)', task.id)
    else c.query('DELETE FROM task_reproduction WHERE task=?', task.id)
  }
  if (changes?.review === false)
    check(
      changes.suite || task.suite,
      400,
      'verification_required',
      'Automatic acceptance requires a published suite.',
    )
  if (changes)
    c.query(
      `UPDATE tasks SET title=?,brief=?,acceptance=?,priority=?,deadline=?,skill=?,source=?,suite=?,needs_review=?,tokens=?,cents=?,max_attempts=? WHERE id=?`,
      changes.title ?? task.title,
      changes.brief ?? task.brief,
      changes.acceptance ?? task.acceptance,
      changes.priority ?? task.priority,
      changes.deadline === undefined ? task.deadline : changes.deadline,
      changes.skill ?? task.skill,
      changes.source ?? task.source,
      changes.suite ?? task.suite,
      Number(changes.review ?? task.needs_review),
      changes.tokens ?? task.tokens,
      changes.cents ?? task.cents,
      changes.attempts ?? task.max_attempts,
      task.id,
    )
  // A blocked step has no accepted result for dependents to consume.
  // This explicit retry changes no input. Keep the rest of the run intact.
  const affected = linked ? 0 : c.invalidate({ project: task.project, task: a.id }, 'Prerequisite changed')
  c.query(
    "UPDATE sessions SET state='superseded',updated=? WHERE task=? AND state='active'",
    c.now,
    task.id,
  )
  const state = a.action === 'cancel' ? 'cancelled' : 'queued'
  c.query(
    'UPDATE tasks SET state=?,session=NULL,assignee=NULL,result=NULL,reason=?,attempts=0,ready_at=?,version=version+1,updated=? WHERE id=?',
    state,
    a.reason,
    c.now,
    c.now,
    a.id,
  )
  c.event('work.' + a.action, a.id, task.project, { state, affected, reason: a.reason })
  return { id: a.id, version: a.expected + 1, state, affected }
}

export function saveNote(c: Context, body: unknown) {
  c.requireHuman()
  const a = parse(
    z.strictObject({
      id: id.optional(),
      expected: z.number().int().nonnegative(),
      project: id.optional(),
      title,
      body: content,
      source: urn.optional(),
    }),
    body,
  )
  const key = a.id || newId('note')
  const previous = a.id ? noteFor(c, a.id) : null
  c.expected(previous?.version ?? 0, a.expected)
  if (previous)
    check(
      (a.project ?? null) === previous.project,
      409,
      'copy_required',
      'Create a separate copy to change the audience.',
    )
  if (a.project) {
    c.project(a.project, true)
    if (previous)
      check(
        !c.setting('change.rules:' + a.project).data.protected,
        409,
        'review_required',
        'This project requires a reviewed change. Propose a revision instead.',
      )
  }
  a.body = revisionText(a.body, previous ?? undefined)
  const revision = a.expected + 1,
    hash = digest(canonical({ title: a.title, body: a.body, source: a.source ?? null }))
  if (previous?.digest === hash)
    return { id: key, version: previous.version, digest: hash, affected: 0, unchanged: true }
  c.query(
    'INSERT INTO notes VALUES(?,?,?,?,?,?,?,?,?,?)',
    key,
    revision,
    a.project ?? null,
    previous?.owner ?? c.actor.actor,
    a.title,
    a.body,
    hash,
    a.source ?? null,
    c.actor.actor,
    c.now,
  )
  const affected =
    previous && a.project ? c.invalidate({ project: a.project, note: key }, 'Source changed') : 0
  c.event(
    'note.saved',
    key,
    a.project ?? null,
    { version: revision, affected },
    a.project ? null : c.actor.actor,
  )
  return { id: key, version: revision, digest: hash, affected }
}
export function noteFor(c: Context, key: string, version?: number) {
  const row = c.must(
    'SELECT * FROM notes WHERE id=? AND (? IS NULL OR version=?) ORDER BY version DESC LIMIT 1',
    key,
    version ?? null,
    version ?? null,
  )
  if (row.project) c.projectFilter(row.project)
  else check(c.human && row.owner === c.actor.actor, 404, 'not_found', 'Note is unavailable.')
  return row.project ? Object.assign(row, metadata(c, key)) : row
}
