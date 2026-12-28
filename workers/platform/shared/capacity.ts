import type { Calendar, Phase, Pool, Shift, Stage } from './calendar'

export const capacityType = 'poggle-capacity+jws'
export const capacityIssuer = 'https://poggle.admetos.si'
export const capacityAudience = 'urn:admetos:poggle:workflow-capacity'
export const defaults = {
  withinMinutes: 60,
  workers: 2,
  witnesses: 1,
  reviewers: 1,
  slotsPerWorker: 1,
  workMinutes: 6,
  witnessMinutes: 3,
  reviewMinutes: 6,
  readerMinutes: 1,
  calculationMinutes: 1,
}
export type Scenario = typeof defaults & {
  specialists: { name: string; workers: number; skills: string[] }[]
  steps: {
    ref: string
    ready?: number
    workMinutes?: number
    witnessMinutes?: number
    reviewMinutes?: number
  }[]
  shifts: (Shift & { pool: string })[]
}
export type Requirements = {
  sessions: number
  maxPerActor: number
  humanReview: boolean
  reproduction: boolean
}
export type CapacityStep = {
  ref: string
  requires: string[]
  review: boolean
  reproduce: boolean
  dueMinutes?: number
  skill?: string
  resources: string[]
  reader?: unknown
  builtin?: unknown
  tokens: number
  cents: number
  attempts: number
}
export class CapacityInput extends Error {}
const empty = () => ({ tokens: 0, cents: 0, readers: 0, calculations: 0 })

// Inputs are normalized and size bounded by the command schema. General
// workers handle all unlisted skills. A specialist pool is disjoint and can
// serve multiple names without multiplying its physical capacity.
export function calendar(steps: CapacityStep[], policy: Requirements, scenario: Scenario) {
  const pools: Pool[] = [],
    index = new Map<string, number>(),
    skills = new Map<string, number>()
  function pool(id: string, limit: number) {
    if (index.has(id)) throw new CapacityInput('Give each pool a distinct name.')
    index.set(id, pools.length)
    return pools.push({ id, limit, shifts: [] }) - 1
  }
  const { withinMinutes, slotsPerWorker: slots } = scenario
  if (slots > policy.maxPerActor) throw new CapacityInput('Reduce slots per worker to the workspace limit.')
  const sessions = pool('sessions', policy.sessions)
  const general = pool('workers', scenario.workers * slots)
  const witness = pool('witnesses', scenario.witnesses),
    review = pool('reviewers', scenario.reviewers)
  const read = pool('readers', Math.min(4, policy.maxPerActor)),
    calculate = pool('calculations', 1)
  const presentSkills = new Set(steps.flatMap((s) => (s.skill ? [s.skill] : [])))
  for (const s of scenario.specialists) {
    const i = pool(s.name, s.workers * slots)
    for (const skill of s.skills) {
      if (!presentSkills.has(skill) || skills.has(skill))
        throw new CapacityInput('Route only skills on this workflow, once each.')
      skills.set(skill, i)
    }
  }
  const settings = new Map(scenario.steps.map((o) => [o.ref, o]))
  if (
    settings.size !== scenario.steps.length ||
    scenario.steps.some((o) => !steps.some((step) => step.ref === o.ref))
  )
    throw new CapacityInput('Choose each existing step only once.')
  const complete = new Map<string, number>(),
    phases: Phase[] = []
  const first = empty(),
    attempts = empty()
  const locks: string[] = []
  for (const step of steps) {
    const { ref } = step,
      override = settings.get(ref)
    const due = Math.min(withinMinutes, step.dueMinutes ?? withinMinutes)
    const reproduce = step.reproduce || policy.reproduction,
      judge = step.review || policy.humanReview
    if ((!reproduce && override?.witnessMinutes) || (!judge && override?.reviewMinutes))
      throw new CapacityInput('Only set times for a required check.')
    const role = step.builtin ? calculate : step.reader ? read : (skills.get(step.skill ?? '') ?? general)
    const stage: Stage = step.builtin ? 'calculate' : step.reader ? 'read' : 'work'
    const duration =
      override?.workMinutes ??
      (step.builtin
        ? scenario.calculationMinutes
        : step.reader
          ? scenario.readerMinutes
          : scenario.workMinutes)
    const targets = [...new Set(step.resources)].map((name) => {
      const id = 'target:' + name
      if (!index.has(id)) {
        locks.push(name)
        return pool(id, 1)
      }
      return index.get(id)!
    })
    const after = step.requires.map((n) => {
      if (!complete.has(n)) throw new CapacityInput('Check step prerequisites.')
      return complete.get(n)!
    })
    let last =
      phases.push({
        ref,
        stage,
        duration,
        due,
        ready: override?.ready ?? 0,
        after,
        needs: [role, sessions, ...targets],
      }) - 1
    if (reproduce)
      last =
        phases.push({
          ref,
          stage: 'witness',
          duration: override?.witnessMinutes ?? scenario.witnessMinutes,
          ready: 0,
          due,
          after: [last],
          needs: [witness, sessions],
        }) - 1
    if (judge)
      last =
        phases.push({
          ref,
          stage: 'review',
          duration: override?.reviewMinutes ?? scenario.reviewMinutes,
          ready: 0,
          due,
          after: [last],
          needs: [review],
        }) - 1
    complete.set(ref, last)
    // Reproduction uses a separate lease and the same reservation limits.
    // Count one witness per attempt. This is not a cap on rechecks.
    for (const cost of [first, attempts]) {
      const count = cost === first ? 1 : step.attempts
      cost.tokens += count * step.tokens * (reproduce ? 2 : 1)
      cost.cents += count * step.cents * (reproduce ? 2 : 1)
      if (step.reader) cost.readers += count
      if (step.builtin) cost.calculations += count
    }
  }
  for (const { pool: id, start, end, available } of scenario.shifts) {
    const pos = index.get(id)
    if (pos == null) throw new CapacityInput('Use an existing pool for each availability change.')
    const p = pools[pos]
    if (
      start >= end ||
      end > withinMinutes ||
      available > p.limit ||
      p.shifts.some((w) => w.start < end && start < w.end)
    )
      throw new CapacityInput(
        'Use non-overlapping periods inside the deadline. Only reduce available slots.',
      )
    p.shifts.push({ start, end, available })
  }
  const model: Calendar = { version: 1, withinMinutes, pools, phases }
  return { model, locks, first, attempts }
}
