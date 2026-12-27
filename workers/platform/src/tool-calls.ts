// Authorize one exact invocation on one live lease. An authorization is never
// evidence that a provider accepted the request. This Worker executes no
// user-supplied commands, addresses, credentials or tools.
import { z } from 'zod'
import type { Context } from './context'
import { assignment, assertAdvance, control } from './control'
import { canonical, check, digest, id, newId, pageSize, parse, version, type Row } from './model'
const note = z.string().trim().min(1).max(1200)
const input = z.record(z.string().min(1).max(96), z.unknown())
const tool = z.string().regex(/^[a-z][a-z0-9_-]{0,47}\.[a-z][a-z0-9_.-]{0,71}$/)
const target = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._~:@/+~-]{0,191}$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const modify = { id, expected: version }
const action = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('request'),
    session: id,
    tool,
    target,
    arguments: input,
    reason: note,
    timeoutSeconds: z.number().int().min(15).max(3600).default(600),
  }),
  z.strictObject({ ...modify, action: z.literal('take'), digest: hash, intent: hash.optional() }),
  z.strictObject({ ...modify, action: z.literal('cancel'), reason: note }),
  z.strictObject({
    ...modify,
    action: z.literal('report'),
    outcome: z.enum(['reported', 'no_effect', 'unknown']),
    evidence: note,
    effect: z.string().trim().min(1).max(256).optional(),
  }),
])
const decide = z.discriminatedUnion('action', [
  z.strictObject({ ...modify, action: z.literal('approve'), reason: note, arguments: input.optional() }),
  z.strictObject({ ...modify, action: z.literal('reject'), reason: note }),
  z.strictObject({
    ...modify,
    action: z.literal('resolve'),
    outcome: z.enum(['confirmed', 'no_effect']),
    reason: note,
    effect: z.string().trim().min(1).max(256).optional(),
  }),
])
const current = "('pending','approved')"
const waiting = "('pending','approved','started','unknown')"
export const held = `EXISTS(SELECT 1 FROM tool_calls k WHERE k.project=t.project AND k.task=t.id AND k.state IN ('started','unknown'))`
function serialized(args: Row) {
  const encoded = canonical(args)
  check(
    new TextEncoder().encode(encoded).length <= 8192,
    413,
    'arguments_too_large',
    'Keep tool arguments below 8 KiB.',
  )
  check(
    !/"(?:[a-z0-9_-]{0,95}[_-])?(?:password|passphrase|authorization|token|api[_-]?key|secret|cookie|private[_-]?key|credential|credentials)"\s*:/i.test(
      encoded,
    ) && !/\bBearer\s+\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bpga_[A-Za-z0-9_-]{40,}/i.test(encoded),
    400,
    'sensitive_arguments',
    'Use a host-side connection. Remove sensitive fields from tool arguments.',
  )
  return encoded
}

function fingerprint(s: Row, name: string, target: string, args: string) {
  return digest(
    canonical({
      agent: s.actor,
      project: s.project,
      task: s.task,
      session: s.id,
      inputs: s.input_digest,
      tool: name,
      target,
      arguments: JSON.parse(args),
    }),
  )
}
function summary(r: Row) {
  return {
    id: r.id,
    project: r.project,
    task: r.task,
    session: r.session,
    state: r.state,
    version: r.version,
    digest: r.hash ?? r.initial_hash,
    expires: r.expires,
  }
}
function saved(c: Context, key: string) {
  const r = c.must('SELECT * FROM tool_calls WHERE id=?', key)
  c.event('tool.' + r.state, r.task, r.project, {
    tool: r.tool,
    call: r.id,
    version: r.version,
    session: r.session,
  })
  return summary(r)
}
function inspect(c: Context, key: string) {
  const r = c.must('SELECT * FROM tool_calls WHERE id=?', key)
  const { s, active, manage, mine } = assignment(c, r.session)
  // A separate project lead reviews work in a team. The owner of a personal
  // workspace may review a personally sponsored agent but never an own call.
  const peer =
    manage && !mine && (s.contributor !== c.actor.actor || (c.actor.personal && c.actor.role === 'owner'))
  const fresh = active && r.expires > c.now
  const can = {
    approve: peer && fresh && r.state === 'pending',
    reject: peer && fresh && r.state === 'pending',
    resolve: peer && r.state === 'unknown',
    cancel: mine && active && ['pending', 'approved'].includes(r.state),
    take: mine && fresh && r.state === 'approved' && !c.policy.pause,
    report: mine && active && r.state === 'started',
  }
  return { s, r, active, mine, can, privileged: mine || manage }
}
function request(c: Context, a: Extract<z.infer<typeof action>, { action: 'request' }>) {
  const { s } = assignment(c, a.session)
  const t = c.task(s.task)
  c.project(t.project, true)
  c.lease(t, s.id)
  check(!c.policy.pause, 409, 'dispatch_paused', 'New tool requests are paused.')
  assertAdvance(c, s.id)
  check(
    !c.one(`SELECT 1 FROM tool_calls WHERE session=? AND state IN ${waiting}`, s.id),
    409,
    'tool_pending',
    'Close the existing request first.',
  )
  const args = serialized(a.arguments)
  const key = newId('call')
  c.query(
    `INSERT INTO tool_calls(id,project,task,session,requester,tool,target,args,reason,initial_hash,state,version,created,updated,expires)
     VALUES(?,?,?,?,?,?,?,?,?,?,'pending',1,?,?,?)`,
    key,
    s.project,
    s.task,
    s.id,
    c.actor.actor,
    a.tool,
    a.target,
    args,
    a.reason,
    fingerprint(s, a.tool, a.target, args),
    c.now,
    c.now,
    c.now + a.timeoutSeconds * 1000,
  )
  return saved(c, key)
}
export function handleTool(c: Context, body: unknown) {
  c.permit('work')
  c.permit('invoke')
  check(c.actor.kind === 'agent', 403, 'agent_required', 'Use a scoped runner.')
  const a = parse(action, body)
  if (a.action === 'request') return request(c, a)
  const { r, s, can, mine } = inspect(c, a.id)
  check(mine, 403, 'not_owner', 'Only the original runner can act on this request.')
  c.expected(r.version, a.expected)
  check(can[a.action], 409, 'tool_unavailable', 'Check the approval, time window and active assignment.')
  const lease = c.lease(c.task(s.task), s.id)
  if (a.action === 'cancel') {
    c.query(
      "UPDATE tool_calls SET state='cancelled',evidence=?,updated=?,version=version+1 WHERE id=?",
      a.reason,
      c.now,
      r.id,
    )
  } else if (a.action === 'take') {
    assertAdvance(c, s.id)
    check(
      a.digest === r.hash &&
        r.hash === fingerprint(s, r.tool, r.target, r.resolved_args) &&
        (a.intent === undefined ||
          a.intent ===
            digest(canonical({ tool: r.tool, target: r.target, arguments: JSON.parse(r.resolved_args) }))),
      409,
      'arguments_changed',
      'Inspect the exact approved arguments and digest.',
    )
    check(
      !c.one(
        "SELECT 1 FROM tool_calls WHERE project=? AND tool=? AND target=? AND state IN ('started','unknown')",
        s.project,
        r.tool,
        r.target,
      ),
      409,
      'target_busy',
      'This tool target is reserved by another invocation.',
    )
    c.query(
      "UPDATE tool_calls SET state='started',started=?,updated=?,version=version+1 WHERE id=?",
      c.now,
      c.now,
      r.id,
    )
    return {
      ...saved(c, r.id),
      tool: r.tool,
      target: r.target,
      arguments: JSON.parse(r.resolved_args),
      effectKey: r.id,
      useBefore: Math.min(lease.expires, r.expires, c.actor.expires),
    }
  } else {
    check(
      a.outcome !== 'reported' || a.effect,
      400,
      'effect_required',
      'Supply the receiving system’s receipt reference.',
    )
    c.query(
      'UPDATE tool_calls SET state=?,effect=?,evidence=?,updated=?,version=version+1 WHERE id=?',
      a.outcome,
      a.effect ?? null,
      a.evidence,
      c.now,
      r.id,
    )
  }
  return saved(c, r.id)
}

export function decideTool(c: Context, body: unknown) {
  c.requireHuman()
  const a = parse(decide, body)
  const { s, r, can } = inspect(c, a.id)
  c.expected(r.version, a.expected)
  check(
    can[a.action],
    403,
    'decision_unavailable',
    'An independent project owner or administrator must review a current request.',
  )
  if (a.action === 'resolve') {
    check(
      a.outcome !== 'confirmed' || a.effect,
      400,
      'effect_required',
      'Supply the verified reference from the receiving product.',
    )
    c.query(
      'UPDATE tool_calls SET state=?,resolver=?,resolution=?,resolved=?,effect=coalesce(?,effect),updated=?,version=version+1 WHERE id=?',
      a.outcome,
      c.actor.actor,
      a.reason,
      c.now,
      a.effect ?? null,
      c.now,
      r.id,
    )
    // A lost assignment keeps its original reservations until reconciliation.
    if (s.state !== 'active') {
      c.query('DELETE FROM active_resources WHERE session=?', s.id)
      if (a.outcome === 'confirmed')
        c.query(
          "UPDATE tasks SET state='blocked',reason='External effect confirmed. Reconcile before resuming.',version=version+1,updated=? WHERE id=? AND state='queued'",
          c.now,
          r.task,
        )
    }
  } else {
    const args = a.action === 'approve' ? (a.arguments ? serialized(a.arguments) : r.args) : null
    c.query(
      `UPDATE tool_calls SET state=?,decision=?,reviewer=?,reviewed=?,resolved_args=?,hash=?,updated=?,version=version+1 WHERE id=?`,
      args ? 'approved' : 'rejected',
      a.reason,
      c.actor.actor,
      c.now,
      args,
      args ? fingerprint(s, r.tool, r.target, args) : null,
      c.now,
      r.id,
    )
  }
  return saved(c, r.id)
}

export function toolCall(c: Context, body: unknown) {
  const a = parse(z.strictObject({ id }), body)
  const { s, r, can, privileged, active } = inspect(c, a.id)
  const steering = control(c, s.id)
  return {
    ...summary(r),
    title: s.title,
    tool: r.tool,
    requester: r.requester,
    name: s.agent_name,
    reviewer: r.reviewer,
    reviewed: r.reviewed,
    created: r.created,
    updated: r.updated,
    started: r.started,
    resolver: r.resolver,
    resolved: r.resolved,
    active,
    expired: ['pending', 'approved'].includes(r.state) && (!active || r.expires <= c.now),
    can: { ...can, take: can.take && !steering.paused && !steering.pending },
    ...(privileged
      ? {
          target: r.target,
          reason: r.reason,
          arguments: JSON.parse(r.args),
          originalDigest: r.initial_hash,
          decision: r.decision,
          resolvedArguments: r.resolved_args ? JSON.parse(r.resolved_args) : null,
          evidence: r.evidence,
          resolution: r.resolution,
          effect: r.effect,
        }
      : {}),
  }
}
export function toolCalls(c: Context, body: unknown) {
  const a = parse(
    z.strictObject({
      project: id.optional(),
      task: id.optional(),
      session: id.optional(),
      limit: pageSize,
      state: z
        .enum([
          'attention',
          'active',
          'pending',
          'approved',
          'rejected',
          'reported',
          'no_effect',
          'confirmed',
          'unknown',
          'cancelled',
          'expired',
          'started',
        ])
        .optional(),
      offset: z.number().int().nonnegative().safe().default(0),
    }),
    body,
  )
  const project = c.projectFilter(a.project)
  const filters: string[] = [],
    args: (string | number)[] = []
  for (const [k, v] of Object.entries({ project, task: a.task, session: a.session })) {
    if (v) {
      filters.push('k.' + k + '=?')
      args.push(v)
    }
  }
  if (a.state === 'attention') filters.push("k.state IN ('pending','unknown')")
  else if (a.state === 'active') filters.push('k.state IN ' + waiting)
  else if (a.state) {
    filters.push('k.state=?')
    args.push(a.state)
  }
  const rows = c.query(
    `SELECT k.id,k.task,k.session,k.project,k.requester,k.tool,k.state,k.version,k.expires,k.updated,t.title,s.agent_name name
    FROM tool_calls k JOIN tasks t ON t.id=k.task JOIN sessions s ON s.id=k.session
    ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''} ORDER BY k.updated DESC,k.id LIMIT ? OFFSET ?`,
    ...args,
    a.limit + 1,
    a.offset,
  )
  return { items: rows.slice(0, a.limit), next: rows.length > a.limit ? a.offset + a.limit : null }
}
export function expireTools(c: Context) {
  for (const { id } of c.query(
    'DELETE FROM tool_alerts WHERE id IN (SELECT id FROM tool_alerts LIMIT 50) RETURNING id',
  )) {
    if (c.one("SELECT 1 FROM tool_calls WHERE id=? AND state='unknown'", id)) saved(c, id)
  }
  for (const { id } of c.query(
    `SELECT id FROM tool_calls WHERE state IN ${current} AND expires<=? ORDER BY expires LIMIT 50`,
    c.now,
  )) {
    c.query("UPDATE tool_calls SET state='expired',updated=?,version=version+1 WHERE id=?", c.now, id)
    saved(c, id)
  }
}
