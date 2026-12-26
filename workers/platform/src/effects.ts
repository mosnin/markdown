// Contracts are approved in the workspace. A caller can request a read of
// that exact condition. No caller supplies the observation, a URL to fetch,
// an organization to read or a credential.
import { z } from 'zod'
import {
  checkEffect,
  stateCheck,
  type ClaimedEffect,
  type StateCheck,
} from '../../../src/lib/verifier/effects'
import type { GraphAnswer } from '../../../src/lib/graph/types'
import type { Grading } from '../../../src/lib/evals/graders'
import { documentTargets, fields } from '../shared/effect-types'
import { canonical, digest, id, check, parse, newId, json, pageSize, urn, type Row } from './model'
import type { AccessBinding } from './interfaces'
import type { Context } from './context'
import { object } from './objects'
import { assertAdvance, assignment } from './control'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const target = z.discriminatedUnion('effect', [
  z.strictObject({ effect: z.literal('record_exists'), urn }),
  z.strictObject({ effect: z.literal('message_sent'), urn }),
  z.strictObject({ effect: z.literal('record_deleted'), urn }),
  z.strictObject({
    effect: z.literal('field_changed'),
    urn,
    field: z.enum(fields),
    value: z.union([z.string().trim().min(1).max(160), z.number().int().nonnegative().safe()]),
    event_id: z
      .string()
      .regex(/^[\w.~-]{1,128}$/)
      .optional(),
  }),
  z.strictObject({
    effect: z.literal('url_serves'),
    target: z.enum(['issuer', 'docs']),
    contains: z.string().trim().min(1).max(160).optional(),
  }),
])
const rule = z.strictObject({
  action: z.literal('create'),
  project: id,
  name: z.string().trim().min(1).max(100),
  condition: target,
  ttl: z.number().int().min(30).max(86400).default(300),
  daily: z.number().int().min(1).max(5000).default(100),
  sessionOnly: z.boolean().default(false),
  requireNewer: z.boolean().default(false),
  viaAdmetos: z.boolean().default(false),
})
const retire = z.strictObject({ action: z.literal('retire'), id, digest: hash })
const request = z.strictObject({ id, digest: hash, session: id.optional() })
export const effectEvidence = z.strictObject({
  kind: z.literal('effect_evidence'),
  expected: z.strictObject({ id, digest: hash }),
})
export type EffectEvidence = z.infer<typeof effectEvidence>
const pointer = z.strictObject({ observation: id })
function lookup(c: Context, key: string) {
  const r = c.must('SELECT * FROM effects WHERE id=?', key)
  c.projectFilter(r.project)
  return r
}
const ruleBody = (r: Row) => ({
  id: r.id,
  project: r.project,
  name: r.name,
  source: r.source,
  condition: JSON.parse(r.claim),
  created: r.created,
  author: r.author,
  ttl: r.ttl,
  daily: r.daily,
  sessionOnly: !!r.session_only,
})
function describe(c: Context, r: Row) {
  const definition = ruleBody(r)
  check(
    r.digest === digest(canonical(definition)),
    503,
    'rule_unavailable',
    'The saved expectation needs review.',
  )
  const used = r.day === c.day ? r.used : 0
  const due = Math.max(r.available || 0, r.lease || 0)
  return {
    ...definition,
    digest: r.digest,
    state: r.retired ? 'retired' : 'active',
    retired: r.retired,
    number: r.number,
    latest: r.latest,
    head: r.head,
    used,
    available: due || null,
    canCheck:
      !r.retired &&
      !c.policy.pause &&
      used < r.daily &&
      due <= c.now &&
      c.actor.permissions.includes('verify'),
    manage: c.manager,
  }
}
function card(c: Context, project: string, urn: string) {
  const obj = object(c, { urn })
  check(obj.project === project, 404, 'not_found', 'Select a record in the same project.')
  const kind = urn.split(':')[3]!
  const { is, state, due } = obj.data.object || {}
  const safe = {
    ...(is ? { is } : {}),
    ...(state ? { state } : {}),
    ...(due ? { due } : {}),
    status: obj.status,
  }
  return {
    revision: obj.revision,
    graph: {
      kind: 'found' as const,
      node: {
        id: urn,
        urns: [urn],
        recent: [],
        records: [
          {
            urn,
            app: 'poggle',
            kind,
            card: safe,
            time: new Date(obj.changed).toISOString(),
          },
        ],
      },
    },
  }
}
export function saveEffect(c: Context, body: unknown) {
  c.requireManager()
  const a = parse(z.discriminatedUnion('action', [rule, retire]), body)
  if (a.action === 'retire') {
    const r = lookup(c, a.id)
    check(!r.retired && r.digest === a.digest, 409, 'rule_changed', 'Read the current expectation.')
    c.query(
      'UPDATE effects SET retired=?,retired_by=?,ticket=NULL,lease=NULL WHERE id=?',
      c.now,
      c.actor.actor,
      r.id,
    )
    c.event('effect.retired', r.id, r.project, { digest: r.digest })
    return { id: r.id, state: 'retired' }
  }
  c.project(a.project, true)
  const count = c.must('SELECT count(*) n FROM effects WHERE project=? AND retired IS NULL', a.project)
  check(count.n < 64, 409, 'effect_limit', 'Retire an unused expectation first.')
  const choice = a.condition
  if (a.viaAdmetos)
    check(
      choice.effect !== 'url_serves' &&
        choice.urn.startsWith('urn:admetos:poggle:run:') &&
        ['record_exists', 'field_changed'].includes(choice.effect),
      400,
      'invalid_graph_target',
      'Only a Poggle verification can be checked through both sources.',
    )
  let source =
    choice.effect === 'url_serves'
      ? 'public_document'
      : choice.urn.startsWith('urn:admetos:poggle:')
        ? 'poggle'
        : 'admetos'
  if (source === 'poggle' && choice.effect !== 'url_serves') {
    check(
      ['record_exists', 'field_changed'].includes(choice.effect),
      400,
      'unsupported_effect',
      'Choose a live record or a field for Poggle.',
    )
    card(c, a.project, choice.urn)
    if (a.viaAdmetos) source = 'admetos'
  }
  if (choice.effect === 'url_serves')
    check(!a.requireNewer, 400, 'unsupported_effect', 'A page check observes its current response.')
  if (choice.effect === 'field_changed') {
    check(
      choice.field === 'bytes' ? typeof choice.value === 'number' : typeof choice.value === 'string',
      400,
      'field_type',
      'Use a count for bytes and text for other fields.',
    )
    check(
      !choice.event_id || (choice.urn.startsWith('urn:admetos:operate:task:') && choice.field === 'state'),
      400,
      'unsupported_event',
      'Only an Operate task state supports an exact occurrence.',
    )
  }
  if (choice.effect !== 'url_serves' && choice.urn.startsWith('urn:admetos:operate:task:')) {
    check(
      choice.effect !== 'field_changed' || choice.field === 'state',
      400,
      'unsupported_effect',
      'Operate task checks require owner-confirmed state.',
    )
  }
  const key = newId('eff')
  const def = {
    id: key,
    project: a.project,
    name: a.name,
    source,
    condition: { ...choice, requireNewer: a.requireNewer },
    created: c.now,
    author: c.actor.actor,
    ttl: a.ttl,
    daily: a.daily,
    sessionOnly: a.sessionOnly,
  }
  const pinned = digest(canonical(def))
  c.query(
    `INSERT INTO effects(id,project,name,claim,digest,source,author,created,ttl,daily,session_only)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    key,
    a.project,
    a.name,
    canonical(def.condition),
    pinned,
    source,
    c.actor.actor,
    c.now,
    a.ttl,
    a.daily,
    a.sessionOnly ? 1 : 0,
  )
  c.event('effect.approved', key, a.project, { source, digest: pinned })
  return { ...def, digest: pinned, state: 'active' }
}

export function effects(c: Context, body: unknown) {
  const a = parse(
    z.strictObject({
      project: id.optional(),
      retired: z.boolean().default(false),
      limit: pageSize,
      offset: z.number().int().nonnegative().safe().default(0),
    }),
    body,
  )
  const project = c.projectFilter(a.project)
  if (project) c.project(project)
  else c.requireHuman()
  const rows = c.query(
    `SELECT e.*,o.result last,o.at checked,o.until_at until_at FROM effects e LEFT JOIN effect_checks o ON o.id=e.latest
    WHERE ${project ? 'e.project=? AND ' : ''}e.retired IS ${a.retired ? 'NOT ' : ''}NULL ORDER BY e.created DESC,e.id LIMIT ? OFFSET ?`,
    ...(project ? [project] : []),
    a.limit + 1,
    a.offset,
  )
  return {
    project,
    manager: c.manager,
    items: rows.slice(0, a.limit).map((r) => {
      const { id, name, source, state, number, latest, digest, sessionOnly, canCheck } = describe(c, r)
      return {
        id,
        name,
        source,
        state,
        number,
        latest,
        digest,
        sessionOnly,
        canCheck,
        project: r.project,
        result: r.last,
        checked: r.checked,
        until: r.until_at,
      }
    }),
    next: rows.length > a.limit ? a.offset + a.limit : null,
  }
}
export function effectView(c: Context, body: unknown) {
  const a = parse(
    z.strictObject({
      id,
      limit: z.number().int().min(1).max(50).default(5),
      before: z.number().int().positive().safe().optional(),
    }),
    body,
  )
  const r = lookup(c, a.id)
  const rows = c.query(
    `SELECT id,number,result,at,until_at AS until_at,task,session,actor,digest FROM effect_checks
    WHERE rule=? AND number<? ORDER BY number DESC LIMIT ?`,
    a.id,
    a.before ?? Number.MAX_SAFE_INTEGER,
    a.limit + 1,
  )
  return {
    ...describe(c, r),
    history: rows.slice(0, a.limit),
    next: rows.length > a.limit ? rows[a.limit - 1]!.number : null,
  }
}

function authorize(c: Context, body: unknown) {
  const a = parse(request, body)
  const r = lookup(c, a.id)
  const def = describe(c, r)
  c.project(r.project, true)
  check(!c.policy.pause, 409, 'paused', 'Workspace execution is paused.')
  check(
    !r.retired && r.digest === a.digest,
    409,
    'rule_changed',
    'Check the active expectation and approved digest.',
  )
  check(!r.session_only || a.session, 400, 'session_required', 'Use a current assignment for this check.')
  if (a.session) {
    c.permit('work')
    const { s, active, mine } = assignment(c, a.session)
    check(
      s.project === r.project && active && mine,
      409,
      'lease_lost',
      'A current assignment in this project is required.',
    )
    c.lease(c.task(s.task), s.id)
    assertAdvance(c, s.id)
    return { def, r, session: s.id as string, task: s.task as string }
  }
  return { def, r, session: null, task: null }
}
export function reserveCheck(c: Context, body: unknown) {
  const { def, r, session, task } = authorize(c, body)
  const used = r.day === c.day ? r.used : 0
  check(used < r.daily, 409, 'check_limit', 'The daily check limit is reached.')
  check(
    (r.lease ?? 0) <= c.now && (r.available ?? 0) <= c.now,
    409,
    'check_busy',
    'Wait for the current check or its retry time.',
    { available: def.available },
  )
  const ticket = newId('probe')
  const local = r.source === 'poggle' ? card(c, r.project, def.condition.urn) : null
  c.query(
    'UPDATE effects SET ticket=?,lease=?,available=?,day=?,used=? WHERE id=?',
    ticket,
    c.now + 30000,
    c.now + (local ? 0 : 15000),
    c.day,
    used + 1,
    r.id,
  )
  return { def, ticket, at: c.now, session, task, org: c.actor.org, local }
}
type Reservation = ReturnType<typeof reserveCheck>
type Bindings = Pick<AccessBinding, 'graph' | 'confirmOccurrence' | 'document'>
export async function acquireCheck(job: Reservation, access: Bindings) {
  const { def, at, local, org } = job
  const { requireNewer, ...choice } = def.condition
  const claim: ClaimedEffect =
    choice.effect === 'url_serves'
      ? {
          effect: 'url_serves',
          url: documentTargets[choice.target as keyof typeof documentTargets],
          status: 200,
          contains: choice.contains,
        }
      : ({ ...choice, at: new Date(def.created).toISOString() } as ClaimedEffect)
  const pending = (detail: string) =>
    stateCheck('unknown', [{ source: claim.effect === 'url_serves' ? 'fetch' : 'graph', detail }])
  let response: GraphAnswer | undefined = local?.graph
  let checked: StateCheck
  try {
    if (claim.effect !== 'url_serves' && !response) {
      const actual = await access.graph(org, claim.urn)
      if (actual.ok) response = actual.value
    }
    const graph = response?.kind === 'found' ? response.node : undefined
    const urn = choice.urn
    if (
      graph &&
      (!graph.urns.includes(urn) ||
        graph.records.length > 1 ||
        graph.records.some(
          (r) =>
            r.urn !== urn ||
            r.app !== urn.split(':')[2] ||
            r.kind !== urn.split(':')[3] ||
            !Number.isFinite(Date.parse(r.time)) ||
            Date.parse(r.time) > at + 10000,
        ))
    )
      throw Error('Inconsistent graph answer')
    checked = await checkEffect(claim, {
      now: () => at,
      graph: {
        async node() {
          return response ?? { kind: 'unavailable', reason: 'check workspace installation or try again' }
        },
        async confirmOperate(proof) {
          const ack = await access.confirmOccurrence(org, proof)
          return ack.ok && ack.value === true
        },
      },
      probe: async () => {
        const answer = await access.document(choice.target, choice.contains)
        if (!answer.ok) return { ok: false, reason: 'document unavailable' }
        const { status, contentType, bytes, found } = answer.value
        return { ok: true, status, contentType, bytes, matched: found, text: '' }
      },
    })
    const sourceTime = graph?.records[0]?.time ?? checked.evidence[0]?.observed?.time
    if (
      checked.result === 'verified' &&
      requireNewer &&
      (typeof sourceTime !== 'string' ||
        !(Date.parse(sourceTime) > def.created) ||
        Date.parse(sourceTime) > at + 10000)
    )
      checked = pending('The source does not establish a new change after approval.')
    if (
      graph &&
      graph.records.length === 0 &&
      checked.result === 'verified' &&
      choice.effect === 'record_deleted'
    ) {
      const when = Date.parse(String(checked.evidence[0]?.observed?.time))
      if (
        !Number.isFinite(when) ||
        when > at + 10000 ||
        graph.recent.some((e) => e.subject === urn && Date.parse(e.time) > when)
      )
        checked = pending('The deletion and the latest source event do not agree.')
    }
    // The native model may include a record title in its evidence.
    // Keep identifiers and the agreed bounded fields only.
    for (const e of checked.evidence) if (e.observed) delete e.observed.title
  } catch {
    checked = pending('The approved source could not be confirmed.')
  }
  return { job, checked }
}
export type ObservationInput = Awaited<ReturnType<typeof acquireCheck>>
export function commitCheck(c: Context, body: unknown, answer?: ObservationInput) {
  check(answer, 503, 'observation_required', 'Use the authorized observation service.')
  const { job, checked } = answer
  const { r, session, task } = authorize(c, body)
  check(
    job.ticket === r.ticket &&
      r.lease > c.now &&
      c.now >= job.at &&
      job.org === c.actor.org &&
      job.session === session &&
      job.task === task &&
      job.def.digest === r.digest,
    409,
    'check_changed',
    'Read the expectation again.',
  )
  if (job.local)
    check(
      card(c, r.project, job.def.condition.urn).revision === job.local.revision,
      409,
      'record_changed',
      'The record changed during this check. Read it again.',
    )
  const record = {
    v: 1,
    org: c.actor.org,
    project: r.project,
    rule: r.id,
    definition: r.digest,
    id: newId('obs'),
    number: r.number + 1,
    previous: r.head,
    requestedBy: c.actor.actor,
    source: r.source,
    revision: job.local?.revision ?? null,
    at: job.at,
    recorded: c.now,
    until: job.at + r.ttl * 1000,
    session,
    task,
    ...checked,
  }
  const head = digest(canonical(record))
  c.query(
    `INSERT INTO effect_checks(id,project,rule,number,session,task,actor,result,at,until_at,digest,record)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    record.id,
    r.project,
    r.id,
    record.number,
    session,
    task,
    c.actor.actor,
    record.result,
    job.at,
    record.until,
    head,
    json(record),
  )
  c.query(
    `UPDATE effects SET number=number+1,head=?,latest=?,ticket=NULL,lease=NULL,negative=? WHERE id=?`,
    head,
    record.id,
    record.result === 'verified' ? r.negative : record.number,
    r.id,
  )
  c.event('effect.' + record.result, r.id, r.project, {
    number: record.number,
    observation: record.id,
    task,
  })
  return {
    id: record.id,
    rule: r.id,
    number: record.number,
    at: job.at,
    until: record.until,
    digest: head,
    task,
    session,
    result: record.result,
    verdict: record.verdict,
    gate_verdict: record.gate_verdict,
  }
}
function current(c: Context, r: Row, check: Row) {
  if (
    r.retired ||
    check.result !== 'verified' ||
    check.until <= c.now ||
    check.at > c.now ||
    r.negative >= check.number
  )
    return false
  if (r.source === 'poggle') {
    try {
      return card(c, r.project, JSON.parse(r.claim).urn).revision === check.revision
    } catch {
      return false
    }
  }
  return true
}
function inspect(c: Context, x: Row, r: Row) {
  const record = JSON.parse(x.record)
  check(
    record.id === x.id &&
      record.definition === r.digest &&
      record.org === c.actor.org &&
      record.project === r.project &&
      record.rule === r.id &&
      record.number === x.number &&
      digest(canonical(record)) === x.digest,
    503,
    'observation_unavailable',
    'Observation evidence needs review.',
  )
  return { record, current: current(c, r, record) }
}
export function observation(c: Context, body: unknown) {
  const a = parse(z.strictObject({ id }), body)
  const row = c.must('SELECT * FROM effect_checks WHERE id=?', a.id)
  const r = lookup(c, row.rule)
  describe(c, r)
  const { record, current } = inspect(c, row, r)
  const definition = ruleBody(r)
  return {
    record,
    definition,
    claims: {
      org: c.actor.org,
      project: r.project,
      rule: r.id,
      definition: r.digest,
      observation: record.id,
      digest: row.digest,
      as_of: c.now,
      observed: record.at,
      until: record.until,
      result: record.result,
      current,
    },
  }
}
export function pinEffect(c: Context, project: string, body: unknown) {
  const g = parse(effectEvidence, body)
  const r = lookup(c, g.expected.id)
  check(
    r.project === project && !r.retired && describe(c, r).digest === g.expected.digest,
    409,
    'rule_changed',
    'Use an active expectation from this project.',
  )
  return g
}
export function gradeObservation(
  c: Context,
  project: string,
  g: EffectEvidence,
  value: unknown,
  task?: Row,
  session?: Row,
): Grading & {
  observation?: { id: string; digest: string; rule: string; definition: string; until: number }
} {
  const pending: Grading = {
    result: 'neutral',
    detail: 'Supply a fresh Poggle observation for the approved condition and this assignment.',
  }
  const ref = pointer.safeParse(value)
  if (!ref.success) return pending
  const row = c.one(
    'SELECT * FROM effect_checks WHERE id=? AND project=? AND rule=?',
    ref.data.observation,
    project,
    g.expected.id,
  )
  if (!row) return pending
  const r = lookup(c, row.rule)
  if (r.retired || r.project !== project || describe(c, r).digest !== g.expected.digest) return pending
  const { record, current } = inspect(c, row, r)
  if (
    record.task !== (task?.id ?? null) ||
    record.session !== (session?.id ?? null) ||
    record.requestedBy !== c.actor.actor ||
    record.until <= c.now ||
    record.at > c.now
  )
    return pending
  const detail = 'Observation ' + record.id + ' · ' + record.source + ' · ' + record.result
  const observation = {
    id: record.id,
    digest: row.digest,
    rule: r.id,
    definition: record.definition,
    until: record.until,
  }
  if (record.result === 'refuted' && r.number === record.number)
    return { result: 'fail', detail, observation }
  return current ? { result: 'pass', detail, observation } : { ...pending, observation }
}
