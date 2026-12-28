import { capacityGuard, capacityQuery, enforceCapacity, historicalCapacity, rehearse } from './capacity'
import { reader, readerEnabled, readerPins, validateReaderInputs, validateReader } from './reader-config'
import { processor, validateProcessor } from './builtin-config'
import { z } from 'zod'
import {
  Problem,
  check,
  canonical,
  digest,
  title,
  description,
  slug,
  id,
  clock,
  keyPattern,
  version,
  pageSize,
  parse,
  json,
  newId,
  type Row,
} from './model'
import type { Context } from './context'
import { taskDef, materialize, planSchema } from './planning'

const rule = z.strictObject({
  path: z.array(z.string().regex(/^[a-zA-Z0-9_~-]{1,64}$/)).max(8),
  equals: z.union([z.string().max(300), z.number().finite(), z.boolean(), z.null()]),
})
const trigger = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('manual'), agents: z.boolean().default(false) }),
  z.strictObject({
    kind: z.literal('interval'),
    minutes: z.number().int().min(5).max(43200),
    first: clock.optional(),
  }),
  z.strictObject({ kind: z.literal('accepted'), suite: slug, match: rule.optional() }),
])
const step = taskDef.omit({ deadline: true }).extend({
  ref: slug,
  builtin: processor.optional(),
  reader: reader.optional(),
  tokens: z.number().int().min(0).max(10000000).default(12000),
  dueMinutes: z.number().int().min(1).max(525600).optional(),
})
const definition = z.strictObject({
  name: title,
  description: z.string().trim().max(2000).default(''),
  trigger,
  limit: z.number().int().min(1).max(250),
  parallel: z.number().int().min(1).max(16).default(1),
  steps: z.array(step).min(1).max(48),
})
type Definition = z.infer<typeof definition>
type Timer = Extract<Definition['trigger'], { kind: 'interval' }>
type Version = { definition: Definition; pins: Row; digest: string }
const save = z.strictObject({
  project: id,
  id: id.optional(),
  expected: z.number().int().min(0),
  definition,
})
const state = z.strictObject({
  id,
  expected: version,
  action: z.enum(['activate', 'pause', 'archive']),
  approveReading: z.literal(true).optional(),
  confirm: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
})
const lookup = (c: Context, id: string) => {
  const f = c.must('SELECT * FROM workflows WHERE id=?', id)
  c.projectFilter(f.project)
  return f
}
function lead(c: Context, project: string) {
  c.requireHuman()
  const p = c.project(project)
  check(
    p.author === c.actor.actor || c.manager,
    403,
    'owner_required',
    'Ask the project owner or a workspace administrator.',
  )
  return p
}
function readVersion(c: Context, flow: Row, revision = flow.revision): Version {
  const v = c.must(
    'SELECT definition,pins,digest FROM workflow_versions WHERE workflow=? AND revision=?',
    flow.id,
    revision,
  )
  return { definition: JSON.parse(v.definition), pins: JSON.parse(v.pins), digest: v.digest }
}
function validate(d: Definition) {
  const refs = new Set<string>()
  check(Buffer.byteLength(json(d)) <= 96 * 1024, 413, 'workflow_size', 'Use up to 96 KiB per workflow.')
  check(d.parallel <= d.limit, 400, 'workflow_limit', 'Parallel runs must fit inside the run limit.')
  for (const step of d.steps) {
    check(
      !refs.has(step.ref) && !step.ref.startsWith('tsk_'),
      400,
      'ambiguous_reference',
      'Use unique step names without the tsk_ prefix.',
    )
    check(
      new Set(step.requires).size === step.requires.length &&
        new Set(step.notes).size === step.notes.length,
      400,
      'duplicate_input',
      'Reference each prerequisite and source once per step.',
    )
    check(
      step.requires.every((r) => refs.has(r)),
      400,
      'unknown_prerequisite',
      'Each prerequisite must be an earlier step in this workflow.',
    )
    check(
      step.review || step.suite,
      400,
      'verification_required',
      'Steps without human review require a published standard.',
    )
    check(
      step.review || !(d.trigger.kind === 'manual' && d.trigger.agents),
      400,
      'review_required',
      'Manual agent starts require human review of every step.',
    )
    check(
      step.review || !step.brief.includes('{{input}}'),
      400,
      'review_required',
      'Steps taking free text require human review.',
    )
    check(
      d.trigger.kind === 'manual' || !step.brief.includes('{{input}}'),
      400,
      'invalid_template',
      'Only manual runs can prompt for input.',
    )
    check(
      !step.title.includes('{{input}}') && !step.acceptance.includes('{{'),
      400,
      'invalid_template',
      'Keep criteria fixed. Use the brief for run input.',
    )
    for (const s of [step.title, step.brief])
      check(
        !s.replaceAll('{{input}}', '').replaceAll('{{date}}', '').replaceAll('{{run}}', '').includes('{{'),
        400,
        'invalid_template',
        'Use only {{date}}, {{run}} and {{input}} placeholders.',
      )
    check(
      step.title.replaceAll('{{date}}', '0000-00-00').replaceAll('{{run}}', '250').length <= 180 &&
        step.brief
          .replaceAll('{{date}}', '0000-00-00')
          .replaceAll('{{run}}', '250')
          .replaceAll('{{input}}', 'x'.repeat(1000)).length <= 4000,
      400,
      'invalid_template',
      'Shorten this title or brief to leave room for the run values.',
    )
    if (step.reader) validateReader(step)
    else validateProcessor(step, d.trigger.kind === 'accepted')
    refs.add(step.ref)
  }
}
function bounds(d: Definition) {
  const sum = (field: 'tokens' | 'cents') => d.steps.reduce((n, v) => n + v[field] * v.attempts, 0)
  return {
    perRun: { tokens: sum('tokens'), cents: sum('cents') },
    steps: d.steps.length,
    builtinCount: d.steps.filter((s) => !!s.builtin).length,
    ...(d.steps.some((s) => s.reader) ? { readerCount: d.steps.filter((s) => s.reader).length } : {}),
    requiresInput: d.steps.some((step) => step.brief.includes('{{input}}')),
  }
}
function pins(c: Context, project: string, d: Definition) {
  const p = c.project(project)
  const keys = [...new Set(d.steps.flatMap((s) => s.notes))].sort()
  const standards = [
    ...new Set(
      d.steps
        .map((s) => s.suite)
        .filter(Boolean)
        .concat(d.trigger.kind === 'accepted' ? d.trigger.suite : []),
    ),
  ].sort()
  check(keys.length <= 96, 400, 'workflow_inputs', 'Use at most 96 distinct shared inputs per workflow.')
  const notes = keys.length
    ? c.query(
        `SELECT n.id,n.version,n.digest FROM json_each(?) j CROSS JOIN notes n ON n.id=j.value
 WHERE n.project=? AND n.version=(SELECT max(version) FROM notes WHERE id=n.id) ORDER BY n.id`,
        json(keys),
        project,
      )
    : []
  check(
    notes.length === keys.length,
    400,
    'unknown_input',
    'Choose current shared sources from this project.',
  )
  const suites = standards.length
    ? c.query(
        `SELECT s.slug,s.version,s.digest FROM json_each(?) j CROSS JOIN suites s ON s.slug=j.value
 WHERE s.project=? AND s.version=(SELECT max(version) FROM suites WHERE project=s.project AND slug=s.slug) ORDER BY s.slug`,
        json(standards),
        project,
      )
    : []
  check(
    suites.length === standards.length,
    400,
    'unknown_standard',
    'Publish each standard in this project before saving.',
  )
  return {
    project: digest(canonical({ id: p.id, goal: p.goal, source: p.source })),
    suites,
    notes,
    ...(d.steps.some((s) => s.reader) ? { reader: readerPins(c) } : {}),
  }
}
function current(c: Context, flow: Row, v: Version) {
  const r = pins(c, flow.project, v.definition)
  return digest(canonical({ definition: v.definition, pins: { ...r, policy: v.pins.policy } })) === v.digest
}
function confirmCurrent(c: Context, flow: Row, v: Version) {
  check(
    current(c, flow, v),
    409,
    'workflow_stale',
    'Inputs changed. Check all sources and save a new workflow revision.',
  )
}
export function saveWorkflow(c: Context, input: unknown) {
  const a = parse(save, input),
    d = a.definition
  const p = lead(c, a.project)
  check(p.status === 'active', 409, 'project_inactive', 'Resume this project first.')
  const old = a.id ? lookup(c, a.id) : undefined
  check(!old || old.project === a.project, 404, 'not_found', 'Choose a workflow in this project.')
  c.expected(old?.version ?? 0, a.expected)
  check(
    !old || ['draft', 'paused', 'exhausted'].includes(old.state),
    409,
    'workflow_active',
    'Pause an active workflow before publishing a replacement.',
  )
  validate(d)
  check(
    !d.steps.some((s) => s.reader) || !c.policy.reproduction,
    409,
    'reader_reproduction',
    'Use a separate worker for independent reproduction.',
  )
  const pinned = pins(c, a.project, d)
  for (const s of d.steps) if (s.reader) validateReaderInputs(c, a.project, pinned.notes, s)
  const fixed = {
    ...pinned,
    policy: { humanReview: c.policy.humanReview, reproduction: c.policy.reproduction },
  }
  const hash = digest(canonical({ definition: d, pins: fixed }))
  const key = a.id ?? newId('flw'),
    revision = (old?.revision ?? 0) + 1
  const watched = d.trigger.kind === 'accepted' ? d.trigger.suite : null
  if (!old)
    c.query(
      `INSERT INTO workflows(id,project,name,kind,watched,revision,version,state,author,updated,created,allowed,parallel)
 VALUES(?,?,?,?,?,1,1,'draft',?,?,?,?,?)`,
      key,
      a.project,
      d.name,
      d.trigger.kind,
      watched,
      c.actor.actor,
      c.now,
      c.now,
      d.limit,
      d.parallel,
    )
  else {
    c.query('DELETE FROM workflow_inbox WHERE workflow=?', key)
    c.query(
      `UPDATE workflows SET name=?,kind=?,watched=?,revision=?,version=version+1,state='draft',updated=?,allowed=?,parallel=?,
   started=0,skipped=0,activated_by=NULL,reason=NULL,due=NULL WHERE id=?`,
      d.name,
      d.trigger.kind,
      watched,
      revision,
      c.now,
      d.limit,
      d.parallel,
      key,
    )
  }
  c.query(
    'INSERT INTO workflow_versions VALUES(?,?,?,?,?,?,?)',
    key,
    revision,
    json(d),
    json(fixed),
    hash,
    c.now,
    c.actor.actor,
  )
  c.event('workflow.draft', key, a.project, {
    revision,
    digest: hash,
    steps: d.steps.length,
    limit: d.limit,
  })
  return { id: key, version: a.expected + 1, revision, digest: hash, ...bounds(d) }
}
function due(timer: Timer, now: number) {
  if (!timer.first) return now + timer.minutes * 60000
  if (timer.first >= now) return timer.first
  return timer.first + Math.ceil((now - timer.first) / (timer.minutes * 60000)) * timer.minutes * 60000
}
export function updateWorkflow(c: Context, input: unknown) {
  const a = parse(state, input)
  const f = lookup(c, a.id)
  const p = lead(c, f.project)
  c.expected(f.version, a.expected)
  const active = a.action === 'activate'
  check(
    active
      ? ['draft', 'paused'].includes(f.state)
      : a.action === 'pause'
        ? f.state === 'active'
        : !['archived', 'active'].includes(f.state),
    409,
    'workflow_state',
    'Check the current workflow state. Pause active workflows before archiving.',
  )
  let next: number | null = null
  if (active) {
    check(
      p.status === 'active' && !c.policy.pause,
      409,
      'dispatch_paused',
      'Resume the workspace and project first.',
    )
    const v = readVersion(c, f)
    check(
      v.digest === a.confirm,
      409,
      'workflow_changed',
      'Review this exact revision before activating it.',
    )
    confirmCurrent(c, f, v)
    check(
      !v.pins.reader || (a.approveReading === true && c.human),
      409,
      'reader_consent',
      'Review and approve sending the selected revisions and fixed questions to Workers AI.',
    )
    processorAccess(c, v.definition)
    check(
      c.must("SELECT count(*) n FROM workflows WHERE state='active'").n < 512,
      409,
      'workflow_limit',
      'Pause or archive another workflow first.',
    )
    const t = v.definition.trigger
    if (t.kind === 'interval') next = due(t, c.now)
    if (t.kind === 'accepted')
      check(
        c.must(
          "SELECT count(*) n FROM workflows WHERE project=? AND watched=? AND state='active'",
          p.id,
          t.suite,
        ).n < 16,
        409,
        'workflow_limit',
        'Use up to 16 active workflows per watched standard.',
      )
  }
  const target = active ? 'active' : a.action === 'pause' ? 'paused' : 'archived'
  const skipped = c.must('SELECT count(*) n FROM workflow_inbox WHERE workflow=?', f.id).n
  c.query('DELETE FROM workflow_inbox WHERE workflow=?', f.id)
  c.query(
    `UPDATE workflows SET state=?,due=?,activated_by=?,reason=NULL,version=version+1,skipped=skipped+?,updated=? WHERE id=?`,
    target,
    next,
    active ? c.actor.actor : null,
    skipped,
    c.now,
    f.id,
  )
  const data = { id: f.id, version: f.version + 1, state: target, due: next, skipped }
  c.event('workflow.' + target, f.id, p.id, data)
  return data
}
function processorAccess(c: Context, d: Definition) {
  check(
    !d.steps.some((s) => s.reader) || readerEnabled(c),
    409,
    'reader_disabled',
    'Check the daily allowance, agent access and reproduction policy.',
  )
  check(
    !d.steps.some((s) => s.builtin) || (c.policy.builtinsPerDay > 0 && c.policy.allowAgents),
    409,
    'processors_disabled',
    'Ask an administrator to enable built-in steps in workspace policy.',
  )
}
function room(c: Context, f: Row) {
  return (
    c.must("SELECT count(*) n FROM workflow_runs WHERE workflow=? AND state='running'", f.id).n < f.parallel
  )
}
type Launch = { key: string; input: string; nominal: number; origin?: Row; skipped?: number }
function launch(c: Context, f: Row, v: Version, params: Launch) {
  const d = v.definition
  processorAccess(c, d)
  const number = f.started + 1
  check(
    f.state === 'active' && f.activated_by && number <= d.limit,
    409,
    'workflow_inactive',
    'Activate a revision with remaining starts.',
  )
  check(room(c, f), 409, 'workflow_busy', 'Finish or cancel another run first.')
  const request = bounds(d).requiresInput
  check(
    request ? !!params.input : !params.input,
    400,
    'workflow_input',
    request ? 'Enter the requested run input.' : 'This workflow takes no free text.',
  )
  const expand = (s: string) =>
    s
      .replaceAll('{{date}}', new Date(params.nominal).toISOString().slice(0, 10))
      .replaceAll('{{run}}', String(number))
      .replaceAll('{{input}}', () => params.input)
  const processorRefs = new Set(d.steps.filter((s) => s.builtin).map((s) => s.ref))
  const readerRefs = new Set(d.steps.filter((s) => s.reader).map((s) => s.ref))
  const steps = d.steps.map(({ dueMinutes, builtin, reader: _reader, ...s }) => ({
    ...s,
    tokens: builtin ? 1 : s.tokens,
    title: expand(s.title),
    brief: expand(s.brief),
    review: s.review || v.pins.policy.humanReview,
    reproduce: s.reproduce || v.pins.policy.reproduction,
    ...(dueMinutes ? { deadline: c.now + dueMinutes * 60000 } : {}),
    ...(params.origin && !s.requires.length ? { requires: [params.origin.task] } : {}),
  }))
  const plan = materialize(
    c,
    parse(planSchema, { project: f.project, tasks: steps }),
    true,
    processorRefs,
    readerRefs,
  )
  const id = newId('wfr')
  const end = number >= d.limit
  const next = end
    ? null
    : d.trigger.kind === 'interval'
      ? params.nominal + d.trigger.minutes * 60000
      : null
  c.query(
    `INSERT INTO workflow_runs(id,workflow,revision,project,number,occurrence,input,started,nominal,actor,approver,origin_task,origin_run,total)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    f.id,
    f.revision,
    f.project,
    number,
    params.key,
    params.input,
    c.now,
    params.nominal,
    c.actor.actor,
    f.activated_by,
    params.origin?.task ?? null,
    params.origin?.run ?? null,
    steps.length,
  )
  for (const [i, t] of plan.tasks.entries()) {
    c.query('INSERT INTO workflow_steps VALUES(?,?,?,?)', t.id, id, t.ref, i)
    const r = d.steps[i]!.reader
    if (r) {
      c.query(
        `INSERT INTO reader_jobs(task,project,rule,generation,due)
       SELECT id,project,?,?,CASE WHEN unmet=0 THEN ready_at END FROM tasks WHERE id=?`,
        canonical(r),
        v.pins.reader.generation,
        t.id,
      )
      c.query(
        `INSERT OR IGNORE INTO reader_sponsors
        SELECT ?,author FROM workflow_versions WHERE workflow=? AND revision=?`,
        t.id,
        f.id,
        f.revision,
      )
      c.query('INSERT OR IGNORE INTO reader_sponsors VALUES(?,?)', t.id, f.activated_by)
    }
    const b = d.steps[i]!.builtin
    if (b)
      c.query(
        `INSERT INTO processors(task,project,config,due)
     SELECT id,project,?,CASE WHEN unmet=0 THEN ready_at END FROM tasks WHERE id=?`,
        canonical(b),
        t.id,
      )
  }
  const dropped = end ? c.must('SELECT count(*) n FROM workflow_inbox WHERE workflow=?', f.id).n : 0
  if (end) c.query('DELETE FROM workflow_inbox WHERE workflow=?', f.id)
  c.query(
    `UPDATE workflows SET started=?,updated=?,state=?,due=?,version=version+?,reason=NULL,skipped=skipped+? WHERE id=?`,
    number,
    c.now,
    end ? 'exhausted' : 'active',
    next,
    +end,
    (params.skipped ?? 0) + dropped,
    f.id,
  )
  const result = {
    id,
    workflow: f.id,
    revision: f.revision,
    number,
    steps: steps.length,
    first: plan.tasks[0]!.id,
    remaining: d.limit - number,
    skipped: (params.skipped ?? 0) + dropped,
  }
  c.event('workflow.started', id, f.project, result)
  return result
}
export function workflowCapacity(c: Context, input: unknown) {
  const a = parse(capacityQuery, input)
  if ('run' in a) return historicalCapacity(c, a.run, a.detail)
  const f = lookup(c, a.id)
  c.expected(f.revision, a.revision)
  const v = readVersion(c, f)
  const { detail, ...summary } = rehearse(c, f, v, current(c, f, v), a.scenario)
  return a.detail ? { ...summary, detail } : summary
}
export function startWorkflow(c: Context, input: unknown) {
  c.permit('plan')
  const a = parse(
    z.strictObject({
      id,
      revision: version,
      occurrence: z.string().regex(keyPattern),
      capacity: capacityGuard.optional(),
      input: z.string().trim().max(1000).default(''),
    }),
    input,
  )
  const f = lookup(c, a.id)
  const v = readVersion(c, f, a.revision)
  const t = v.definition.trigger
  check(
    t.kind === 'manual' && (c.human || (t.agents && c.policy.allowPlanning)),
    403,
    'workflow_forbidden',
    'Only authorized manual starts are available.',
  )
  const prior = c.one(
    'SELECT * FROM workflow_runs WHERE workflow=? AND revision=? AND occurrence=?',
    f.id,
    a.revision,
    a.occurrence,
  )
  if (prior) {
    const saved = c.one('SELECT stamp,record FROM workflow_capacity WHERE instance=?', prior.id)
    // A retry can arrive after a checked start consumed the final launch or
    // after its snapshot expired. Compare the committed intent before any
    // live planning, including retries from a second authorized host.
    const previous = saved ? JSON.parse(saved.record) : null
    check(
      prior.input === a.input &&
        (a.capacity
          ? saved?.stamp === a.capacity.stamp &&
            previous.at === a.capacity.at &&
            canonical(previous.detail.scenario) === canonical(a.capacity.scenario)
          : !saved),
      409,
      'occurrence_reused',
      'Use the same input and capacity check for the original occurrence.',
    )
    return {
      id: prior.id,
      workflow: f.id,
      revision: a.revision,
      number: prior.number,
      steps: prior.total,
      ...(saved ? { capacity: saved.stamp } : {}),
      existing: true,
    }
  }
  c.project(f.project, true)
  c.expected(f.revision, a.revision)
  check(!c.policy.pause, 409, 'dispatch_paused', 'Dispatch is paused in this workspace.')
  confirmCurrent(c, f, v)
  const report = a.capacity ? enforceCapacity(c, f, v, a.capacity) : null
  const result = launch(c, f, v, { key: a.occurrence, input: a.input, nominal: c.now })
  if (!report) return result
  c.query(
    'INSERT INTO workflow_capacity(instance,stamp,record) VALUES(?,?,?)',
    result.id,
    report.stamp,
    json(report),
  )
  c.event('workflow.checked', result.id, f.project, {
    workflow: f.id,
    revision: f.revision,
    finish: report.finish,
    stamp: report.stamp,
  })
  return { ...result, capacity: report.stamp }
}

export function stopWorkflow(c: Context, input: unknown) {
  const a = parse(z.strictObject({ id, reason: description }), input)
  const r = c.must('SELECT * FROM workflow_runs WHERE id=?', a.id)
  lead(c, r.project)
  check(r.state === 'running', 409, 'workflow_ended', 'Only a live workflow run can be cancelled.')
  const affected = c.invalidate({ project: r.project, workflowRun: r.id }, a.reason)
  c.event('workflow.cancelled', r.id, r.project, { affected, workflow: r.workflow, reason: a.reason })
  return { id: r.id, state: 'cancelled', affected }
}

// Alarms can be late or duplicated. Coalesce elapsed intervals, never
// backfill a burst. A full acceptance queue pauses until a run finishes.
function eventMatch(c: Context, f: Row, v: Version, item: Row) {
  const t = v.definition.trigger
  if (t.kind !== 'accepted') return false
  const evidence = c.one(
    `SELECT r.artifact,r.suite_version FROM tasks t JOIN runs r ON t.result=r.id AND r.task=t.id
 WHERE t.id=? AND t.project=? AND t.state='accepted' AND t.result=? AND t.suite=? AND r.verdict='pass'`,
    item.task,
    f.project,
    item.run,
    t.suite,
  )
  if (!evidence || evidence.suite_version !== v.pins.suites.find((s: Row) => s.slug === t.suite)?.version)
    return false
  if (!t.match) return true
  // A condition is on the common tested output. With case overrides
  // that value might never have been evaluated by the watched suite.
  const artifact = JSON.parse(evidence.artifact)
  if (artifact.outputs && Object.keys(artifact.outputs).length) return false
  let value = artifact.output
  for (const part of t.match.path) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, part)) return false
    value = value[part]
  }
  return value === t.match.equals
}
function skip(c: Context, f: Row, count: number, next: number | null, reason: string) {
  c.query(
    'UPDATE workflows SET skipped=skipped+?,due=?,reason=?,updated=? WHERE id=?',
    count,
    next,
    reason,
    c.now,
    f.id,
  )
  c.event('workflow.skipped', f.id, f.project, { count, reason, next })
}
function runDue(c: Context, f: Row) {
  const v = readVersion(c, f),
    t = v.definition.trigger
  c.project(f.project, true)
  check(!c.policy.pause, 409, 'dispatch_paused', 'Dispatch is paused.')
  confirmCurrent(c, f, v)
  if (t.kind === 'interval') {
    const every = t.minutes * 60000,
      skipped = Math.floor((c.now - f.due) / every)
    const nominal = f.due + skipped * every
    if (!room(c, f)) return skip(c, f, skipped + 1, nominal + every, 'parallel_limit')
    launch(c, f, v, { key: 'interval:' + nominal, nominal, input: '', skipped })
    return
  }
  check(t.kind === 'accepted', 409, 'workflow_state', 'The workflow has no automatic trigger.')
  c.query('UPDATE workflows SET due=NULL WHERE id=?', f.id)
  if (!room(c, f)) return
  const items = c.query(
    'SELECT * FROM workflow_inbox WHERE workflow=? ORDER BY received,rowid LIMIT 9',
    f.id,
  )
  let skipped = 0
  for (const item of items.slice(0, 8)) {
    if (!room(c, f)) break
    c.query('DELETE FROM workflow_inbox WHERE workflow=? AND run=?', f.id, item.run)
    if (c.now - item.received >= 86400000 || !eventMatch(c, f, v, item)) {
      skipped++
      continue
    }
    const r = launch(c, f, v, {
      key: 'result:' + item.run,
      input: '',
      nominal: item.received,
      origin: item,
    })
    f.started++
    if (!r.remaining) break
    // One launch per workflow and alarm. Limit work in shared objects.
    break
  }
  const more =
    items.length &&
    f.started < f.allowed &&
    room(c, f) &&
    !!c.one('SELECT 1 FROM workflow_inbox WHERE workflow=? LIMIT 1', f.id)
  const next = more ? c.now + 150 : null
  if (skipped) skip(c, f, skipped, next, 'expired_or_unmatched')
  else if (next) c.query('UPDATE workflows SET due=? WHERE id=?', next, f.id)
}
export function advanceWorkflows(c: Context) {
  for (const f of c.query('SELECT * FROM workflows WHERE due<=? ORDER BY due,id LIMIT 3', c.now)) {
    const mark = c.changes.length
    // Isolate a malformed or stale plan from leases, retention, other clocks
    // and unrelated dispatch. No partially materialized tasks can escape.
    try {
      c.db.transaction(() => runDue(c, f))
    } catch (e) {
      c.changes.length = mark
      const reason = e instanceof Problem ? e.code : 'workflow_unavailable'
      c.db.transaction(() => {
        const skipped = c.must('SELECT count(*) n FROM workflow_inbox WHERE workflow=?', f.id).n
        if (skipped) c.query('DELETE FROM workflow_inbox WHERE workflow=?', f.id)
        c.query(
          "UPDATE workflows SET state='paused',version=version+1,due=NULL,skipped=skipped+?,reason=?,updated=? WHERE id=?",
          skipped,
          reason,
          c.now,
          f.id,
        )
        c.event('workflow.held', f.id, f.project, { reason, skipped })
      })
    }
  }
}
const offset = z.number().int().min(0).max(1000000).default(0)
export function workflows(c: Context, input: unknown) {
  const a = parse(
    z.strictObject({
      project: id.optional(),
      q: z.string().trim().max(120).default(''),
      state: z.enum(['draft', 'active', 'paused', 'exhausted', 'archived']).optional(),
      limit: pageSize,
      offset,
    }),
    input,
  )
  const project = c.projectFilter(a.project)
  if (project) c.project(project)
  const list = c.query(
    `SELECT id,name,project,kind,state,version,revision,due,started,allowed,updated,reason,
 (SELECT count(*) FROM workflow_runs i WHERE i.workflow=f.id AND i.state='running') running,
 (SELECT count(*) FROM workflow_inbox q WHERE q.workflow=f.id) waiting
 FROM workflows f WHERE ${project ? 'project=? AND ' : ''} (? IS NULL OR state=?) AND instr(lower(name),lower(?))>0
 ORDER BY updated DESC,id LIMIT ? OFFSET ?`,
    ...(project ? [project] : []),
    a.state ?? null,
    a.state ?? null,
    a.q,
    a.limit + 1,
    a.offset,
  )
  return { items: list.slice(0, a.limit), next: list.length > a.limit ? a.limit + a.offset : null }
}
export function workflow(c: Context, input: unknown) {
  const a = parse(
    z.strictObject({
      id,
      revision: version.optional(),
      full: z.boolean().default(false),
      limit: pageSize,
      offset,
    }),
    input,
  )
  const f = lookup(c, a.id),
    p = c.project(f.project),
    v = readVersion(c, f, a.revision)
  const d = v.definition,
    t = d.trigger
  const edit = c.manager || (c.human && p.author === c.actor.actor)
  const stale = !current(c, f, v)
  const revisions = c.query(
    'SELECT revision,digest,created,author FROM workflow_versions WHERE workflow=? ORDER BY revision DESC LIMIT 20',
    f.id,
  )
  const items = c.query(
    `SELECT id,revision,number,started,nominal,finished,state,accepted,total,origin_task FROM workflow_runs
  WHERE workflow=? ORDER BY revision DESC,number DESC LIMIT ? OFFSET ?`,
    f.id,
    a.limit + 1,
    a.offset,
  )
  const now = !a.revision || f.revision === a.revision
  const processorsEnabled =
    (!d.steps.some((s) => s.builtin) || (c.policy.builtinsPerDay > 0 && c.policy.allowAgents)) &&
    (!d.steps.some((s) => s.reader) || readerEnabled(c))
  const available =
    processorsEnabled && now && f.state === 'active' && !stale && p.status === 'active' && !c.policy.pause
  const running = c.must(
    "SELECT count(*) n FROM workflow_runs WHERE workflow=? AND state='running'",
    f.id,
  ).n
  const waiting = c.must('SELECT count(*) n FROM workflow_inbox WHERE workflow=?', f.id).n
  return {
    ...f,
    stale,
    digest: v.digest,
    selected: a.revision ?? f.revision,
    trigger: t,
    description: d.description,
    ...bounds(d),
    processorsEnabled,
    waiting,
    running,
    can: {
      edit,
      activate:
        processorsEnabled &&
        now &&
        edit &&
        !stale &&
        p.status === 'active' &&
        !c.policy.pause &&
        ['paused', 'draft'].includes(f.state),
      start:
        available &&
        running < f.parallel &&
        t.kind === 'manual' &&
        c.actor.permissions.includes('plan') &&
        (c.human || (c.policy.allowPlanning && t.agents)),
    },
    ...(a.full ? { definition: d, pins: v.pins, revisions } : {}),
    items: items.slice(0, a.limit),
    next: items.length > a.limit ? a.limit + a.offset : null,
  }
}
export function workflowRun(c: Context, input: unknown) {
  const a = parse(z.strictObject({ id, limit: pageSize, offset }), input)
  const r = c.must('SELECT * FROM workflow_runs WHERE id=?', a.id)
  const p = c.project(r.project)
  const f = lookup(c, r.workflow)
  const v = readVersion(c, f, r.revision)
  const list = c.query(
    `SELECT s.step,s.position,t.id,t.title,t.state,t.unmet,t.result,t.attempts,t.max_attempts,t.assignee,t.session,t.updated,
   (SELECT count(*) FROM sessions a WHERE a.task=t.id) sessions
 FROM workflow_steps s JOIN tasks t ON t.id=s.task WHERE s.instance=? ORDER BY s.position LIMIT ? OFFSET ?`,
    r.id,
    a.limit + 1,
    a.offset,
  )
  const totals = c.must(
    `SELECT coalesce(sum(a.tokens),0) tokens,coalesce(sum(a.cents),0) cents FROM workflow_steps n JOIN sessions a ON a.task=n.task WHERE n.instance=?`,
    r.id,
  )
  const counts = c.query(
    `SELECT t.state,count(*) n FROM workflow_steps n JOIN tasks t ON t.id=n.task WHERE n.instance=? GROUP BY t.state`,
    r.id,
  )
  return {
    ...r,
    capacity: c.one('SELECT stamp FROM workflow_capacity WHERE instance=?', r.id)?.stamp ?? null,
    name: v.definition.name,
    digest: v.digest,
    canStop: r.state === 'running' && (c.manager || (c.human && p.author === c.actor.actor)),
    counts: Object.fromEntries(counts.map(({ state, n }) => [state, n])),
    usage: totals,
    items: list.slice(0, a.limit).map((s) => ({
      ...s,
      requires: v.definition.steps[s.position]!.requires,
      ...(v.definition.steps[s.position]!.reader ? { reader: true } : {}),
      ...(v.definition.steps[s.position]!.builtin
        ? { builtin: v.definition.steps[s.position]!.builtin!.kind }
        : {}),
    })),
    next: list.length > a.limit ? a.offset + a.limit : null,
  }
}
export function taskWorkflow(c: Context, task: string) {
  return c.one(
    `SELECT f.id,f.name,r.id AS instance,r.revision,r.number,s.step FROM workflow_steps s
 JOIN workflow_runs r ON r.id=s.instance JOIN workflows f ON f.id=r.workflow WHERE s.task=?`,
    task,
  )
}
