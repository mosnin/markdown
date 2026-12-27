import { measure } from './meter'
import { readerActor, readerSkill } from '../shared/reading'
import { builtinActor, builtinSkill } from '../shared/builtin'
import { progress } from './control'
import { held } from './tool-calls'
import { z } from 'zod'
import {
  check,
  parse,
  title,
  slug,
  id,
  description,
  newId,
  version,
  type Row,
  json,
  canonical,
  digest,
} from './model'
import type { Context } from './context'
import { artifactSchema, grade, hasOutput, resolveSuite } from './verification'

const slot = z.strictObject({ name: title.optional(), skills: z.array(slug).max(32).default([]) })
export const claimSchema = z.strictObject({
  project: id,
  task: id.optional(),
  workflow: z.strictObject({ id, digest: z.string().regex(/^[0-9a-f]{64}$/) }).optional(),
  match: z
    .strictObject({
      requireSkill: z.boolean().default(true),
      requireSuite: z.boolean().default(true),
      suites: z
        .array(z.strictObject({ slug, digest: z.string().regex(/^[0-9a-f]{64}$/) }))
        .min(1)
        .max(8)
        .optional(),
    })
    .optional(),
  slots: z
    .array(slot)
    .min(1)
    .max(16)
    .default([{ skills: [] }]),
})
type Slot = z.infer<typeof slot>

// A first-fit assignment can strand a specialist. Preserve every already-selected
// higher-priority job while moving a flexible one to another eligible slot.
export function match(
  jobs: Row[],
  slots: Slot[],
  limit: number,
  budget: { tokens: number | null; cents: number | null },
) {
  const assigned = new Map<number, Row>()
  const reserved = new Set<string>()
  const place = (job: Row, seen: Set<number>): boolean => {
    for (const [idx, s] of slots.entries()) {
      if (seen.has(idx) || (job.skill && !s.skills.includes(job.skill))) continue
      seen.add(idx)
      const occupied = assigned.get(idx)
      if (!occupied || place(occupied, seen)) {
        assigned.set(idx, job)
        return true
      }
    }
    return false
  }
  let tokens = budget.tokens ?? Infinity,
    cents = budget.cents ?? Infinity,
    tooExpensive = 0
  for (const job of jobs) {
    if (assigned.size >= limit || assigned.size >= slots.length) break
    if (job.resources?.some((name: string) => reserved.has(name))) continue
    if (tokens < job.tokens || cents < job.cents) {
      tooExpensive++
      continue
    }
    if (place(job, new Set())) {
      for (const name of job.resources ?? []) reserved.add(name)
      tokens -= job.tokens
      cents -= job.cents
    }
  }
  return { assigned, tooExpensive }
}

export const unlocked = `NOT EXISTS(SELECT 1 FROM task_resources tr CROSS JOIN json_each(tr.resources) e
 CROSS JOIN active_resources l ON l.project=tr.project AND l.resource=e.value WHERE tr.task=t.id)`
export const unblocked = `t.unmet=0 AND ${unlocked} AND NOT ${held}`
// An operator can close an unreceived request with its ORIGINAL key. This
// is a separate, mutually exclusive intent. The requests primary key and
// fingerprint check in Engine guarantee that exactly one intent can commit.
const retireSchema = z.strictObject({
  project: id,
  retire: z.strictObject({
    key: z.string(),
    review: z.string().regex(/^[0-9a-f]{64}$/),
    assignment: z.strictObject({ session: id, task: id }).optional(),
  }),
})
function retireRequest(c: Context, input: unknown) {
  const { project, retire } = parse(retireSchema, input)
  c.project(project)
  check(retire.key === c.request, 409, 'key_mismatch', 'Use the original request key.')
  const x = retire.assignment
  if (x) {
    const s = c.must(
      'SELECT actor,expires,state FROM sessions WHERE id=? AND task=? AND project=?',
      x.session,
      x.task,
      project,
    )
    check(s.actor === c.actor.actor, 403, 'not_owner', 'Use the original grant.')
    check(
      s.state !== 'active' || s.expires <= c.now,
      409,
      'lease_active',
      'Finish or explicitly stop the assignment first.',
    )
    check(
      !c.one(
        "SELECT 1 FROM tool_calls WHERE session=? AND state IN ('pending','approved','started','unknown')",
        x.session,
      ),
      409,
      'tool_unresolved',
      'Resolve external actions first.',
    )
  }
  c.event('work.retired', x?.task ?? project, project, {
    session: x?.session ?? null,
    review: retire.review,
  })
  return {
    retired: true,
    session: x?.session ?? null,
    review: retire.review,
    leases: [],
    reason: 'retired',
    afterSeconds: 0,
  }
}

function selectWork(c: Context, a: z.infer<typeof claimSchema>) {
  // A reserved name outside the project skill grammar. Only the internal
  // processor can claim it, and only by exact task inside its transaction.
  if (c.actor.actor === builtinActor || c.actor.actor === readerActor) {
    check(a.task && a.slots.length === 1, 400, 'task_required', 'Choose one managed step.')
    a.slots[0]!.skills = [c.actor.actor === readerActor ? readerSkill : builtinSkill]
  }
  const p = c.project(a.project, true)
  let run: Row | undefined
  if (a.workflow) {
    check(!a.task, 400, 'invalid_input', 'Choose a task or one workflow run.')
    run = c.must(
      `SELECT i.id,i.workflow,i.revision,i.state,v.digest FROM workflow_runs i JOIN workflow_versions v ON i.workflow=v.workflow AND i.revision=v.revision WHERE i.id=? AND i.project=?`,
      a.workflow.id,
      p.id,
    )
    check(
      run.digest === a.workflow.digest,
      409,
      'workflow_changed',
      'Read and verify this definition first.',
    )
    if (run.state !== 'running') return { reason: run.state, afterSeconds: 0 }
  }
  const { budget, cents, count } = c.capacity(p, a.slots.length)
  if (count <= 0) return { reason: 'capacity', afterSeconds: 15 }
  const skills = [...new Set(a.slots.flatMap((s) => s.skills))]
  const filter = a.task
    ? 'AND t.id=?'
    : run
      ? 'AND t.id IN (SELECT task FROM workflow_steps WHERE instance=?)'
      : ''
  const binds = a.task ? [a.task] : run ? [run.id] : []
  // Match before the candidate window, including the second pass for specialists.
  // Use the same latest revision as Context.inputs, inside the claim transaction.
  const requirements =
    (a.match?.requireSkill ? ' AND t.skill IS NOT NULL' : '') +
    (a.match?.requireSuite ? ' AND t.suite IS NOT NULL' : '') +
    (a.match?.suites
      ? ` AND EXISTS(
      SELECT 1 FROM json_each(?) pin
      WHERE t.suite=json_extract(pin.value,'$.slug')
      AND json_extract(pin.value,'$.digest')=(
        SELECT digest FROM suites WHERE project=t.project AND slug=t.suite ORDER BY version DESC LIMIT 1
      ))`
      : '')
  if (a.match?.suites) binds.push(json(a.match.suites))
  const exclusive = !!c.one('SELECT 1 FROM task_resources WHERE project=? LIMIT 1', a.project)
  const reserved = c.one(
    "SELECT 1 FROM tool_calls WHERE project=? AND state IN ('started','unknown') LIMIT 1",
    a.project,
  )
  const allowed = exclusive ? unblocked : reserved ? 't.unmet=0 AND NOT ' + held : 't.unmet=0'
  const window = count === 1 ? 1 : Math.min(128, 16 * count)
  const find = (
    skills: string[],
    remainingCents: number | null,
    remainingTokens: number | null,
    omit: string[] = [],
  ) => {
    const jobs = c.query(
      `SELECT t.id,t.skill,t.cents,t.tokens${exclusive ? ',r.resources' : ''}
   FROM tasks t ${a.task || run ? '' : 'INDEXED BY ready'} ${exclusive ? 'LEFT JOIN task_resources r ON r.task=t.id' : ''}
   WHERE t.project=? AND t.state='queued' AND t.ready_at<=? AND t.attempts<t.max_attempts
    AND (t.skill IS NULL OR t.skill IN(SELECT value FROM json_each(?))) ${filter} ${requirements} AND ${allowed}
    AND t.cents<=? AND t.tokens<=?
    ${omit.length ? 'AND NOT EXISTS(SELECT 1 FROM json_each(r.resources) o WHERE o.value IN (SELECT value FROM json_each(?)))' : ''}
    ORDER BY t.priority DESC,t.deadline IS NULL,t.deadline,t.ready_at,t.rowid LIMIT ${window}`,
      a.project,
      c.now,
      json(skills),
      ...binds,
      remainingCents ?? Number.MAX_SAFE_INTEGER,
      remainingTokens ?? Number.MAX_SAFE_INTEGER,
      ...(omit.length ? [json(omit)] : []),
    )
    if (exclusive) for (const row of jobs) row.resources = row.resources ? JSON.parse(row.resources) : []
    return jobs
  }
  const candidates = find(skills, cents, budget.tokens)
  const { assigned } = match(candidates, a.slots, count, { tokens: budget.tokens, cents })
  // A long queue for one specialty should not hide the first eligible job
  // for a different slot. Narrow the next search to unmatched skills and
  // remaining budget. Re-run the same exchange on the combined candidates.
  if (candidates.length === window && assigned.size < count && !a.task) {
    const open = a.slots.flatMap((s, i) => (assigned.has(i) ? [] : s.skills))
    const used = [...assigned.values()]
    const left = (available: number | null, key: string) =>
      available === null ? null : available - used.reduce((n, t) => n + t[key], 0)
    const other = find(
      [...new Set(open)],
      left(cents, 'cents'),
      left(budget.tokens, 'tokens'),
      used.flatMap((j) => j.resources ?? []),
    )
    const visible = new Set(candidates.map((t) => t.id))
    const more = other.filter((t) => !visible.has(t.id))
    if (more.length) {
      const second = match([...candidates, ...more], a.slots, count, { tokens: budget.tokens, cents })
      for (const [i, t] of second.assigned) assigned.set(i, t)
    }
  }
  if (!assigned.size) {
    if (
      a.task &&
      exclusive &&
      c.one(
        `SELECT 1 FROM tasks t WHERE t.id=? AND t.project=? AND t.state='queued' AND NOT ${unlocked}`,
        a.task,
        a.project,
      )
    )
      return { reason: 'resource_busy', afterSeconds: 10 }
    const constrained = c.one(
      `SELECT 1 FROM tasks t WHERE t.project=? AND t.state='queued' AND t.ready_at<=?
   AND (t.skill IS NULL OR t.skill IN (SELECT value FROM json_each(?))) ${filter} ${requirements} AND t.attempts<t.max_attempts AND ${allowed} LIMIT 1`,
      a.project,
      c.now,
      json(skills),
      ...binds,
    )
    return { reason: constrained ? 'budget' : 'no_match', afterSeconds: constrained ? 60 : 10 }
  }
  return { assigned, run }
}

// The same selector powers preview and execution. Preview never expires,
// reserves or mutates a lease and returns no task text or identifiers.
export function previewPool(c: Context, input: unknown) {
  if (!c.human) c.permit('work')
  const a = parse(
    z.strictObject({
      project: id,
      skill: slug,
      suite: z.strictObject({ slug, digest: z.string().regex(/^[0-9a-f]{64}$/) }),
      slots: z.number().int().min(1).max(128),
    }),
    input,
  )
  const p = c.project(a.project)
  const requested = Math.min(16, a.slots)
  const summary = (reason: string, n = 0, tokens = 0, cents = 0) => ({
    requested,
    matched: n,
    tokens,
    cents,
    reason,
    now: c.now,
  })
  if (c.policy.pause || !c.policy.allowAgents || p.status !== 'active') return summary('paused')
  const suite = c.one(
    'SELECT digest FROM suites WHERE project=? AND slug=? ORDER BY version DESC LIMIT 1',
    a.project,
    a.suite.slug,
  )
  if (!suite || suite.digest !== a.suite.digest) return summary('suite_changed')
  const result = selectWork(c, {
    project: a.project,
    slots: Array.from({ length: requested }, () => ({ skills: [a.skill] })),
    match: { requireSkill: true, requireSuite: true, suites: [a.suite] },
  })
  if (!result.assigned) return summary(result.reason)
  const jobs = [...result.assigned.values()]
  return summary(
    'ready',
    jobs.length,
    jobs.reduce((sum, row) => sum + row.tokens, 0),
    jobs.reduce((sum, row) => sum + row.cents, 0),
  )
}

export function claim(c: Context, input: unknown) {
  c.permit('work')
  if (input && typeof input === 'object' && 'retire' in input) return retireRequest(c, input)
  const a = parse(claimSchema, input)
  const selected = selectWork(c, a)
  if (!selected.assigned)
    return { leases: [], reason: selected.reason, afterSeconds: selected.afterSeconds }
  const { assigned, run } = selected,
    caps = c.policy
  const leases: Row[] = []
  for (const [idx, choice] of assigned) {
    const t = c.task(choice.id)
    const { pinned, digest, ready } = c.inputs(t)
    check(
      (t.skill === builtinSkill) === (c.actor.actor === builtinActor) &&
        (t.skill === readerSkill) === (c.actor.actor === readerActor),
      403,
      'assignment_mismatch',
      'Use the approved executor.',
    )
    check(ready, 409, 'prerequisite', 'A prerequisite is no longer satisfied.')
    const { session, expires } = c.reserve(
      t,
      t.attempts + 1,
      a.slots[idx]!.name ?? c.actor.name,
      pinned,
      digest,
    )
    if (t.resources)
      c.query(
        'INSERT INTO active_resources SELECT ?,value,?,? FROM json_each(?)',
        a.project,
        t.id,
        session,
        json(t.resources),
      )
    c.query(
      `UPDATE tasks SET state='active',session=?,assignee=?,version=version+1,attempts=attempts+1,updated=? WHERE id=?`,
      session,
      c.actor.actor,
      c.now,
      t.id,
    )
    const handoff = c.one(
      `SELECT id,progress,next_step,created FROM checkpoints WHERE task=? ORDER BY created DESC,rowid DESC LIMIT 1`,
      t.id,
    )
    leases.push({
      slot: idx,
      session,
      task: t.id,
      ...(a.match ? { skill: t.skill, inputDigest: digest } : {}),
      ...(run
        ? {
            workflow: {
              id: run.id,
              digest: run.digest,
              step: c.must('SELECT step FROM workflow_steps WHERE instance=? AND task=?', run.id, t.id)
                .step,
            },
          }
        : {}),
      version: t.version + 1,
      expires,
      title: t.title,
      ...(t.resources ? { resources: t.resources } : {}),
      brief: t.brief,
      acceptance: t.acceptance,
      source: t.source,
      deadline: t.deadline,
      standard: pinned.standard,
      review: !!(t.needs_review || caps.humanReview),
      ...(t.reproduce || caps.reproduction ? { reproduction: true } : {}),
      limits: { tokens: t.tokens, cents: t.cents },
      prerequisites: pinned.prerequisites.map((row) => [row.id, row.result]),
      notes: pinned.notes.map((row) => [row.id, row.version, row.digest]),
      handoff: handoff ?? null,
    })
    c.event('session.started', t.id, a.project, { session, slot: idx, expires })
  }
  return { leases: leases.sort((a, b) => a.slot - b.slot) }
}

const usage = z.strictObject({
  tokens: z.number().int().nonnegative().max(1e9),
  cents: z.number().int().nonnegative().max(1e9),
})
const stepSchema = z.strictObject({
  task: id,
  session: id,
  usage: usage.optional(),
  acknowledge: version.optional(),
  action: z.enum(['heartbeat', 'checkpoint', 'handoff', 'block', 'submit']),
  progress: description.optional(),
  next: description.optional(),
  artifact: artifactSchema.optional(),
  observations: z.record(z.string().min(1).max(100), id).optional(),
})
export function step(c: Context, body: unknown) {
  c.permit('work')
  const a = parse(stepSchema, body)
  const t = c.task(a.task)
  c.project(t.project, true)
  const s = c.lease(t, a.session)
  const flags = progress(c, s.id, a.action, a.acknowledge)
  const expense = c.account(t, s, a.usage, a.action === 'submit')
  check(
    (!a.artifact && !a.observations) || a.action === 'submit',
    400,
    'invalid_step',
    'Only a submission can include an artifact.',
  )
  if (a.action === 'heartbeat') {
    const expires = Math.min(c.now + c.policy.leaseSeconds * 1000, c.actor.expires)
    c.query('UPDATE sessions SET expires=?,updated=? WHERE id=?', expires, c.now, s.id)
    return { session: s.id, expires, ...flags }
  }
  check(a.progress, 400, 'progress_required', 'Describe the outcome or progress.')
  if (a.action !== 'submit')
    check(a.next, 400, 'next_required', 'Record the next action for the successor.')
  const cp = newId('cp')
  c.query(
    'INSERT INTO checkpoints VALUES(?,?,?,?,?,?,?)',
    cp,
    s.id,
    t.id,
    a.progress,
    a.next ?? '',
    c.now,
    a.action,
  )
  c.query(
    'UPDATE sessions SET last_note=?,next_step=?,updated=? WHERE id=?',
    a.progress,
    a.next ?? null,
    c.now,
    s.id,
  )
  if (a.action === 'checkpoint') {
    const expires = Math.min(c.now + c.policy.leaseSeconds * 1000, c.actor.expires)
    c.query('UPDATE sessions SET expires=? WHERE id=?', expires, s.id)
    c.event('session.checkpoint', t.id, t.project, { session: s.id, checkpoint: cp })
    return { session: s.id, checkpoint: cp, expires, ...flags }
  }
  let state: string,
    reason: string | null = null,
    run: ReturnType<typeof grade> | undefined
  if (a.action === 'submit') {
    check(a.artifact && hasOutput(a.artifact), 400, 'missing_output', 'Supply the output to check.')
    check(
      canonical(a.artifact).length <= 65536,
      413,
      'output_too_large',
      'Task evidence is limited to 64 Ki characters.',
    )
    const standard = t.suite ? resolveSuite(c, t.project, t.suite) : null
    run = grade(
      c,
      t.project,
      'urn:admetos:poggle:task:' + t.id,
      a.artifact,
      standard,
      t,
      s,
      undefined,
      a.observations,
    )
    if (standard && run.verdict !== 'pass') {
      state = 'blocked'
      reason = run.reasons.join(' ').slice(0, 1000)
    } else if (t.reproduce || c.policy.reproduction) {
      c.query(
        'INSERT INTO reproductions(run,task,project,submitted) VALUES(?,?,?,?)',
        run.run_id,
        t.id,
        t.project,
        c.now,
      )
      state = 'review'
      reason = 'Awaiting an independent reproduction.'
    } else state = !standard || c.policy.humanReview || t.needs_review ? 'review' : 'accepted'
  } else {
    state = a.action === 'block' || t.attempts >= t.max_attempts ? 'blocked' : 'queued'
    reason = a.next!
  }
  if (run)
    c.query(
      'INSERT INTO deliveries VALUES(?,?,?,?,?,?,?)',
      run.run_id,
      s.id,
      c.actor.grantVersion ?? null,
      c.actor.actor,
      c.request,
      cp,
      expense ?? null,
    )
  const sessionState = run ? (state === 'blocked' ? 'failed' : 'submitted') : 'interrupted'
  c.query('UPDATE sessions SET state=?,updated=? WHERE id=?', sessionState, c.now, s.id)
  c.query(
    `UPDATE tasks SET state=?,assignee=NULL,session=NULL,reason=?,result=?,version=version+1,updated=?,ready_at=? WHERE id=?`,
    state,
    reason,
    run?.run_id ?? null,
    c.now,
    c.now,
    t.id,
  )
  c.event('work.' + (state === 'queued' ? 'handoff' : state), t.id, t.project, {
    session: s.id,
    checkpoint: cp,
    run: run?.run_id ?? null,
    state,
  })
  return {
    task: t.id,
    session: s.id,
    checkpoint: cp,
    state,
    version: t.version + 1,
    ...(run ? { run: run.run_id, verdict: run.verdict, reasons: run.reasons } : {}),
  }
}

export function review(c: Context, body: unknown) {
  c.requireHuman()
  const a = parse(
    z.strictObject({
      task: id,
      expected: version,
      run: id,
      decision: z.enum(['accept', 'return']),
      confirmedSelection: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
      reason: description,
    }),
    body,
  )
  const t = c.task(a.task)
  c.project(t.project, true)
  c.expected(t.version, a.expected)
  check(t.state === 'review' && t.result === a.run, 409, 'review_changed', 'Open the current submission.')
  const r = c.must(
    `SELECT r.*,s.input_digest FROM runs r JOIN sessions s ON s.id=r.session WHERE r.id=? AND r.task=?`,
    a.run,
    t.id,
  )
  if (a.decision === 'accept') {
    const waiting = c.one('SELECT outcome FROM reproductions WHERE run=?', a.run)
    check(
      !waiting || waiting.outcome === 'matched',
      409,
      'reproduction_required',
      'An independent runner must reproduce this output before acceptance.',
    )
  }
  const contributor = c.one(
    'SELECT 1 FROM sessions WHERE task=? AND (actor=? OR contributor=?) LIMIT 1',
    t.id,
    c.actor.actor,
    c.actor.actor,
  )
  check(
    !contributor &&
      (t.skill !== readerSkill ||
        !c.one('SELECT 1 FROM reader_sponsors WHERE task=? AND actor=?', t.id, c.actor.actor)),
    403,
    'independent_required',
    'A contributor or their delegator cannot review this work.',
  )
  const inputs = c.inputs(t)
  check(
    inputs.ready && inputs.digest === r.input_digest,
    409,
    'inputs_changed',
    'An input changed. Run the checks again.',
  )
  if (t.skill === readerSkill && a.decision === 'accept') {
    check(
      a.confirmedSelection &&
        a.confirmedSelection === JSON.parse(r.body).output_digest &&
        digest(canonical(JSON.parse(r.artifact))) === a.confirmedSelection,
      409,
      'citation_required',
      'Verify the exact citations and review their relevance first.',
    )
  }
  if (a.decision === 'accept' && r.suite)
    check(r.verdict === 'pass', 409, 'gate_closed', 'The required gate has not passed.')
  if (a.decision === 'return') {
    c.query("UPDATE sessions SET state='superseded',updated=? WHERE task=? AND state='active'", c.now, t.id)
  }
  const review = newId('rev')
  c.query(
    'INSERT INTO reviews VALUES(?,?,?,?,?,?,?)',
    review,
    t.id,
    a.run,
    a.decision,
    a.reason,
    c.actor.actor,
    c.now,
  )
  const state = a.decision === 'accept' ? 'accepted' : t.attempts >= t.max_attempts ? 'blocked' : 'queued'
  c.query(
    `UPDATE tasks SET state=?,version=version+1,result=?,reason=?,updated=?,ready_at=? WHERE id=?`,
    state,
    a.decision === 'accept' ? a.run : null,
    a.reason,
    c.now,
    c.now,
    t.id,
  )
  if (t.skill === readerSkill)
    measure(c.db, c.now, a.decision === 'accept' ? 'readerApproved' : 'readerReturned')
  c.event('review.' + a.decision, t.id, t.project, {
    run: a.run,
    review,
    state,
    ...(t.skill === readerSkill && a.confirmedSelection
      ? { confirmedSelection: a.confirmedSelection }
      : {}),
  })
  return { id: review, task: t.id, state, version: t.version + 1, run: a.run }
}
