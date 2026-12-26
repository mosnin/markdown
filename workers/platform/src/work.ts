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
} from './model'
import type { Context } from './context'
import { artifactSchema, grade, hasOutput, resolveSuite } from './verification'

const slot = z.strictObject({ name: title.optional(), skills: z.array(slug).max(32).default([]) })
export const claimSchema = z.strictObject({
  project: id,
  task: id.optional(),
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
    if (tokens < job.tokens || cents < job.cents) {
      tooExpensive++
      continue
    }
    if (place(job, new Set())) {
      tokens -= job.tokens
      cents -= job.cents
    }
  }
  return { assigned, tooExpensive }
}

export const unblocked = `t.unmet=0`
export function claim(c: Context, input: unknown) {
  c.permit('work')
  const a = parse(claimSchema, input)
  const p = c.project(a.project, true),
    caps = c.policy
  check(!caps.pause, 409, 'dispatch_paused', 'New assignments are paused by the workspace.')
  const budget = c.budget()
  const active = c.must(
    `SELECT COUNT(*) count,coalesce(sum(reserved_cents-cents),0) reserved FROM sessions WHERE project=? AND state='active'`,
    a.project,
  )
  const mine = c.must(`SELECT COUNT(*) count FROM sessions WHERE actor=? AND state='active'`, c.actor.actor)
  const count = Math.min(
    caps.maxActive - budget.active,
    p.max_active - active.count,
    caps.maxPerActor - mine.count,
    a.slots.length,
  )
  if (count <= 0) return { leases: [], reason: 'capacity', afterSeconds: 15 }
  const remaining = p.budget ? Math.max(0, p.budget - p.spent - active.reserved) : null
  const cents = remaining === null ? budget.cents : Math.min(remaining, budget.cents ?? Infinity)
  const skills = [...new Set(a.slots.flatMap((s) => s.skills))]
  const filter = a.task ? 'AND t.id=?' : ''
  const find = (skills: string[], remainingCents: number | null, remainingTokens: number | null) =>
    c.query(
      `SELECT t.id,t.skill,t.cents,t.tokens
   FROM tasks t WHERE t.project=? AND t.state='queued' AND t.ready_at<=? AND t.attempts<t.max_attempts
    AND (t.skill IS NULL OR t.skill IN(SELECT value FROM json_each(?))) ${filter} AND ${unblocked}
    AND t.cents<=? AND t.tokens<=?
    ORDER BY t.priority DESC,t.deadline IS NULL,t.deadline,t.ready_at,t.rowid LIMIT 128`,
      a.project,
      c.now,
      json(skills),
      ...(a.task ? [a.task] : []),
      remainingCents ?? Number.MAX_SAFE_INTEGER,
      remainingTokens ?? Number.MAX_SAFE_INTEGER,
    )
  const candidates = find(skills, cents, budget.tokens)
  const { assigned } = match(candidates, a.slots, count, { tokens: budget.tokens, cents })
  // A long queue for one specialty should not hide the first eligible job
  // for a different slot. Narrow the next search to unmatched skills and
  // remaining budget. Re-run the same exchange on the combined candidates.
  if (candidates.length === 128 && assigned.size < count && !a.task) {
    const open = a.slots.flatMap((s, i) => (assigned.has(i) ? [] : s.skills))
    const used = [...assigned.values()]
    const left = (available: number | null, key: string) =>
      available === null ? null : available - used.reduce((n, t) => n + t[key], 0)
    const other = find([...new Set(open)], left(cents, 'cents'), left(budget.tokens, 'tokens'))
    const visible = new Set(candidates.map((t) => t.id))
    const more = other.filter((t) => !visible.has(t.id))
    if (more.length) {
      const second = match([...candidates, ...more], a.slots, count, { tokens: budget.tokens, cents })
      for (const [i, t] of second.assigned) assigned.set(i, t)
    }
  }
  if (!assigned.size) {
    const constrained = c.one(
      `SELECT 1 FROM tasks t WHERE t.project=? AND t.state='queued' AND t.ready_at<=?
   AND (t.skill IS NULL OR t.skill IN (SELECT value FROM json_each(?))) ${filter} AND ${unblocked} LIMIT 1`,
      a.project,
      c.now,
      json(skills),
      ...(a.task ? [a.task] : []),
    )
    return { leases: [], reason: constrained ? 'budget' : 'no_match', afterSeconds: constrained ? 60 : 10 }
  }
  const leases: Row[] = []
  for (const [idx, choice] of assigned) {
    const t = c.task(choice.id)
    const { pinned, digest, ready } = c.inputs(t)
    check(ready, 409, 'prerequisite', 'A prerequisite is no longer satisfied.')
    const session = newId('ses')
    const expires = Math.min(c.now + caps.leaseSeconds * 1000, c.actor.expires)
    check(expires > c.now + 2000, 401, 'reauthorize', 'Renew access before claiming work.')
    const name = a.slots[idx]!.name ?? c.actor.name
    c.query(
      `INSERT INTO sessions(id,project,task,actor,agent_name,contributor,state,expires,created,updated,reserved_tokens,reserved_cents,input_digest,inputs,attempt)
    VALUES(?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?)`,
      session,
      a.project,
      t.id,
      c.actor.actor,
      name,
      c.principal,
      expires,
      c.now,
      c.now,
      t.tokens,
      t.cents,
      digest,
      json(pinned),
      t.attempts + 1,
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
      version: t.version + 1,
      expires,
      title: t.title,
      brief: t.brief,
      acceptance: t.acceptance,
      source: t.source,
      deadline: t.deadline,
      standard: pinned.standard,
      review: !!(t.needs_review || caps.humanReview),
      limits: { tokens: t.tokens, cents: t.cents },
      prerequisites: pinned.prerequisites.map((row) => [row.id, row.result]),
      notes: pinned.notes.map((row) => [row.id, row.version]),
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
  action: z.enum(['heartbeat', 'checkpoint', 'handoff', 'block', 'submit']),
  progress: description.optional(),
  next: description.optional(),
  artifact: artifactSchema.optional(),
})
export function step(c: Context, body: unknown) {
  c.permit('work')
  const a = parse(stepSchema, body)
  const t = c.task(a.task)
  c.project(t.project, true)
  const s = c.lease(t, a.session)
  c.account(t, s, a.usage)
  check(
    !a.artifact || a.action === 'submit',
    400,
    'invalid_step',
    'Only a submission can include an artifact.',
  )
  if (a.action === 'heartbeat') {
    const expires = Math.min(c.now + c.policy.leaseSeconds * 1000, c.actor.expires)
    c.query('UPDATE sessions SET expires=?,updated=? WHERE id=?', expires, c.now, s.id)
    return { session: s.id, expires }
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
    return { session: s.id, checkpoint: cp, expires }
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
    run = grade(c, t.project, 'urn:admetos:poggle:task:' + t.id, a.artifact, standard, t, s)
    if (standard && run.verdict !== 'pass') {
      state = 'blocked'
      reason = run.reasons.join(' ').slice(0, 1000)
    } else state = !standard || c.policy.humanReview || t.needs_review ? 'review' : 'accepted'
  } else {
    state = a.action === 'block' || t.attempts >= t.max_attempts ? 'blocked' : 'queued'
    reason = a.next!
  }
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
  const contributor = c.one(
    'SELECT 1 FROM sessions WHERE task=? AND (actor=? OR contributor=?) LIMIT 1',
    t.id,
    c.actor.actor,
    c.actor.actor,
  )
  check(
    !contributor,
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
  if (a.decision === 'accept' && r.suite)
    check(r.verdict === 'pass', 409, 'gate_closed', 'The required gate has not passed.')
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
  c.event('review.' + a.decision, t.id, t.project, { run: a.run, review, state })
  return { id: review, task: t.id, state, version: t.version + 1, run: a.run }
}
