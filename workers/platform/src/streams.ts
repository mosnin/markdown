import { z } from 'zod'
import { createHash } from 'node:crypto'
import { eventId } from '../../../src/lib/contracts/event_id'
import { busKinds, maxAttempts, maxStreams, streamLease, topicNames, topics } from '../shared/stream-events'
import { busPredicate, indexedKinds } from './stream-schema'
import { measure } from './meter'
import type { Context } from './context'
import { check, digest, canonical, json, newId, parse, clock, id, version, type Row } from './model'

const recipient = z.string().regex(/^agent:pga_[0-9a-f]{32}$/)
const channel = z.enum(['consumer', 'admetos'])
const selection = z.array(z.enum(topicNames)).min(1).max(topicNames.length)
const stable = z.string().regex(/^[a-f0-9]{64}$/)
const eventKey = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)
const take = z.strictObject({ action: z.literal('take'), id, cursor: clock.optional() })
const ack = { id, ticket: id, digest: stable }
const confirmation = z.strictObject({
  ...ack,
  action: z.literal('confirm'),
  accepted: z.array(eventKey).min(1).max(16),
})
const repeat = z.strictObject({
  ...ack,
  action: z.literal('fail'),
  reason: z.enum(['unavailable', 'mismatch', 'unknown']),
})
export const dispatchSchema = z.discriminatedUnion('action', [take, confirmation, repeat])
const creation = z.strictObject({
  action: z.literal('create'),
  project: id,
  name: z.string().trim().min(1).max(80),
  destination: channel,
  topics: selection,
  agent: recipient.optional(),
})
const update = z.strictObject({
  action: z.enum(['pause', 'retire', 'resume']),
  id,
  expected: version,
  agent: recipient.optional(),
})
export const subscription = z.union([creation, update])

type Stream = ReturnType<typeof describe>
function describe(c: Context, r: Row, enabled: boolean) {
  const due = r.due
  return {
    id: r.id,
    project: r.project,
    name: r.name,
    state: r.state,
    destination: r.destination,
    agent: r.agent,
    topics: JSON.parse(r.topics) as string[],
    created: r.created,
    updated: r.updated,
    version: r.version,
    cursor: r.cursor,
    pending: r.first_seq != null,
    due,
    delivered: r.delivered,
    head: r.head,
    confirmed: r.confirmed,
    attempts: r.attempts,
    inFlight: !!r.ticket && due > c.now,
    reason: r.reason,
    paused: !enabled || c.policy.pause,
    ready:
      r.state === 'active' &&
      enabled &&
      !c.policy.pause &&
      due != null &&
      due <= c.now &&
      r.attempts < maxAttempts,
    afterSeconds:
      due == null || !enabled || c.policy.pause ? 30 : Math.max(0, Math.ceil((due - c.now) / 1000)),
  }
}
function allowed(c: Context) {
  if (!c.manager) {
    c.permit('deliver')
    check(
      c.actor.kind === 'agent' && c.actor.project,
      403,
      'project_grant_required',
      'Use the project delivery grant.',
    )
  }
}
function find(c: Context, key: string) {
  allowed(c)
  const r = c.must('SELECT * FROM streams WHERE id=?', key)
  c.projectFilter(r.project)
  check(c.manager || r.agent === c.actor.actor, 404, 'not_found', 'This subscription is not available.')
  return r
}
export function streams(c: Context, body: unknown) {
  allowed(c)
  const a = parse(
    z.strictObject({ project: id.optional(), retired: z.boolean().default(false), after: id.optional() }),
    body,
  )
  const project = c.projectFilter(a.project)
  check(project, 400, 'project_required', 'Choose a project first.')
  const enabled = c.project(project).status === 'active'
  const items = c.query(
    `SELECT * FROM streams WHERE project=? AND id>? AND state${a.retired ? '=' : '<>'}'retired'` +
      (c.manager ? '' : ' AND agent=?') +
      ' ORDER BY id LIMIT 33',
    project,
    a.after ?? '',
    ...(c.manager ? [] : [c.actor.actor]),
  )
  return {
    items: items.slice(0, maxStreams).map((r) => describe(c, r, enabled)),
    next: items.length > maxStreams ? items[maxStreams - 1]!.id : null,
  }
}
export function stream(c: Context, body: unknown) {
  const a = parse(
    z.strictObject({ id, before: clock.optional(), limit: z.number().int().min(1).max(50).default(5) }),
    body,
  )
  const r = find(c, a.id)
  const receipts = c
    .query(
      'SELECT receipt FROM stream_receipts WHERE stream=? AND cursor<? ORDER BY cursor DESC LIMIT ?',
      r.id,
      a.before ?? Number.MAX_SAFE_INTEGER,
      a.limit + 1,
    )
    .map((x) => JSON.parse(x.receipt))
  return {
    ...describe(c, r, c.project(r.project).status === 'active'),
    receipts: receipts.slice(0, a.limit),
    next: receipts.length > a.limit ? receipts[a.limit - 1].cursor : null,
  }
}
type Directory = { destination: 'admetos' | 'consumer'; project: string; agent?: string }
export function activation(c: Context, body: unknown): Directory | null {
  c.requireManager()
  const a = parse(subscription, body)
  if (a.action === 'create') {
    c.project(a.project, true)
    check(
      a.destination === 'consumer'
        ? !!a.agent
        : !a.agent && a.topics.length === 1 && a.topics[0] === 'verification',
      400,
      'recipient_required',
      'Choose a delivery grant or only verification for Admetos.',
    )
    return a
  }
  if (a.action !== 'resume') return null
  const r = find(c, a.id)
  c.expected(r.version, a.expected)
  c.project(r.project, true)
  return { destination: r.destination, project: r.project, agent: a.agent ?? r.agent }
}
function base(c: Context, id: string) {
  const r = c.must('SELECT * FROM streams WHERE id=?', id)
  return describe(c, r, c.project(r.project).status === 'active')
}
export function configure(c: Context, body: unknown): Stream {
  const a = parse(subscription, body)
  const route = activation(c, body)
  if (route?.agent)
    check(
      !c.one('SELECT 1 FROM meta WHERE id=?', 'revoked:' + route.agent),
      409,
      'recipient_revoked',
      'Choose a current project grant.',
    )
  if (a.action === 'create') {
    check(new Set(a.topics).size === a.topics.length, 400, 'duplicate_topic', 'Select each topic once.')
    const current = c.query(
      "SELECT destination FROM streams WHERE project=? AND state<>'retired'",
      a.project,
    )
    check(current.length < maxStreams, 409, 'stream_limit', 'Retire an unused subscription first.')
    check(
      a.destination !== 'admetos' || !current.some((x) => x.destination === 'admetos'),
      409,
      'already_connected',
      'This project is already connected.',
    )
    const key = newId('sub')
    const cursor = c.must('SELECT COALESCE(MAX(seq),0) cursor FROM events').cursor
    c.query(
      `INSERT INTO streams(id,project,name,destination,agent,topics,state,created,updated,cursor)
      VALUES(?,?,?,?,?,?,'active',?,?,?)`,
      key,
      a.project,
      a.name,
      a.destination,
      a.agent ?? null,
      json(a.topics),
      c.now,
      c.now,
      cursor,
    )
    const kinds: readonly string[] =
      a.destination === 'admetos' ? busKinds : a.topics.flatMap((t) => [...topics[t]])
    for (const kind of kinds) c.query('INSERT INTO stream_filters VALUES(?,?,?)', a.project, kind, key)
    c.event('stream.created', key, a.project, { destination: a.destination, topics: a.topics, version: 1 })
    return base(c, key)
  }
  const r = find(c, a.id)
  c.expected(r.version, a.expected)
  check(
    r.state !== 'retired' &&
      (a.action === 'retire' || (r.state === 'active' ? a.action === 'pause' : a.action === 'resume')),
    409,
    'stream_changed',
    'Read the current state before changing this subscription.',
  )
  check(
    !a.agent || (a.action === 'resume' && r.destination === 'consumer'),
    400,
    'invalid_recipient',
    'Assign a replacement grant only when resuming a consumer.',
  )
  const state = a.action === 'pause' ? 'paused' : a.action === 'resume' ? 'active' : 'retired'
  // Invalidate any old ticket. A paused delivery can already have reached
  // the receiver. Reissue the exact bytes and ids when the user resumes.
  c.query(
    `UPDATE streams SET state=?,agent=?,updated=?,version=version+1,ticket=NULL,
     reason=NULL,attempts=0,due=?,body=?,digest=?,first_seq=? WHERE id=?`,
    state,
    a.agent ?? r.agent,
    c.now,
    state === 'active' && r.first_seq != null ? c.now : null,
    state === 'retired' ? null : r.body,
    state === 'retired' ? null : r.digest,
    state === 'retired' ? null : r.first_seq,
    r.id,
  )
  if (state === 'retired')
    c.query('DELETE FROM stream_filters WHERE project=? AND stream=?', r.project, r.id)
  c.event('stream.' + state, r.id, r.project, {
    version: r.version + 1,
    reassigned: !!a.agent && a.agent !== r.agent,
  })
  return base(c, r.id)
}
export function revokeStreams(c: Context, agent: string) {
  c.query(
    `UPDATE streams SET state='held',ticket=NULL,due=NULL,version=version+1,updated=?,reason='revoked'
    WHERE agent=? AND state<>'retired'`,
    c.now,
    agent,
  )
}

// Merge a bounded number of indexed seeks. The next candidate never has to
// scan unrelated journal entries, even on a single sparse topic.
function next(c: Context, r: Row, after: number, limit: number) {
  const isBus = r.destination === 'admetos'
  const kinds: readonly string[] = isBus
    ? busKinds
    : (JSON.parse(r.topics) as (keyof typeof topics)[]).flatMap((k) => [...topics[k]])
  // A batch normally starts at a known head. Try a bounded primary-key
  // range first. No subscription, even for a quiet project in a busy
  // organization, is allowed to scan an unbounded gap in the journal.
  const dense: number[] = []
  if (!isBus) {
    const start = after === r.cursor ? r.first_seq : after + 1
    const end = start + (limit === 1 ? 3 : 31)
    const adjacent = c.query(
      `SELECT seq,kind FROM events NOT INDEXED WHERE seq BETWEEN ? AND ? AND private_to IS NULL
       AND project=? ORDER BY seq`,
      start,
      end,
      r.project,
    )
    for (const e of adjacent)
      if (kinds.includes(e.kind)) {
        dense.push(e.seq)
        if (dense.length === limit) return dense
      }
    after = end
    limit -= dense.length
  }
  const query = `SELECT seq FROM events INDEXED BY ${isBus ? 'bus_feed' : 'stream_feed'}
      WHERE project=? AND private_to IS NULL AND ${isBus ? busPredicate : indexedKinds} AND kind=? AND seq>?
      ORDER BY seq LIMIT ?`
  const heads = kinds.flatMap((k) => c.query(query, r.project, k, after, limit).map((x) => x.seq as number))
  return dense.concat(heads.sort((a, b) => a - b).slice(0, limit))
}
function projectEvent(c: Context, r: Row, e: Row) {
  const detail = JSON.parse(e.detail)
  const at = e.created as number
  const bus = r.destination === 'admetos'
  const seed = bus
    ? `poggle-event:verification.${e.kind === 'verification.pass' ? 'passed' : 'failed'}:${e.ref}`
    : `poggle-change:${c.actor.org}:${r.project}:${e.seq}:${e.kind}:${e.ref}`
  const id = eventId(at, createHash('sha256').update(seed).digest())
  if (bus)
    return {
      id,
      at,
      run: e.ref,
      subject: 'urn:admetos:poggle:task:' + detail.task,
      suite: detail.suite,
      verdict: e.kind === 'verification.pass' ? 'pass' : 'fail',
    }
  // Avoid projecting arbitrary text, including sender-selected subjects.
  return {
    id,
    at,
    seq: e.seq,
    kind: e.kind,
    ref: e.ref,
    ...(Number.isInteger(detail.version) ? { version: detail.version } : {}),
    ...(detail.run ? { run: detail.run } : {}),
    ...(detail.task ? { task: detail.task } : {}),
  }
}
function reserve(c: Context, r: Row) {
  check(
    r.state === 'active' && r.first_seq != null && r.due != null && r.due <= c.now,
    409,
    'not_ready',
    'Read the subscription before requesting a batch.',
  )
  if (r.attempts >= maxAttempts) {
    hold(c, r, 'timeout')
    return { held: true as const, id: r.id }
  }
  let body = r.body
  if (!body) {
    const seqs = next(c, r, r.cursor, 16)
    check(
      seqs.length > 0 && seqs[0] === r.first_seq,
      503,
      'stream_unavailable',
      'Check the retained event journal.',
    )
    const rows = c.query(
      `SELECT seq,kind,ref,created,detail FROM events WHERE seq IN (${seqs.map(() => '?').join(',')}) ORDER BY seq`,
      ...seqs,
    )
    body = canonical({
      v: 1,
      project: r.project,
      stream: r.id,
      cursor: seqs.at(-1),
      events: rows.map((e) => projectEvent(c, r, e)),
    })
  }
  if (r.attempts) measure(c.db, c.now, 'deliveryRetries')
  const hash = digest(body)
  const ticket = newId('batch')
  const due = c.now + streamLease
  c.query(
    'UPDATE streams SET attempts=attempts+1,body=?,ticket=?,digest=?,due=?,updated=? WHERE id=?',
    body,
    ticket,
    hash,
    due,
    c.now,
    r.id,
  )
  return {
    held: false as const,
    id: r.id,
    ticket,
    digest: hash,
    batch: JSON.parse(body),
    useBefore: due,
    attempt: r.attempts + 1,
  }
}
function hold(c: Context, r: Row, reason: string) {
  c.query(
    "UPDATE streams SET state='held',version=version+1,ticket=NULL,due=NULL,reason=?,updated=? WHERE id=?",
    reason,
    c.now,
    r.id,
  )
  c.event('stream.held', r.id, r.project, { reason, attempts: r.attempts })
}
function fail(c: Context, r: Row, reason: string, manual = false) {
  if (manual || r.attempts >= maxAttempts) hold(c, r, reason)
  else {
    const jitter = parseInt(r.digest.slice(0, 4), 16) % 1000
    const delay = Math.min(300000, 2000 * 2 ** Math.max(0, r.attempts - 1)) + jitter
    c.query(
      'UPDATE streams SET ticket=NULL,reason=?,updated=?,due=? WHERE id=?',
      reason,
      c.now,
      c.now + delay,
      r.id,
    )
  }
  return base(c, r.id)
}
function confirm(c: Context, r: Row, accepted: string[]) {
  const packet = JSON.parse(r.body)
  const ids = packet.events.map((e: Row) => e.id)
  check(
    ids.length === accepted.length && ids.every((k: string, i: number) => k === accepted[i]),
    409,
    'incomplete_receipt',
    'Confirm every event id in the original order.',
  )
  measure(c.db, c.now, r.destination === 'consumer' ? 'receiverReports' : 'busConfirmed', ids.length)
  const record = {
    v: 1,
    id: r.id,
    cursor: packet.cursor,
    after: r.cursor,
    digest: r.digest,
    accepted,
    previous: r.head,
    at: c.now,
    by: r.agent ?? 'admetos',
    attempts: r.attempts,
  }
  const receipt = { ...record, head: digest(canonical(record)) }
  const eligible = next(c, r, packet.cursor, 1)[0] ?? null
  c.query('INSERT INTO stream_receipts VALUES(?,?,?)', r.id, packet.cursor, json(receipt))
  c.query(
    `UPDATE streams SET cursor=?,first_seq=?,delivered=delivered+?,head=?,confirmed=?,attempts=0,due=?,
    ticket=NULL,body=NULL,digest=NULL,reason=NULL,updated=? WHERE id=?`,
    packet.cursor,
    eligible,
    ids.length,
    receipt.head,
    c.now,
    eligible == null ? null : c.now,
    c.now,
    r.id,
  )
  return { id: r.id, receipt, pending: eligible != null }
}
export function dispatch(c: Context, body: unknown) {
  const a = parse(dispatchSchema, body)
  const r = find(c, a.id)
  check(
    r.destination === 'consumer' && r.agent === c.actor.actor && c.actor.kind === 'agent',
    403,
    'grant_required',
    'Use the selected consumer grant.',
  )
  if (a.action === 'take') {
    check(!c.policy.pause, 409, 'paused', 'Workspace dispatch is paused.')
    c.project(r.project, true)
    if (a.cursor !== undefined) c.expected(r.cursor, a.cursor)
    return reserve(c, r)
  }
  check(
    r.state === 'active' && r.ticket === a.ticket && r.digest === a.digest && r.due > c.now,
    409,
    'ticket_changed',
    'Read the stream and deduplicate the next delivery.',
  )
  return a.action === 'fail' ? fail(c, r, a.reason) : confirm(c, r, a.accepted)
}
export function reserveBus(c: Context) {
  const r = c.one(
    `SELECT * FROM streams WHERE destination='admetos' AND state='active' AND due IS NOT NULL AND due<=?
     ORDER BY due,id LIMIT 1`,
    c.now,
  )
  if (!r) return
  if (c.policy.pause || c.project(r.project).status !== 'active') {
    hold(c, r, 'project_paused')
    return
  }
  const delivery = reserve(c, r)
  if (!delivery.held) return { ...delivery, project: r.project }
}
export type Dispatch = NonNullable<ReturnType<typeof reserveBus>>
export function finishBus(
  c: Context,
  delivery: Dispatch,
  reply: { ok: true; value: { accepted: string[] } } | { ok: false; status: number },
) {
  const r = c.one(
    "SELECT * FROM streams WHERE id=? AND destination='admetos' AND state='active' AND ticket=? AND digest=? AND due>?",
    delivery.id,
    delivery.ticket,
    delivery.digest,
    c.now,
  )
  if (!r) return
  if (!reply.ok)
    return fail(c, r, reply.status === 403 ? 'installation_required' : 'unavailable', reply.status === 403)
  const ids = reply.value?.accepted
  if (
    !Array.isArray(ids) ||
    ids.length !== delivery.batch.events.length ||
    ids.some((id, i) => id !== delivery.batch.events[i].id)
  )
    return fail(c, r, 'mismatch')
  return confirm(c, r, ids)
}

export function sweepStreams(c: Context) {
  for (const r of c.query(
    `SELECT * FROM streams WHERE destination='consumer' AND attempts>=8 AND state='active'
      AND due IS NOT NULL AND due<=? ORDER BY due LIMIT 50`,
    c.now,
  ))
    hold(c, r, 'timeout')
}
