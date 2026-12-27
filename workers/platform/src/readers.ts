import { measure } from './meter'
// Hosted reading is the only processor with a remote inference phase.
// Phase one records a single bounded assignment. Only its deadline, pinned
// inputs and identifiers survive a restart. No model reply is trusted to
// supply record data. A timeout settles the reservation without redispatch.
import { InputProblem, type Document } from '../shared/builtin'
import {
  readerSkill,
  readerActor,
  readerBudget,
  readerModel,
  readLines,
  readReply,
  readerRequest,
  readingUsage,
  type Reading,
  type ReaderInput,
} from '../shared/reading'
import { Context } from './context'
import { check, Problem, canonical, digest, json, newId, type Row } from './model'
import { readerClock } from './reader-schema'
import { readerEnabled, readerPins, terms } from './reader-config'
import { claim, step } from './work'

const dayMs = 86400000
const failure = (e: unknown) =>
  e instanceof Problem || e instanceof InputProblem ? e.code : 'reader_unavailable'
export type Dispatch = { session: string; deadline: number }
const jobContext = (system: Context, project: string, sponsor: string, request: string) =>
  new Context(
    system.db,
    {
      ...system.actor,
      actor: readerActor,
      name: 'Poggle reader',
      project,
      sponsor,
      kind: 'agent',
      role: 'agent',
      permissions: ['read', 'work'],
      expires: system.now + 60000,
    },
    system.now,
    request,
  )

function approved(c: Context, task: string) {
  const job = c.must(
    `SELECT b.*,t.state,t.skill,t.needs_review,EXISTS(SELECT 1 FROM task_reproduction x WHERE x.task=t.id) reproduce,t.tokens,t.cents,
    w.approver,w.state AS running,v.pins,v.definition,v.digest,s.position
    FROM reader_jobs b JOIN tasks t ON t.id=b.task AND t.project=b.project
    JOIN workflow_steps s ON s.task=b.task JOIN workflow_runs w ON s.instance=w.id AND w.project=b.project
    JOIN workflow_versions v ON v.workflow=w.workflow AND v.revision=w.revision WHERE b.task=?`,
    task,
  )
  c.project(job.project, true)
  const pins = JSON.parse(job.pins),
    definition = JSON.parse(job.definition)
  const step = definition.steps[job.position]
  check(
    readerEnabled(c) &&
      job.running === 'running' &&
      job.approver &&
      job.skill === readerSkill &&
      job.needs_review &&
      !job.reproduce &&
      job.tokens === readerBudget.tokens &&
      job.cents === readerBudget.cents &&
      step?.reader &&
      canonical(step.reader) === job.rule &&
      step.review &&
      digest(canonical({ definition, pins })) === job.digest &&
      pins.reader &&
      canonical(pins.reader) === canonical(readerPins(c)) &&
      job.generation === pins.reader.generation,
    409,
    'reader_approval_changed',
    'Review this workflow again before reading.',
  )
  return { job, rule: step.reader as Reading, notes: step.notes as string[], pins }
}

function pinnedInput(c: Context, approval: ReturnType<typeof approved>, session: string): ReaderInput {
  const { job, rule, pins, notes } = approval
  const t = c.task(job.task)
  const lease = c.lease(t, session)
  const assignment = JSON.parse(lease.inputs)
  check(
    notes.length === assignment.notes.length && notes.length > 0 && notes.length <= 8,
    409,
    'reader_sources_changed',
    'Check the approved notes.',
  )
  const documents: Document[] = []
  for (const id of notes) {
    const pin = pins.notes.find((n: Row) => n.id === id)
    const ref = assignment.notes.find((n: Row) => n.id === id)
    check(
      pin && ref && pin.digest === ref.digest && pin.version === ref.version,
      409,
      'reader_sources_changed',
      'Confirm the approved note revisions.',
    )
    const d = c.must(
      `SELECT title,body,source,digest FROM notes WHERE project=? AND id=? AND version=? AND length(CAST(body AS BLOB))<=7168`,
      job.project,
      id,
      pin.version,
    )
    check(
      pin.digest === d.digest &&
        pin.digest === digest(canonical({ title: d.title, body: d.body, source: d.source ?? null })),
      409,
      'reader_sources_changed',
      'Check the approved content.',
    )
    documents.push({ id, body: d.body, version: pin.version, digest: d.digest })
  }
  return readLines(rule, documents)
}

function assign(system: Context, task: string) {
  const approval = approved(system, task)
  const { job } = approval
  check(
    !job.last && job.state === 'queued',
    409,
    'reader_retry_required',
    'A person must authorize a new attempt.',
  )
  const request = newId('selection')
  const c = jobContext(system, job.project, job.approver, request)
  const result = claim(c, { task, project: job.project })
  const lease = result.leases[0]
  if (!lease) {
    if (result.reason === 'budget') {
      const project = c.project(job.project)
      if (project.budget && project.spent >= project.budget) {
        // Only a project budget change can release this hold. Do not
        // rediscover the same exhausted project every minute.
        c.query("UPDATE reader_jobs SET due=NULL,reason='project_budget' WHERE task=?", task)
        return { changes: c.changes }
      }
    }
    c.query(
      'UPDATE reader_jobs SET due=?,reason=? WHERE task=?',
      c.now + Math.max(10, result.afterSeconds ?? 15) * 1000,
      result.reason ?? 'waiting',
      task,
    )
    return { changes: c.changes }
  }
  const { session } = lease
  pinnedInput(c, approval, session)
  const deadline = Math.min(c.now + readerBudget.ms, lease.expires - 1000)
  check(deadline >= c.now + 1000, 409, 'reader_time', 'Leave time for the reviewed selection.')
  const authority = digest(
    canonical({
      actor: readerActor,
      org: c.actor.org,
      project: job.project,
      session,
      approver: job.approver,
    }),
  )
  c.query(
    'INSERT INTO reader_pending(session,task,project,deadline,started,day,request,authority) VALUES (?,?,?,?,?,?,?,?)',
    session,
    task,
    job.project,
    deadline,
    c.now,
    c.day,
    request,
    authority,
  )
  c.query('UPDATE reader_jobs SET last=?,summary=NULL,reason=NULL,due=NULL WHERE task=?', session, task)
  c.query(
    `INSERT INTO reader_usage(day,project,started) VALUES(?,?,1)
    ON CONFLICT(day,project) DO UPDATE SET started=started+1`,
    c.day,
    job.project,
  )
  c.query('INSERT INTO reader_daily VALUES(?,1) ON CONFLICT(day) DO UPDATE SET started=started+1', c.day)
  c.event('reader.reserved', task, job.project, { session, deadline })
  return { dispatch: { session, deadline }, changes: c.changes }
}

export function reserveReading(c: Context) {
  if (!readerEnabled(c)) return
  for (let i = 0; i < 8; i++) {
    const due = c.one(`SELECT ${readerClock} due`)?.due
    if (due == null || due > c.now) return
    const usage = c.must('SELECT coalesce((SELECT started FROM reader_daily WHERE day=?),0) used', c.day)
    const pending = c.must('SELECT count(*) n,min(deadline) next FROM reader_pending')
    const midnight = (Math.floor(c.now / dayMs) + 1) * dayMs
    const used = c.one('SELECT tokens,cents FROM usage WHERE day=?', c.day)
    const exhausted =
      (c.policy.dailyTokens && c.policy.dailyTokens - (used?.tokens ?? 0) < readerBudget.tokens) ||
      (c.policy.dailyCents && c.policy.dailyCents - (used?.cents ?? 0) < readerBudget.cents)
    if (exhausted || usage.used >= c.policy.readersPerDay || c.now + readerBudget.ms + 1000 >= midnight) {
      c.query('UPDATE reader_gate SET resume=? WHERE id=1', midnight)
      return
    }
    if (pending.n >= Math.min(4, c.policy.maxPerActor)) {
      c.query('UPDATE reader_gate SET resume=? WHERE id=1', pending.next)
      return
    }
    const next = c.one(
      'SELECT task,project FROM reader_jobs INDEXED BY reader_due WHERE due<=? ORDER BY due,task LIMIT 1',
      c.now,
    )
    if (!next) return
    try {
      const { changes, dispatch } = c.db.transaction(() => assign(c, next.task))
      c.changes.push(...changes)
      if (dispatch) return dispatch
    } catch (e) {
      const code = failure(e)
      c.db.transaction(() => {
        c.query(
          "UPDATE tasks SET state='blocked',reason=?,version=version+1,updated=? WHERE id=? AND skill=? AND state='queued'",
          code,
          c.now,
          next.task,
          readerSkill,
        )
        c.query('UPDATE reader_jobs SET due=NULL,reason=? WHERE task=?', code, next.task)
        c.event('reader.blocked', next.task, next.project, { reason: code })
      })
    }
  }
}

function resume(c: Context, session: string) {
  const pending = c.must('SELECT * FROM reader_pending WHERE session=?', session)
  check(pending.deadline > c.now, 409, 'reader_timeout', 'The selection deadline passed.')
  const approval = approved(c, pending.task)
  const { job } = approval
  const actor = jobContext(c, job.project, job.approver, pending.request)
  check(
    job.last === session &&
      job.project === pending.project &&
      digest(
        canonical({
          actor: readerActor,
          org: c.actor.org,
          project: job.project,
          session,
          approver: job.approver,
        }),
      ) === pending.authority,
    409,
    'reader_changed',
    'The request no longer matches the approved workflow.',
  )
  const input = pinnedInput(actor, approval, session)
  return { actor, job, pending, input, rule: approval.rule, workflow: approval.job.digest }
}
export function prepareReading(c: Context, session: string) {
  const { input } = resume(c, session)
  return readerRequest(input)
}

export type ReadingResult =
  | { reply: unknown }
  | { problem: 'reader_timeout' | 'reader_unavailable' | 'reader_changed'; sent: boolean }

function settlement(c: Context, pending: Row, outcome: ReadingResult) {
  const usage = 'reply' in outcome ? readingUsage(outcome.reply) : null
  const unknown = usage === null && ('reply' in outcome || outcome.sent)
  const { micros } = c.must(
    'SELECT micros FROM reader_usage WHERE day=? AND project=?',
    pending.day,
    pending.project,
  )
  // Keep estimated catalog cost at µUSD precision. Only reserve a new
  // whole cent when the sum for the project crosses a cent boundary.
  // Lost responses are charged separately at the full reservation.
  const expense = usage
    ? {
        tokens: usage.tokens,
        cents: Math.ceil((micros + usage.micros) / 10000) - Math.ceil(micros / 10000),
      }
    : unknown
      ? { tokens: readerBudget.tokens, cents: readerBudget.cents }
      : { tokens: 0, cents: 0 }
  return { usage, unknown, expense }
}

function record(
  c: Context,
  p: Row,
  cost: ReturnType<typeof settlement>,
  state: string,
  reason?: string,
  run?: string,
) {
  const { usage, unknown } = cost
  const complete = state === 'review'
  c.query(
    `UPDATE reader_usage SET complete=complete+?,stopped=stopped+?,unknown=unknown+?,
   input=input+?,output=output+?,micros=micros+? WHERE day=? AND project=?`,
    +complete,
    +!complete,
    +unknown,
    usage?.input ?? 0,
    usage?.output ?? 0,
    usage?.micros ?? 0,
    p.day,
    p.project,
  )
  c.query('DELETE FROM reader_pending WHERE session=?', p.session)
  c.query('UPDATE reader_jobs SET reason=? WHERE task=? AND last=?', reason ?? null, p.task, p.session)
  // Release the concurrency gate early if a read finished. A daily limit
  // still applies and a disabled (NULL) gate stays disabled.
  c.query('UPDATE reader_gate SET resume=0 WHERE id=1 AND resume>0 AND resume<=?', p.deadline)
  if (reason === 'reader_no_match') measure(c.db, c.now, 'readerNoMatch')
  if (unknown) measure(c.db, c.now, 'readerUnknown')
  if (usage) {
    measure(c.db, c.now, 'readerInputTokens', usage.input)
    measure(c.db, c.now, 'readerOutputTokens', usage.output)
    measure(c.db, c.now, 'readerMicros', usage.micros)
  }
  measure(c.db, c.now, 'readerElapsedMs', Math.max(0, Math.min(readerBudget.ms, c.now - p.started)))
  c.event(
    complete ? 'reader.completed' : reason === 'reader_timeout' ? 'reader.timeout' : 'reader.blocked',
    p.task,
    p.project,
    {
      session: p.session,
      run: run ?? null,
      state,
      reason: reason ?? null,
      usage,
      unknown,
      elapsedMs: Math.max(0, c.now - p.started),
    },
  )
}

function submit(c: Context, p: Row, reply: unknown) {
  const { actor, input, rule, workflow } = resume(c, p.session)
  const cost = settlement(c, p, { reply })
  check(cost.usage, 409, 'reader_usage', 'The provider did not return valid usage.')
  const output = readReply(input, reply)
  const summary = {
    rule,
    model: readerModel,
    terms,
    workflow,
    examined: input.records.length,
    selected: output.passages.length,
    usage: cost.usage,
    elapsedMs: Math.max(0, c.now - p.started),
  }
  c.query('UPDATE reader_jobs SET summary=? WHERE task=? AND last=?', json(summary), p.task, p.session)
  const report = {
    session: p.session,
    task: p.task,
    action: 'submit',
    usage: cost.expense,
    progress: `Selected ${summary.selected} of ${summary.examined} lines for human review.`,
    artifact: { output },
  }
  const answer = step(actor, report)
  check(
    'state' in answer && (answer.state === 'review' || answer.state === 'blocked'),
    500,
    'reader_review',
    'Human review is required.',
  )
  c.query(
    'INSERT INTO requests VALUES(?,?,?,?,?,?)',
    readerActor,
    p.request,
    p.authority,
    digest(canonical({ op: 'work.step', input: report, authority: p.authority })),
    json(answer),
    c.now,
  )
  record(
    actor,
    p,
    cost,
    answer.state,
    answer.state === 'blocked' ? 'reader_verification' : undefined,
    answer.run,
  )
  c.changes.push(...actor.changes)
}

function stop(c: Context, p: Row, outcome: ReadingResult, reason: string) {
  const cost = settlement(c, p, outcome)
  const lease = c.must('SELECT * FROM sessions WHERE id=? AND task=?', p.session, p.task)
  c.account({ id: p.task, project: p.project }, lease, cost.expense, true, p.day)
  c.query(
    "UPDATE sessions SET state='interrupted',updated=? WHERE id=? AND state='active'",
    c.now,
    p.session,
  )
  // A source edit, project pause or cancellation may already have ended
  // this task. Do not restore its previous state or touch a new attempt.
  c.query(
    `UPDATE tasks SET state='blocked',assignee=NULL,session=NULL,reason=?,version=version+1,updated=?
    WHERE id=? AND session=? AND state='active'`,
    reason,
    c.now,
    p.task,
    p.session,
  )
  c.query(
    'UPDATE reader_jobs SET summary=? WHERE task=? AND last=?',
    json({
      model: readerModel,
      terms,
      problem: reason,
      usage: cost.usage,
      unknown: cost.unknown,
      elapsedMs: Math.max(0, c.now - p.started),
    }),
    p.task,
    p.session,
  )
  record(c, p, cost, 'blocked', reason)
}

export function finishReading(c: Context, session: string, outcome: ReadingResult) {
  const pending = c.one('SELECT * FROM reader_pending WHERE session=?', session)
  if (!pending) return
  let reason: string
  if (pending.deadline <= c.now) reason = 'reader_timeout'
  else if ('problem' in outcome) reason = outcome.problem
  else {
    try {
      c.db.transaction(() => submit(c, pending, outcome.reply))
      return
    } catch (e) {
      // Roll back the entire submission (including any allocation of
      // expenses) before accounting for an unsuccessful read.
      reason = failure(e)
    }
  }
  c.db.transaction(() => stop(c, pending, outcome, reason))
}

export function reapReadings(c: Context) {
  for (const { session } of c.query(
    'SELECT session FROM reader_pending WHERE deadline<=? ORDER BY deadline LIMIT 4',
    c.now,
  ))
    finishReading(c, session, { problem: 'reader_timeout', sent: true })
}
