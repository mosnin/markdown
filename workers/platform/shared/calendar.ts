// A single first-pass run, integer minutes since launch. A phase is never
// split across gaps. Earlier steps must be accepted before work can begin.
export type Shift = { start: number; end: number; available: number }
export type Pool = { id: string; limit: number; shifts: Shift[] }
export type Stage = 'work' | 'calculate' | 'read' | 'witness' | 'review'
export type Phase = {
  ref: string
  stage: Stage
  duration: number
  ready: number
  due: number
  after: number[]
  needs: number[]
}
export type Calendar = { version: 1; withinMinutes: number; phases: Phase[]; pools: Pool[] }
export type Timing = { finish: number; peaks: number[]; late: number[] }

// Independently sweep all starts, ends and shift changes. A caller verifying a
// downloaded schedule must first derive the calendar from its trusted inputs.
export function checkSchedule(model: Calendar, starts: number[]): Timing | null {
  const { phases, pools, withinMinutes } = model
  if (starts.length !== phases.length || !starts.length) return null
  const peaks = pools.map(() => 0),
    late: number[] = []
  const events = pools.map(() => new Map<number, number>())
  const add = (i: number, t: number, d: number) => events[i].set(t, (events[i].get(t) ?? 0) + d)
  let finish = 0
  for (let i = 0; i < phases.length; i++) {
    const p = phases[i],
      s = starts[i],
      end = s + p.duration
    if (
      !Number.isSafeInteger(s) ||
      s < p.ready ||
      !Number.isSafeInteger(end) ||
      p.after.some((j) => starts[j] + phases[j].duration > s)
    )
      return null
    for (const j of p.needs) {
      add(j, s, 1)
      add(j, end, -1)
    }
    if (end > Math.min(p.due, withinMinutes)) late.push(i)
    finish = Math.max(finish, end)
  }
  for (const [i, { limit, shifts }] of pools.entries()) {
    for (const w of shifts) {
      add(i, w.start, 0)
      add(i, w.end, 0)
    }
    let n = 0
    for (const [minute, delta] of [...events[i]].sort((a, b) => a[0] - b[0])) {
      n += delta
      const capacity = shifts.find((w) => w.start <= minute && minute < w.end)?.available ?? limit
      if (n > capacity || n < 0) return null
      peaks[i] = Math.max(peaks[i], n)
    }
    if (n !== 0) return null
  }
  return { finish, peaks, late }
}

export type Conflict =
  | { kind: 'chain'; phase: number; finish: number; due: number }
  | { kind: 'pool'; pool: number; from: number; until: number; demand: number; available: number }
  | { kind: 'gap'; pool: number; phase: number }
  | { kind: 'exhausted' | 'unresolved' }
export type Placement = { starts: number[]; timing: Timing }
export type Forecast = {
  status: 'fits' | 'impossible' | 'unresolved'
  lowerBound: number
  probes: number
  example?: Placement
  conflict?: Conflict
}

type Segment = [from: number, until: number, used: number]
// Keep a sorted, disjoint list of full intervals for each pool. Searches can
// jump entire busy intervals even if a plan spans a full week.
function busy(segments: Segment[], limit: number) {
  if (!limit) return [[0, Infinity]]
  const events = new Map<number, number>()
  for (const [from, until, n] of segments) {
    events.set(from, (events.get(from) ?? 0) + n)
    events.set(until, (events.get(until) ?? 0) - n)
  }
  let used = 0,
    start = -1
  const full: number[][] = []
  for (const [minute, change] of [...events].sort((a, b) => a[0] - b[0])) {
    used += change
    if (used >= limit && start < 0) start = minute
    if (used < limit && start >= 0) {
      full.push([start, minute])
      start = -1
    }
  }
  return full
}
const initial = (p: Pool): Segment[] => p.shifts.map((w) => [w.start, w.end, p.limit - w.available])
function nextFree(first: number, duration: number, lists: number[][][]) {
  let start = first
  // Evaluate each unavailable interval once in start order.
  for (const [a, b] of lists.flat().sort((l, r) => l[0] - r[0])) {
    if (start + duration <= a) break
    if (start < b) start = b
  }
  return start
}

function pressure(model: Calendar) {
  const { phases, pools } = model
  const earliest: number[] = [],
    ends: number[] = [],
    latest = phases.map((p) => p.due)
  let conflict: Conflict | undefined
  const windows = pools.map((pool) => busy(initial(pool), pool.limit))
  for (const [i, p] of phases.entries()) {
    const ready = Math.max(p.ready, ...p.after.map((j) => ends[j]))
    // A zero-capacity pool is explained below with its own demand.
    earliest[i] = nextFree(
      ready,
      p.duration,
      p.needs.filter((j) => pools[j].limit > 0).map((j) => windows[j]),
    )
    ends[i] = earliest[i] + p.duration
    if (ends[i] > p.due && !conflict) {
      const pool = p.needs.find((j) => nextFree(ready, p.duration, [windows[j]]) + p.duration > p.due)
      conflict =
        ready + p.duration <= p.due && pool !== undefined
          ? { kind: 'gap', pool, phase: i }
          : { kind: 'chain', phase: i, finish: ends[i], due: p.due }
    }
  }
  // Propagate deadlines backwards to reserve time for downstream decisions.
  for (let i = phases.length - 1; i >= 0; i--)
    for (const j of phases[i].after) latest[j] = Math.min(latest[j], latest[i] - phases[i].duration)
  let lowerBound = Math.max(...ends)
  if (!conflict) {
    for (const [pool, p] of pools.entries()) {
      const jobs = phases.map((_, i) => i).filter((i) => phases[i].needs.includes(pool))
      if (!jobs.length) continue
      const demand = jobs.reduce((n, i) => n + phases[i].duration, 0)
      if (p.limit)
        lowerBound = Math.max(
          lowerBound,
          Math.min(...jobs.map((i) => earliest[i])) + Math.ceil(demand / p.limit),
        )
      // Every phase wholly constrained to an interval consumes its full
      // duration there. Test intervals with distinct release/deadline edges.
      const ordered = jobs.sort((a, b) => latest[a] - latest[b])
      for (const from of new Set(jobs.map((i) => earliest[i]))) {
        let required = 0
        for (const i of ordered) {
          if (earliest[i] < from) continue
          required += phases[i].duration
          const until = latest[i]
          const available =
            (until - from) * p.limit -
            p.shifts.reduce(
              (s, w) =>
                s + Math.max(0, Math.min(until, w.end) - Math.max(from, w.start)) * (p.limit - w.available),
              0,
            )
          if (
            required > available &&
            (!conflict ||
              (conflict.kind === 'pool' && required - available > conflict.demand - conflict.available))
          ) {
            conflict = { kind: 'pool', pool, from, until, demand: required, available }
          }
        }
      }
    }
  }
  return { lowerBound, latest, conflict }
}

export function forecast(model: Calendar): Forecast {
  const { phases, pools } = model,
    { latest, conflict, lowerBound } = pressure(model)
  let probes = 0,
    example: Placement | undefined
  function result(status: Forecast['status'], why?: Conflict): Forecast {
    return {
      status,
      lowerBound,
      probes,
      ...(example ? { example } : {}),
      ...(why ? { conflict: why } : {}),
    }
  }
  function accept(starts: number[]) {
    const timing = checkSchedule(model, starts)
    if (!timing) throw Error('Calendar failed independent verification')
    if (
      !example ||
      timing.late.length < example.timing.late.length ||
      (timing.late.length === example.timing.late.length && timing.finish < example.timing.finish)
    ) {
      example = { starts: [...starts], timing }
    }
    return !timing.late.length
  }
  const timeline = pools.map(initial),
    full = timeline.map((t, j) => busy(t, pools[j].limit))
  const starts = phases.map(() => -1)
  const choices = () =>
    phases.map((_, i) => i).filter((i) => starts[i] < 0 && phases[i].after.every((j) => starts[j] >= 0))
  function at(i: number) {
    probes++
    const p = phases[i]
    return nextFree(
      Math.max(p.ready, ...p.after.map((j) => starts[j] + phases[j].duration)),
      p.duration,
      p.needs.map((j) => full[j]),
    )
  }
  function move(i: number, t: number) {
    starts[i] = t
    const p = phases[i]
    for (const j of p.needs) {
      if (t < 0) timeline[j].pop()
      else timeline[j].push([t, t + p.duration, 1])
      full[j] = busy(timeline[j], pools[j].limit)
    }
  }
  // Try slack first, then short jobs and long jobs. None of these heuristics
  // can prove infeasibility. Preserve a legal late example if there is one.
  const slack = (i: number) => latest[i] - phases[i].duration
  for (const rank of [slack, (i: number) => phases[i].duration, (i: number) => -phases[i].duration]) {
    const order: number[] = []
    while (order.length < phases.length) {
      const [i] = choices().sort((a, b) => rank(a) - rank(b) || slack(a) - slack(b) || a - b)
      const t = at(i)
      if (!Number.isFinite(t)) break
      move(i, t)
      order.push(i)
    }
    if (order.length === phases.length && accept(starts)) return result('fits')
    if (conflict) return result('impossible', conflict)
    for (const i of order.reverse()) move(i, -1)
  }
  // For small cases enumerate eligible orders. In any valid schedule,
  // inserting each phase in start order at its earliest free time can only
  // release capacity earlier for later phases. Stop short of a verdict when
  // either bound is reached. Larger cases never enter exponential search.
  const maxProbes = 4096
  // Independent resources can yield the exact same starts in many orders.
  // The remaining windows and prerequisites depend only on those starts.
  const seen = new Set<string>()
  function search(left: number): boolean | undefined {
    if (!left) return accept(starts)
    const state = starts.join(',')
    if (seen.has(state)) return false
    seen.add(state)
    for (const i of choices().sort((a, b) => slack(a) - slack(b) || a - b)) {
      if (probes >= maxProbes) return undefined
      const t = at(i)
      if (t + phases[i].duration > latest[i]) return false
      move(i, t)
      const fits = search(left - 1)
      move(i, -1)
      if (fits !== false) return fits
    }
    return false
  }
  const fit = phases.length <= 8 ? search(phases.length) : undefined
  if (fit) return result('fits')
  return fit === false
    ? result('impossible', { kind: 'exhausted' })
    : result('unresolved', { kind: 'unresolved' })
}
