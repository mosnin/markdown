import { z } from 'zod'
import type { Context } from './context'
import { check, id, pageSize, parse, version, type Row } from './model'

const steerSchema = z.strictObject({
  session: id,
  expected: z.number().int().nonnegative().safe(),
  kind: z.enum(['advise', 'confirm', 'pause', 'resume', 'stop']),
  message: z.string().trim().min(1).max(2000),
})
export function assignment(c: Context, key: string) {
  const s = c.must(
    `SELECT s.id,s.agent_name,s.actor,s.contributor,s.state,s.project,s.expires,s.task,s.input_digest,
      p.status,p.author,t.session active_session,t.state task_state,t.title
    FROM sessions s JOIN projects p ON p.id=s.project JOIN tasks t ON t.id=s.task
    WHERE s.id=? AND NOT EXISTS(SELECT 1 FROM reproduction_attempts r WHERE r.session=s.id)`,
    key,
  )
  c.projectFilter(s.project)
  const active =
    s.state === 'active' &&
    s.task_state === 'active' &&
    s.expires > c.now &&
    s.status === 'active' &&
    s.active_session === s.id
  const manage = c.human && (c.manager || s.author === c.actor.actor)
  return { s, active, manage, mine: s.actor === c.actor.actor }
}

// The latest message never overwrites earlier required instructions.
export function control(c: Context, session: string) {
  const latest = c.one(
    'SELECT version FROM guidance WHERE session=? ORDER BY version DESC LIMIT 1',
    session,
  )
  if (!latest) return { version: 0, paused: false, pending: 0 }
  const last = c.one(
    "SELECT kind FROM guidance WHERE session=? AND kind IN ('pause','resume') ORDER BY version DESC LIMIT 1",
    session,
  )
  const pending = c.must(
    "SELECT count(*) n FROM guidance WHERE session=? AND kind='confirm' AND acknowledged IS NULL",
    session,
  ).n
  return { version: latest.version as number, paused: last?.kind === 'pause', pending: pending as number }
}
export function assertAdvance(c: Context, session: string) {
  const state = control(c, session)
  check(
    !state.paused,
    409,
    'session_paused',
    'The project lead paused this session. Wait for a resume instruction.',
  )
  check(!state.pending, 409, 'guidance_pending', 'Acknowledge required instructions before continuing.')
}
export function acknowledge(c: Context, session: string, value?: number) {
  if (value === undefined) return
  const message = c.must('SELECT * FROM guidance WHERE session=? AND version=?', session, value)
  if (message.acknowledged) return
  c.query('UPDATE guidance SET acknowledged=? WHERE session=? AND version=?', c.now, session, value)
  const s = c.must('SELECT task,project FROM sessions WHERE id=?', session)
  c.event('session.acknowledged', s.task, s.project, { session, version: value })
}

// A receipt describes the original lease. It cannot prove the lease is
// still usable. Recheck ownership, input lineage and controls together.
export function sessionAssignment(c: Context, input: unknown) {
  c.permit('work')
  const a = parse(
    z.strictObject({
      session: id,
      task: id,
      inputDigest: z.string().regex(/^[0-9a-f]{64}$/),
      checkpoint: z.boolean().default(false),
    }),
    input,
  )
  const { s, active, mine } = assignment(c, a.session)
  check(mine && s.task === a.task, 403, 'not_owner', 'Use the original assignment and grant.')
  check(s.input_digest === a.inputDigest, 409, 'inputs_changed', 'Use the original assignment digest.')
  const identity = {
    org: c.actor.org,
    project: s.project,
    actor: s.actor,
    task: s.task,
    session: s.id,
    now: c.now,
  }
  if (!active) return { ...identity, active: false, blocked: 'inactive' }
  const t = c.task(s.task)
  const lease = c.lease(t, s.id)
  const state = control(c, s.id)
  const interacted =
    c.one('SELECT 1 FROM tool_calls WHERE session=? LIMIT 1', s.id) ||
    c.one('SELECT 1 FROM effect_checks WHERE session=? LIMIT 1', s.id)
  const blocked =
    c.policy.pause || (!c.human && !c.policy.allowAgents)
      ? 'paused'
      : state.paused
        ? 'session_paused'
        : state.pending
          ? 'guidance_pending'
          : interacted
            ? 'external_action'
            : null
  const checkpoint = c.one(
    'SELECT id,created' +
      (a.checkpoint ? ',progress,next_step' : '') +
      ' FROM checkpoints WHERE session=? ORDER BY created DESC,rowid DESC LIMIT 1',
    s.id,
  )
  return {
    ...identity,
    active: true,
    inputDigest: s.input_digest,
    expires: s.expires,
    version: t.version,
    blocked,
    usage: { tokens: lease.tokens, cents: lease.cents },
    guidance: state.version,
    checkpoint: checkpoint ?? null,
  }
}

export function sessionControl(c: Context, input: unknown) {
  const a = parse(
    z.strictObject({ session: id, after: version.or(z.literal(0)).default(0), limit: pageSize }),
    input,
  )
  const { s, active, manage, mine } = assignment(c, a.session)
  check(c.human || mine, 403, 'not_owner', 'Use the current assignment owner to read guidance.')
  const current = control(c, s.id)
  const rows = c.query(
    'SELECT version,kind,actor,name,message,created,acknowledged FROM guidance WHERE session=? AND version>? ORDER BY version LIMIT ?',
    s.id,
    a.after,
    a.limit + 1,
  )
  const items = rows.slice(0, a.limit)
  const tool = c.one(
    `SELECT id,version,state,expires FROM tool_calls WHERE session=?
    AND state IN ('pending','approved','started','unknown')`,
    s.id,
  )
  return {
    session: s.id,
    task: s.task,
    project: s.project,
    active,
    expires: s.expires,
    manage: manage && active,
    mine,
    ...current,
    items,
    next: rows.length > a.limit ? items.at(-1)?.version : null,
    ...(tool ? { tool } : {}),
  }
}
export function steer(c: Context, input: unknown) {
  c.requireHuman()
  const a = parse(steerSchema, input)
  const { s, active, manage } = assignment(c, a.session)
  check(
    manage,
    403,
    'forbidden',
    'Only the project owner or a workspace administrator can guide this session.',
  )
  check(active, 409, 'lease_lost', 'This assignment has already ended.')
  const state = control(c, s.id)
  c.expected(state.version, a.expected)
  check(a.kind !== 'pause' || !state.paused, 409, 'already_paused', 'The session is already paused.')
  check(a.kind !== 'resume' || state.paused, 409, 'not_paused', 'Only a paused session can resume.')
  const next = a.expected + 1
  c.query(
    'INSERT INTO guidance VALUES(?,?,?,?,?,?,?,NULL)',
    s.id,
    next,
    a.kind,
    c.actor.actor,
    c.actor.name,
    a.message,
    c.now,
  )
  if (a.kind === 'stop') {
    c.query("UPDATE sessions SET state='interrupted',updated=? WHERE id=?", c.now, s.id)
    c.query(
      `UPDATE tasks SET state='blocked',reason='Stopped by a project lead',session=NULL,assignee=NULL,version=version+1,updated=?
    WHERE id=? AND session=?`,
      c.now,
      s.task,
      s.id,
    )
  }
  c.event('session.' + a.kind, s.task, s.project, { session: s.id, version: next })
  return { session: s.id, version: next, kind: a.kind, active: a.kind !== 'stop' }
}

export function progress(c: Context, session: string, action: string, ack?: number): Row {
  acknowledge(c, session, ack)
  if (action === 'submit') {
    assertAdvance(c, session)
    check(
      !c.one(
        "SELECT 1 FROM tool_calls WHERE session=? AND state IN ('pending','approved','started','unknown')",
        session,
      ),
      409,
      'tool_unresolved',
      'Close the tool request and check its outcome before submitting.',
    )
  }
  if (action !== 'checkpoint' && action !== 'heartbeat') return {}
  const flags = control(c, session)
  return flags.version ? { guidance: flags } : {}
}
