import { z } from 'zod'
import {
  calendar,
  CapacityInput,
  defaults,
  type Scenario,
  type Requirements,
  type CapacityStep,
} from '../shared/capacity'
import { forecast } from '../shared/calendar'
import { canonical, check, clock, digest, id, json, Problem, slug, version, type Row } from './model'
import type { Context } from './context'
import { readerEnabled } from './reader-config'

const duration = z.number().int().min(1).max(10080)
const start = z.number().int().nonnegative().max(10079)
const people = z.number().int().min(0).max(5000)
const scenario = z.strictObject({
  withinMinutes: duration,
  workers: people,
  witnesses: people,
  reviewers: people,
  slotsPerWorker: z.number().int().min(1).max(128).default(defaults.slotsPerWorker),
  workMinutes: duration.default(defaults.workMinutes),
  witnessMinutes: duration.default(defaults.witnessMinutes),
  reviewMinutes: duration.default(defaults.reviewMinutes),
  readerMinutes: duration.default(defaults.readerMinutes),
  calculationMinutes: duration.default(defaults.calculationMinutes),
  specialists: z
    .array(z.strictObject({ name: slug, workers: people, skills: z.array(slug).min(1).max(48) }))
    .max(16)
    .default([]),
  steps: z
    .array(
      z.strictObject({
        ref: slug,
        ready: start.optional(),
        workMinutes: duration.optional(),
        witnessMinutes: duration.optional(),
        reviewMinutes: duration.optional(),
      }),
    )
    .max(48)
    .default([]),
  shifts: z
    .array(
      z.strictObject({
        pool: z.string().min(1).max(167),
        start,
        end: duration,
        available: z.number().int().nonnegative().max(640000),
      }),
    )
    .max(48)
    .default([]),
})
const detail = z.boolean().default(false)
export const capacityQuery = z.union([
  z.strictObject({ id, revision: version, scenario, detail }),
  z.strictObject({ run: id, detail }),
])
export const capacityGuard = z.strictObject({
  at: clock,
  stamp: z.string().regex(/^[a-f0-9]{64}$/),
  scenario,
})
type Plan = {
  definition: { steps: CapacityStep[]; trigger: { kind: string; agents?: boolean } }
  digest: string
  pins: Row
}
function schedule(steps: CapacityStep[], policy: Requirements, scenario: Scenario) {
  try {
    return calendar(steps, policy, scenario)
  } catch (e) {
    if (e instanceof CapacityInput) throw new Problem(400, 'invalid_capacity', e.message)
    throw e
  }
}
export function rehearse(c: Context, f: Row, v: Plan, current: boolean, assumptions: Scenario, at = c.now) {
  check(
    Buffer.byteLength(json(assumptions)) <= 24576,
    413,
    'capacity_size',
    'Keep assumptions within 24 KiB.',
  )
  const p = c.project(f.project)
  const policy: Requirements = {
    sessions: Math.min(c.policy.maxActive, p.max_active),
    maxPerActor: c.policy.maxPerActor,
    humanReview: c.policy.humanReview || v.pins.policy.humanReview,
    reproduction: c.policy.reproduction || v.pins.policy.reproduction,
  }
  const { model, locks, first, attempts } = schedule(v.definition.steps, policy, assumptions)
  const { status, lowerBound, example, conflict, probes } = forecast(model)
  // Compare privately to the current snapshot. A scoped caller never receives
  // usage, actor identities or other project values from the workspace.
  const { budget, cents, free } = c.headroom(p)
  const holds: string[] = []
  const trigger = v.definition.trigger
  const running = c.must(
    "SELECT count(*) n FROM workflow_runs WHERE workflow=? AND state='running'",
    f.id,
  ).n
  if (!current) holds.push('workflow_stale')
  if (f.state !== 'active' || !f.activated_by || f.started >= f.allowed) holds.push('workflow_inactive')
  if (running >= f.parallel) holds.push('workflow_busy')
  if (trigger.kind !== 'manual') holds.push('automatic_trigger')
  else if (
    !c.actor.permissions.includes('plan') ||
    (!c.human && (!trigger.agents || !c.policy.allowPlanning))
  )
    holds.push('workflow_forbidden')
  if (p.status !== 'active') holds.push('project_inactive')
  if (c.policy.pause) holds.push('dispatch_paused')
  if (!c.policy.allowAgents) holds.push('agents_paused')
  if (attempts.tokens > (budget.tokens ?? Infinity)) holds.push('token_budget')
  if (attempts.cents > (cents ?? Infinity)) holds.push('spend_budget')
  const peak = (name: string) => example?.timing.peaks[model.pools.findIndex((p) => p.id === name)] ?? 0
  if (peak('sessions') > free) holds.push('sessions_busy')
  if (
    locks.length &&
    c.one(
      'SELECT 1 FROM json_each(?) j CROSS JOIN active_resources a ON a.project=? AND a.resource=j.value LIMIT 1',
      json(locks),
      f.project,
    )
  )
    holds.push('target_busy')
  if (attempts.calculations) {
    const used = c.one('SELECT starts FROM processor_usage WHERE day=?', c.day)?.starts ?? 0
    if (attempts.calculations + used > c.policy.builtinsPerDay) holds.push('calculation_allowance')
  }
  if (attempts.readers) {
    const used = c.one('SELECT started FROM reader_daily WHERE day=?', c.day)?.started ?? 0
    if (!readerEnabled(c) || attempts.readers + used > c.policy.readersPerDay)
      holds.push('reader_allowance')
    const pending = c.must('SELECT count(*) n FROM reader_pending').n
    if (peak('readers') + pending > Math.min(c.policy.maxPerActor, 4)) holds.push('readers_busy')
  }
  const generation = {
    policy: c.setting('policy').version,
    project: p.version,
    workflow: f.version,
    number: f.started + 1,
    running,
  }
  const basis = {
    org: c.actor.org,
    project: f.project,
    id: f.id,
    revision: f.revision,
    digest: v.digest,
    at,
  }
  const summary = {
    ...basis,
    status,
    lowerBound,
    finish: example?.timing.finish ?? null,
    holds,
    first,
    attempts,
    ...(conflict
      ? {
          reason: conflict.kind,
          ...('pool' in conflict ? { pool: model.pools[conflict.pool].id } : {}),
          ...('phase' in conflict ? { step: model.phases[conflict.phase].ref } : {}),
        }
      : {}),
  }
  const detail = {
    policy,
    generation,
    scenario: assumptions,
    model,
    probes,
    ...(example ? { example } : {}),
    ...(conflict ? { conflict } : {}),
  }
  const stamp =
    status === 'fits' && !holds.length ? digest(canonical({ schema: 1, summary, detail })) : null
  const validUntil = stamp ? Math.min(at + 300000, (Math.floor(at / 86400000) + 1) * 86400000) : null
  return { ...summary, stamp, validUntil, detail }
}
export function enforceCapacity(c: Context, f: Row, v: Plan, guard: z.infer<typeof capacityGuard>) {
  const report = rehearse(c, f, v, true, guard.scenario, guard.at)
  check(
    guard.at <= c.now && report.stamp === guard.stamp && report.validUntil && report.validUntil > c.now,
    409,
    'capacity_changed',
    'Recheck the workflow, availability and limits before a new start.',
  )
  return report
}
export function historicalCapacity(c: Context, run: string, detail: boolean) {
  const r = c.must('SELECT project,started FROM workflow_runs WHERE id=?', run)
  c.projectFilter(r.project)
  const stored = c.one('SELECT record FROM workflow_capacity WHERE instance=?', run)
  check(stored, 404, 'capacity_missing', 'This run did not use a capacity check.')
  const { detail: plan, ...summary } = JSON.parse(stored.record)
  return { ...summary, historical: true, run, started: r.started, ...(detail ? { detail: plan } : {}) }
}
