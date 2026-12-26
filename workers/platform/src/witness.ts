import { z } from 'zod'
import { processor } from './builtin-config'
import { builtinSkill } from '../shared/builtin'
import { parse, check, id, title, slug, canonical, digest } from './model'
import type { Context } from './context'
import { artifactSchema, hasOutput } from './verification'

// A witness is a separate principal with no project read capability. It receives
// the original requirement and pinned inputs, never the answer, suite, prior
// checkpoint, reviews or feedback it could use to guess the submitted result.
function exclusive(c: Context) {
  const a = c.actor
  c.permit('witness')
  check(
    a.kind === 'agent' &&
      !a.browser &&
      a.permissions.length === 1 &&
      a.project &&
      a.sponsor?.startsWith('user:'),
    403,
    'independent_required',
    'Use a dedicated, independently sponsored reproduction grant.',
  )
  return a.project
}
const claim = z.strictObject({
  action: z.literal('claim'),
  task: id.optional(),
  skills: z.array(slug).max(32).default([]),
  processors: z.array(processor.shape.kind).min(1).max(8).optional(),
})
const totals = z.strictObject({
  tokens: z.number().int().nonnegative().max(1000000000),
  cents: z.number().int().nonnegative().max(1000000000),
})
const fields = { session: id, usage: totals }
const command = z.discriminatedUnion('action', [
  claim,
  z.strictObject({ ...fields, action: z.literal('heartbeat') }),
  z.strictObject({ ...fields, action: z.literal('block'), method: title }),
  z.strictObject({ ...fields, action: z.literal('submit'), method: title, artifact: artifactSchema }),
])
const query = z.discriminatedUnion('view', [
  z.strictObject({ view: z.literal('focus') }),
  z.strictObject({ view: z.literal('note'), session: id, id }),
  z.strictObject({ view: z.literal('prerequisite'), session: id, id }),
  z.strictObject({ view: z.literal('assignment'), session: id }),
])
function reserve(c: Context, project: string, a: z.infer<typeof claim>) {
  const p = c.project(project, true)
  const { count, cents, budget } = c.capacity(p, 1)
  if (count <= 0) return { lease: null, reason: 'capacity', afterSeconds: 15 }
  // The identity that sponsored any producer, including a previous attempt,
  // cannot reproduce that task. Keep a delegated subject stable across grants.
  const candidate = c.one(
    `SELECT w.run,w.task,w.attempts FROM reproductions w
 JOIN tasks t ON t.id=w.task AND t.result=w.run AND t.project=w.project
 WHERE w.project=? AND t.state='review' AND w.outcome IS NULL
 AND (? IS NULL OR w.task=?) AND ${
   a.processors
     ? "t.skill=? AND EXISTS (SELECT 1 FROM processors bp WHERE bp.task=t.id AND bp.project=w.project AND json_extract(bp.config,'$.kind') IN (SELECT value FROM json_each(?)))"
     : '(t.skill IS NULL OR t.skill IN (SELECT value FROM json_each(?)))'
 }
 AND t.cents<=? AND t.tokens<=?
 AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.task=t.id AND s.state='active')
 AND NOT EXISTS (
    SELECT 1 FROM sessions s LEFT JOIN session_subjects u ON u.session=s.id
    WHERE s.task=t.id AND NOT EXISTS(SELECT 1 FROM reproduction_attempts a WHERE a.session=s.id)
    AND (s.actor=? OR s.contributor=? OR u.subject=?))
 ORDER BY w.submitted,w.run LIMIT 1`,
    project,
    a.task ?? null,
    a.task ?? null,
    ...(a.processors ? [builtinSkill] : []),
    JSON.stringify(a.processors ?? a.skills),
    cents ?? Number.MAX_SAFE_INTEGER,
    budget.tokens ?? Number.MAX_SAFE_INTEGER,
    c.actor.actor,
    c.principal,
    c.actor.subject ?? null,
  )
  if (!candidate) return { lease: null, reason: 'no_match', afterSeconds: 20 }
  const task = c.task(candidate.task)
  const { pinned, digest: hash, ready } = c.inputs(task)
  const original = c.must(
    'SELECT s.input_digest FROM runs r JOIN sessions s ON s.id=r.session WHERE r.id=?',
    candidate.run,
  )
  check(ready && hash === original.input_digest, 409, 'inputs_changed', 'The inputs must be checked again.')
  const { session } = c.reserve(task, candidate.attempts + 1, c.actor.name, pinned, hash)
  c.query('INSERT INTO reproduction_attempts VALUES(?,?)', session, candidate.run)
  c.query('UPDATE reproductions SET session=?,attempts=attempts+1 WHERE run=?', session, candidate.run)
  c.event('reproduction.started', task.id, project, { session })
  return { lease: brief(c, active(c, project, session)) }
}
function active(c: Context, project: string, session: string) {
  const s = c.one(
    `SELECT s.*,w.run FROM sessions s JOIN reproductions w ON w.session=s.id
 WHERE s.id=? AND s.actor=? AND s.project=? AND s.contributor=? AND s.state='active'
 AND s.expires>? AND w.outcome IS NULL`,
    session,
    c.actor.actor,
    project,
    c.principal,
    c.now,
  )
  check(s, 409, 'lease_lost', 'This reproduction assignment is unavailable.')
  const t = c.task(s.task)
  const inputs = c.inputs(t)
  check(
    t.result === s.run && t.state === 'review' && inputs.ready && s.input_digest === inputs.digest,
    409,
    'inputs_changed',
    'A pinned input changed. Stop this check.',
  )
  return { s, t, inputs: inputs.pinned }
}
function brief(c: Context, { s, t, inputs }: ReturnType<typeof active>) {
  return {
    task: t.id,
    session: s.id,
    expires: s.expires,
    title: t.title,
    brief: t.brief,
    ...(t.skill === builtinSkill
      ? {
          builtin: JSON.parse(
            c.must('SELECT config FROM processors WHERE task=? AND project=?', t.id, t.project).config,
          ),
        }
      : {}),
    acceptance: t.acceptance,
    goal: c.project(t.project, true).goal,
    source: t.source,
    notes: inputs.notes.map((n) => [n.id, n.version, n.digest]),
    prerequisites: inputs.prerequisites.map((p) => [p.id, p.version]),
    limits: { tokens: t.tokens, cents: t.cents },
    usage: { tokens: s.tokens, cents: s.cents },
  }
}
export function witnessRead(c: Context, body: unknown) {
  const project = exclusive(c)
  const a = parse(query, body)
  if (a.view === 'focus')
    return {
      org: c.actor.org,
      project,
      actor: c.actor.actor,
      permissions: c.actor.permissions,
      active: c.project(project).status === 'active' && !c.policy.pause,
      expires: c.actor.expires,
      now: c.now,
      assigned: c.query(
        "SELECT id session,task,expires FROM sessions WHERE actor=? AND project=? AND state='active' AND expires>? ORDER BY expires LIMIT 128",
        c.actor.actor,
        project,
        c.now,
      ),
    }
  const current = active(c, project, a.session)
  if (a.view === 'assignment') return brief(c, current)
  if (a.view === 'note') {
    const n = current.inputs.notes.find((n) => n.id === a.id)
    check(n, 404, 'unknown_input', 'Use a pinned note from this assignment.')
    return c.must(
      'SELECT id,version,digest,title,body FROM notes WHERE id=? AND version=? AND project=? AND digest=?',
      a.id,
      n.version,
      project,
      n.digest,
    )
  }
  const p = current.inputs.prerequisites.find((p) => p.id === a.id)
  check(p, 404, 'unknown_input', 'Use a pinned prerequisite from this assignment.')
  const source = c.must(
    'SELECT artifact FROM runs WHERE task=? AND project=? AND id=?',
    p.id,
    project,
    p.result,
  )
  return { task: p.id, version: p.version, artifact: JSON.parse(source.artifact) }
}
export function witness(c: Context, body: unknown) {
  const project = exclusive(c)
  const a = parse(command, body)
  if (a.action === 'claim') return reserve(c, project, a)
  const { s, t } = active(c, project, a.session)
  c.project(project, true)
  c.account(t, s, a.usage)
  if (a.action === 'heartbeat') {
    const expires = Math.min(c.now + c.policy.leaseSeconds * 1000, c.actor.expires)
    c.query('UPDATE sessions SET expires=?,updated=? WHERE id=?', expires, c.now, s.id)
    return { session: s.id, expires }
  }
  const record = JSON.parse(
    c.must('SELECT body FROM runs WHERE id=? AND task=? AND project=?', s.run, t.id, project).body,
  )
  let observed: string | null = null
  if (a.action === 'submit') {
    check(hasOutput(a.artifact), 400, 'missing_output', 'Provide an independently calculated output.')
    const bytes = canonical(a.artifact)
    check(bytes.length <= 65536, 413, 'output_too_large', 'Task evidence is limited to 64 Ki characters.')
    observed = digest(bytes)
  }
  const outcome = !observed ? 'unresolved' : observed === record.output_digest ? 'matched' : 'mismatch'
  const matched = outcome === 'matched'
  const manual =
    c.policy.humanReview || record.requirement.review || !record.suite || record.verdict !== 'pass'
  const state = !matched ? 'blocked' : manual ? 'review' : 'accepted'
  const reason =
    outcome === 'mismatch'
      ? 'Independent output differed from the submission.'
      : !matched
        ? 'The independent runner could not reproduce this result.'
        : null
  c.query(
    'UPDATE reproductions SET outcome=?,observed=?,method=?,finished=? WHERE run=? AND session=?',
    outcome,
    observed,
    a.method,
    c.now,
    s.run,
    s.id,
  )
  c.query('UPDATE sessions SET state=?,updated=? WHERE id=?', matched ? 'submitted' : 'failed', c.now, s.id)
  c.query(
    'UPDATE tasks SET state=?,reason=?,updated=?,version=version+1 WHERE id=?',
    state,
    reason,
    c.now,
    t.id,
  )
  c.event('reproduction.' + outcome, t.id, project, { session: s.id, run: s.run, state })
  c.event('work.' + state, t.id, project, { session: s.id, run: s.run, state })
  return { task: t.id, session: s.id, outcome, state }
}
// The receipt retains the independent identity, the version of the method
// reported by the runner and the server-computed digest of its submission.
export function reproduction(c: Context, run: string) {
  return (
    c.one(
      `SELECT w.run,w.outcome,w.observed,w.method,w.finished,w.attempts,w.session,
    s.actor,s.contributor sponsor,s.input_digest,s.tokens,s.cents,
    CASE WHEN w.outcome IS NOT NULL THEN w.outcome WHEN s.state='active' AND s.expires>? THEN 'checking' ELSE 'pending' END status
    FROM reproductions w LEFT JOIN sessions s ON s.id=w.session WHERE w.run=?`,
      c.now,
      run,
    ) ?? null
  )
}
