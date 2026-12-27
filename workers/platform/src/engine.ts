import { reserveReading, prepareReading, finishReading, reapReadings, type ReadingResult } from './readers'
import { readerActor } from '../shared/reading'
import { readerClock } from './reader-schema'
import { checkFrame, checkGauges, answerIncident, saveRule as saveObjective } from './incidents'
import { monitorAudience } from './incident-schema'
import type { Bucket } from '../shared/objectives'
import { processorClock } from './builtin-schema'
import { advanceProcessors } from './processors'
import { builtinActor } from '../shared/builtin'
import { saveEffect, reserveCheck, commitCheck, type ObservationInput } from './effects'
import {
  configure as configureStream,
  activation,
  dispatch,
  revokeStreams,
  reserveBus,
  finishBus,
  sweepStreams,
  type Dispatch,
} from './streams'
import { saveWorkflow, updateWorkflow, startWorkflow, stopWorkflow, advanceWorkflows } from './workflows'
import { transfer, expireTransfers } from './transfer'
import { organize, place, createSource, relate } from './library'
import { configureSearch, type Meaning } from './semantic'
import { scanSearch } from './search-schema'
import { record as recordMemory, erase, setMemoryRules, expireMemory } from './memory'
import { handleTool, decideTool, expireTools } from './tool-calls'
import { steer } from './control'
import { ObservationKey } from './observation-key'
import { openRollout, updateRollout, sampleRollout, sweepRollouts } from './rollouts'
import { propose, setRules, decide } from './changes'
import { witness, witnessRead } from './witness'
import { z } from 'zod'
import {
  check,
  canonical,
  digest,
  json,
  keyPattern,
  migrate,
  parse,
  policy,
  preferences,
  type Principal,
  type Row,
  type Sql,
} from './model'
import { Context } from './context'
import { plan, projectCreate, projectEdit, revise, saveNote } from './planning'
import { claim, step, review } from './work'
import { publish, verify } from './verification'
import { read } from './read'

const record = z.record(z.string(), z.unknown())
const envelope = z.strictObject({
  op: z.string().min(1).max(48),
  key: z.string().regex(keyPattern).optional(),
  input: record.default({}),
})
const expected = z.number().int().nonnegative()
function settings(c: Context, input: unknown) {
  c.requireHuman()
  const a = parse(z.strictObject({ expected, values: preferences }), input)
  const result = c.set('preferences:' + c.actor.actor, a.values, a.expected)
  c.event('preferences.changed', 'preferences', null, { version: result.version }, c.actor.actor)
  return result
}
function govern(c: Context, input: unknown) {
  c.requireManager()
  const a = parse(z.strictObject({ expected, values: policy }), input)
  check(
    a.values.maxPerActor <= a.values.maxActive,
    400,
    'invalid_limits',
    'Per-worker capacity must fit within workspace capacity.',
  )
  const result = c.set('policy', a.values, a.expected)
  c.query(
    'UPDATE processor_gate SET resume=? WHERE id=1',
    a.values.builtinsPerDay && a.values.allowAgents && !a.values.pause ? 0 : null,
  )
  c.query(
    'UPDATE reader_gate SET generation=generation+?,resume=? WHERE id=1',
    c.policy.readersPerDay && !a.values.readersPerDay ? 1 : 0,
    a.values.readersPerDay && a.values.allowAgents && !a.values.pause && !a.values.reproduction ? 0 : null,
  )
  c.event('policy.changed', 'policy', null, { before: c.policy, after: a.values, version: result.version })
  if (!a.values.allowAgents && c.policy.allowAgents) {
    const epoch = c.setting('observerEpoch')
    c.set('observerEpoch', { at: c.now }, epoch.version)
    c.query("UPDATE rollouts SET due=1 WHERE id IN (SELECT rollout FROM rollout_watch WHERE key='agents')")
    const affected = c.query(
      `SELECT task,id,project FROM sessions WHERE state='active' AND actor LIKE 'agent:%'`,
    )
    if (affected.length) {
      const ids = json(affected.map((row) => row.id))
      for (const project of new Set(affected.map((row) => row.project)))
        c.event('project.suspended', project, project, { agents: true })
      c.query(
        `UPDATE sessions SET state='interrupted',updated=? WHERE id IN (SELECT value FROM json_each(?))`,
        c.now,
        ids,
      )
      c.query(
        `UPDATE tasks SET state=CASE WHEN attempts>=max_attempts THEN 'blocked' ELSE 'queued' END,reason='Agent access suspended',session=NULL,assignee=NULL,updated=?,version=version+1 WHERE session IN (SELECT value FROM json_each(?))`,
        c.now,
        ids,
      )
    }
  }
  return result
}
function seen(c: Context, input: unknown) {
  c.requireHuman()
  const { cursor } = parse(z.strictObject({ cursor: z.number().int().nonnegative().safe() }), input)
  const latest = c.must('SELECT coalesce(max(seq),0) cursor FROM events').cursor
  check(cursor <= latest, 400, 'invalid_cursor', 'Choose a visible activity cursor.')
  const key = 'seen:' + c.actor.actor,
    prev = c.setting(key)
  const next = Math.max(prev.data.cursor ?? 0, cursor)
  if (next !== prev.data.cursor) c.set(key, { cursor: next }, prev.version)
  return { cursor: next }
}
const writes: Record<string, (c: Context, body: unknown) => Row> = {
  'effect.save': saveEffect,
  'effect.check': commitCheck,
  'stream.configure': configureStream,
  'stream.dispatch': dispatch,
  'workflow.save': saveWorkflow,
  'workflow.state': updateWorkflow,
  'workflow.start': startWorkflow,
  'workflow.cancel': stopWorkflow,
  'library.folder': organize,
  'library.relate': relate,
  'library.transfer': transfer,
  'library.link': place,
  'library.create': createSource,
  'search.configure': configureSearch,
  'session.record': recordMemory,
  'session.erase': erase,
  'memory.rules': setMemoryRules,
  'tool.call': handleTool,
  'tool.decide': decideTool,
  'session.steer': steer,
  'rollout.open': openRollout,
  'rollout.update': updateRollout,
  'rollout.sample': sampleRollout,
  'project.create': projectCreate,
  'project.edit': projectEdit,
  'work.plan': plan,
  'work.claim': claim,
  'work.step': step,
  'work.revise': revise,
  'work.review': review,
  witness,
  'suite.publish': publish,
  verify,
  'note.save': saveNote,
  'change.propose': propose,
  'change.decide': decide,
  'change.rules': setRules,
  'policy.save': govern,
  'preferences.save': settings,
  'events.seen': seen,
  'objective.save': saveObjective,
  'incident.answer': answerIncident,
}
export const mutation = (op: string) => Object.hasOwn(writes, op)
export type Notice = { project: string | null; privateTo: string | null; seq: number }
export type Result = { data: Row; replayed: boolean; changes: Notice[] }
export class Engine {
  constructor(
    private db: Sql,
    private org: string,
    private observer = new ObservationKey(org),
  ) {
    migrate(db, org)
  }
  execute(
    actor: Principal,
    body: unknown,
    now = Date.now(),
    meaning?: Meaning,
    observation?: ObservationInput | 'prepare',
  ): Result {
    check(
      actor.org === this.org && actor.expires > now,
      401,
      'reauthorize',
      'Confirm your current workspace in Admetos.',
    )
    check(
      actor.actor !== builtinActor && actor.actor !== readerActor && actor.actor !== monitorAudience,
      403,
      'reserved_agent',
      'Use a current project grant.',
    )
    const { op, input, key } = parse(envelope, body)
    const write = mutation(op)
    if (write)
      check(
        key,
        400,
        'key_required',
        'Provide a unique request key of 8 to 120 letters, digits, underscores, colons, dots or hyphens.',
      )
    const c = new Context(this.db, actor, now, key ?? 'read', this.observer)
    if (actor.kind === 'agent') {
      check(
        !c.one('SELECT 1 FROM meta WHERE id=?', 'revoked:' + actor.actor),
        401,
        'reauthorize',
        'This grant was revoked.',
      )
      check(c.policy.allowAgents, 403, 'agents_paused', 'Agent access is disabled.')
      check(
        !actor.browser && actor.role === 'agent' && actor.actor.startsWith('agent:'),
        403,
        'invalid_agent',
        'Invalid agent identity.',
      )
    }
    const blind = actor.permissions.includes('witness')
    if (blind)
      check(
        actor.kind === 'agent' &&
          actor.permissions.length === 1 &&
          ['witness', 'witness.read', 'receipt'].includes(op),
        403,
        'scope_required',
        'This credential can only reproduce an assigned result.',
      )
    const authority = digest(
      canonical({
        org: actor.org,
        kind: actor.kind,
        browser: actor.browser,
        role: actor.role,
        project: actor.project ?? null,
        sponsor: actor.sponsor ?? null,
        ...(actor.subject ? { subject: actor.subject } : {}),
        permissions: [...actor.permissions].sort(),
      }),
    )
    if (!write) {
      c.permit(blind ? 'witness' : 'read')
      if (op === 'witness.read') return { data: witnessRead(c, input), changes: [], replayed: false }
      if (op === 'receipt') {
        const a = parse(z.strictObject({ key: z.string().regex(keyPattern) }), input)
        const row = c.must(
          'SELECT response,created FROM requests WHERE actor=? AND key=? AND authority=?',
          actor.actor,
          a.key,
          authority,
        )
        return { data: { result: JSON.parse(row.response), at: row.created }, changes: [], replayed: false }
      }
      const result = read(c, op, input, meaning)
      check(result, 400, 'unknown_operation', 'Unknown operation. Request the operation guide.')
      return { data: result, changes: [], replayed: false }
    }
    // The authenticated capability, tenant, actor, request and result share a
    // transaction. Reading a receipt is subject to the same authority as writing.
    if (op === 'witness') c.permit('witness')
    else if (op === 'stream.dispatch') {
      c.permit('deliver')
      c.permit('read')
    } else if (op === 'tool.call') {
      c.permit('invoke')
      c.permit('work')
    } else if (op === 'rollout.sample' && !c.human) c.permit('observe')
    else if (op === 'change.propose' && !c.human) c.permit('propose')
    else if (op === 'work.plan' || op === 'workflow.start') c.permit('plan')
    else if (op === 'verify' || op === 'effect.check') c.permit('verify')
    else if (op === 'session.record' || op === 'work.step' || op === 'work.claim') c.permit('work')
    else {
      c.requireHuman()
      c.permit('work')
    }
    if (['policy.save', 'objective.save', 'incident.answer'].includes(op)) c.requireManager()
    const fingerprint = digest(canonical({ op, input, authority }))
    return this.db.transaction(() => {
      const prior = c.one(
        'SELECT fingerprint,response FROM requests WHERE actor=? AND key=?',
        actor.actor,
        key!,
      )
      if (prior) {
        check(
          prior.fingerprint === fingerprint,
          409,
          'key_reused',
          'The original request already has a different body. Retrieve its receipt.',
        )
        return { data: JSON.parse(prior.response), changes: [], replayed: true }
      }
      if (op === 'work.claim' || (op === 'witness' && input.action === 'claim')) c.expire()
      if (op === 'effect.check' && observation === 'prepare')
        return { data: reserveCheck(c, input), changes: [], replayed: false }
      const result =
        op === 'effect.check'
          ? commitCheck(c, input, observation === 'prepare' ? undefined : observation)
          : writes[op]!(c, input)
      const response = json(result)
      c.query(
        'INSERT INTO requests VALUES(?,?,?,?,?,?)',
        actor.actor,
        key!,
        authority,
        fingerprint,
        response,
        now,
      )
      return { data: JSON.parse(response), changes: c.changes, replayed: false }
    })
  }
  // Once Accounts revokes a grant, also fence any command resolved before
  // revocation but still queued at the workspace's serialization boundary.
  revoke(actor: Principal, project: string, agent: string, now = Date.now()) {
    check(
      actor.org === this.org && actor.expires > now && agent.startsWith('agent:pga_'),
      401,
      'reauthorize',
      'Confirm your Admetos session.',
    )
    const c = new Context(this.db, actor, now, 'grant.revoked')
    c.requireManager()
    c.project(project)
    this.db.transaction(() => {
      const key = 'revoked:' + agent
      if (c.setting(key).version) return
      c.set(key, { at: now }, 0)
      revokeStreams(c, agent)
      c.query(
        'UPDATE rollouts SET due=1 WHERE id IN (SELECT rollout FROM rollout_watch WHERE key=?)',
        agent,
      )
      const active = c.query(
        "SELECT id FROM sessions WHERE actor=? AND project=? AND state='active'",
        agent,
        project,
      )
      c.query(
        "UPDATE sessions SET state='interrupted',updated=? WHERE actor=? AND project=? AND state='active'",
        now,
        agent,
        project,
      )
      c.query(
        `UPDATE tasks SET state=CASE WHEN attempts>=max_attempts THEN 'blocked' ELSE 'queued' END,assignee=NULL,session=NULL,version=version+1,updated=?,ready_at=?,
       reason='Grant revoked' WHERE assignee=? AND project=? AND state='active'`,
        now,
        now,
        agent,
        project,
      )
      c.event('grant.revoked', agent, project, { interrupted: active.length })
    })
    return c.changes
  }
  nextExpiry(gaugeCheckBy?: number) {
    // workerd restricts compound SELECTs to five terms. One scalar seek per
    // queue also makes adding a queue independent of that limit.
    const times = this.db.query(
      `SELECT
     (SELECT min(expires) FROM sessions WHERE state='active') lease,
     (SELECT min(due) FROM streams WHERE destination='admetos' AND state='active' AND due IS NOT NULL) bus,
     (SELECT min(due) FROM streams WHERE destination='consumer' AND attempts>=8 AND state='active' AND due IS NOT NULL) unattended,
     ${processorClock} processors,
     ${readerClock} readers,
     (SELECT min(deadline) FROM reader_pending) reading,
     (SELECT min(due) FROM workflows WHERE due IS NOT NULL) workflow,
     (SELECT min(due) FROM objective_rules WHERE enabled=1 AND due IS NOT NULL) monitoring,
     (SELECT ? FROM objective_rules WHERE enabled=1 AND family='gauge' LIMIT 1) refresh,
     (SELECT min(due) FROM rollouts WHERE due IS NOT NULL) rollout,
     (SELECT min(expires) FROM tool_calls WHERE state IN ('pending','approved')) approval,
     (SELECT min(expires) FROM log_segments) history,
     (SELECT min(expires) FROM library_transfers) transfer,
     (SELECT min(created)+86400000 FROM voice_meter) audio,
     (SELECT min(due) FROM semantic_projects WHERE due IS NOT NULL) embedding,
     (SELECT 1 FROM search_scan LIMIT 1) scan,
     (SELECT 1 FROM tool_alerts LIMIT 1) reconcile`,
      gaugeCheckBy ?? null,
    )[0]!
    const live = Object.values(times).filter((t): t is number => typeof t === 'number')
    return live.length ? Math.min(...live) : null
  }
  route(actor: Principal, body: unknown, now = Date.now()) {
    check(actor.org === this.org && actor.expires > now, 401, 'reauthorize', 'Confirm your workspace.')
    const c = new Context(this.db, actor, now, 'stream.configure')
    c.requireManager()
    const { key, input } = parse(envelope, body)
    if (key && c.one('SELECT 1 FROM requests WHERE actor=? AND key=?', actor.actor, key)) return null
    return activation(c, input)
  }
  reserveReading(now = Date.now()) {
    const c = this.system(now)
    const dispatch = reserveReading(c)
    return { dispatch, changes: c.changes }
  }
  prepareReading(session: string, now = Date.now()) {
    return prepareReading(this.system(now), session)
  }
  finishReading(session: string, result: ReadingResult, now = Date.now()) {
    const c = this.system(now)
    finishReading(c, session, result)
    return c.changes
  }
  reserve(now = Date.now()) {
    const c = this.system(now)
    const delivery = this.db.transaction(() => reserveBus(c))
    return { delivery, changes: c.changes }
  }
  finish(delivery: Dispatch, reply: Parameters<typeof finishBus>[2], now = Date.now()) {
    const c = this.system(now)
    const receipt = this.db.transaction(() => finishBus(c, delivery, reply))
    return { receipt, changes: c.changes }
  }
  private system(now: number) {
    const system: Principal = {
      org: this.org,
      workspace: '',
      actor: 'system',
      name: 'Poggle',
      kind: 'person',
      role: 'member',
      browser: false,
      permissions: [],
      expires: now + 1,
    }
    return new Context(this.db, system, now, 'maintenance')
  }
  inspectWindow(start: number, bins: Bucket[], signals: Record<string, number>, now = Date.now()) {
    if (!this.db.query("SELECT 1 FROM objective_rules WHERE enabled=1 AND family<>'gauge' LIMIT 1")[0])
      return []
    const c = this.system(now)
    this.db.transaction(() => checkFrame(c, start, bins, signals))
    return c.changes
  }
  inspectGauges(now = Date.now()) {
    if (!this.db.query("SELECT 1 FROM objective_rules WHERE enabled=1 AND family='gauge' LIMIT 1")[0])
      return { changes: [], due: null }
    const c = this.system(now)
    this.db.transaction(() => checkGauges(c))
    const due = c.must('SELECT min(due) due FROM objective_rules WHERE enabled=1 AND due IS NOT NULL').due
    return { changes: c.changes, due: due as number | null }
  }
  maintain(now = Date.now()) {
    const c = this.system(now)
    reapReadings(c)
    this.db.transaction(() => {
      c.expire(100)
      sweepRollouts(c)
      sweepStreams(c)
      expireTools(c)
      expireMemory(c)
      expireTransfers(c)
      c.query(
        'DELETE FROM voice_meter WHERE rowid IN (SELECT rowid FROM voice_meter WHERE created<=? ORDER BY created LIMIT 250)',
        now - 86400000,
      )
      scanSearch(this.db)
      const cutoff = now - c.policy.retentionDays * 86400000
      c.query(
        'DELETE FROM incidents WHERE seq IN (SELECT seq FROM incidents WHERE ended<? LIMIT 100)',
        cutoff,
      )
      c.query(
        'DELETE FROM reader_usage WHERE rowid IN (SELECT rowid FROM reader_usage WHERE day<? AND complete+stopped=started LIMIT 250)',
        new Date(cutoff).toISOString().slice(0, 10),
      )
      c.query('DELETE FROM reader_daily WHERE day<?', new Date(cutoff).toISOString().slice(0, 10))
      // Preserve operation keys, decisions and review evidence even after activity
      // ages out. Compact old operational noise in bounded transactions.
      c.query(
        `DELETE FROM events WHERE seq IN (SELECT seq FROM events WHERE created<? AND (kind IN ('preferences.changed','session.checkpoint') OR private_to=?) LIMIT 250)`,
        cutoff,
        monitorAudience,
      )
    })
    advanceWorkflows(c)
    advanceProcessors(c)
    return c.changes
  }
}
