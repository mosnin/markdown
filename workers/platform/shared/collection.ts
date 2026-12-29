// Compare two independent, read-only observations of the same closed range.
// Workspace digests come from acknowledged outbox rows. Admetos recalculates
// every central digest from its stored payload before returning a row. These
// short-lived lists remain inside the Worker boundary.
export const collectionFormat = 'poggle.collection-file/1'
export const collectionType = 'poggle-collection+jws'
export const collectionAudience = 'urn:admetos:poggle:collection-history'
export const collectionIssuer = 'https://poggle.admetos.si'
export type Receipt = [start: number, digest: string | null, at: number | null]
export type ReceiptList = { end: number; rows: Receipt[] }
export const interval = 60000
const digest = /^[a-zA-Z0-9_-]{43}$/
const periods = [60, 360, 1440]
const states = [
  'unobserved',
  'matched',
  'waiting',
  'acknowledging',
  'settling',
  'missing',
  'unpaired',
  'different',
  'duplicate',
  'invalid',
] as const
type State = (typeof states)[number]
export type Comparison = {
  schema: 'poggle.collection/1'
  since: number
  end: number
  checked: number
  minutes: number
  status: 'matched' | 'waiting' | 'empty' | 'review' | 'unavailable'
  counts: Record<State, number>
  local: number
  central: number
  outstanding: number
  discrepancies: number
  problems: { start: number; state: State }[]
  omitted: number
  p95DelayMs: number | null
  maxDelayMs: number | null
}
const isTime = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0

// Align to a fixed minute before asking either service. A concurrent
// acknowledgement can appear on just one side for a short time. Label
// this overlap explicitly. It can never count as a matched receipt.
export function compareCollection(
  checked: number,
  minutes: number,
  local?: ReceiptList,
  central?: ReceiptList & { truncated: boolean },
  total?: number,
  end = Math.floor(checked / interval) * interval,
): Comparison {
  if (!isTime(checked) || !periods.includes(minutes)) throw Error('invalid_range')
  const latest = Math.floor(checked / interval) * interval
  if (!isTime(end) || end % interval || end > latest || end < latest - 2 * interval)
    throw Error('invalid_range')
  const since = end - minutes * interval
  const counts = Object.fromEntries(states.map((state) => [state, 0])) as Comparison['counts']
  const result: Comparison = {
    schema: 'poggle.collection/1',
    since,
    end,
    checked,
    minutes,
    status: 'unavailable',
    counts,
    local: 0,
    central: 0,
    outstanding: 0,
    discrepancies: 0,
    problems: [],
    omitted: 0,
    p95DelayMs: null,
    maxDelayMs: null,
  }
  if (
    local?.end !== end ||
    central?.end !== end ||
    central.truncated !== false ||
    !Array.isArray(local.rows) ||
    !Array.isArray(central.rows) ||
    local.rows.length > minutes ||
    central.rows.length > 2000 ||
    central.rows.length !== total
  )
    return result
  const present = new Map<number, Receipt>()
  const received = new Map<number, Receipt>()
  const duplicates = new Set<number>()
  function valid(item: Receipt, expected: boolean) {
    if (!Array.isArray(item) || item.length !== 3) return false
    const [time, key, at] = item
    if (!isTime(time) || time % interval || time < since || time >= end) return false
    if (expected && key === null) return at === null
    if (!(typeof key === 'string' && digest.test(key)) && (key !== null || expected)) return false
    return isTime(at) && at >= time + interval && at <= checked + interval
  }
  for (const row of local.rows) {
    if (!valid(row, true) || present.has(row[0])) return result
    present.set(row[0], row)
  }
  for (const row of central.rows) {
    if (!valid(row, false)) return result
    if (received.has(row[0])) duplicates.add(row[0])
    received.set(row[0], row)
  }
  result.local = local.rows.length
  result.central = central.rows.length
  function classify(start: number): State {
    const a = present.get(start),
      b = received.get(start)
    if (duplicates.has(start)) return 'duplicate'
    if (b && !b[1]) return 'invalid'
    if (!a) return b ? 'unpaired' : 'unobserved'
    if (!a[1]) return b ? 'acknowledging' : 'waiting'
    if (!b) return checked - a[2]! < interval ? 'settling' : 'missing'
    return a[1] === b[1] ? 'matched' : 'different'
  }
  const delays: number[] = []
  const queued: Comparison['problems'] = []
  for (let start = end - interval; start >= since; start -= interval) {
    const state = classify(start)
    counts[state]++
    if (state === 'unobserved') continue
    if (state === 'matched') {
      delays.push(present.get(start)![2]! - start - interval)
      continue
    }
    if (state === 'waiting' || state === 'acknowledging' || state === 'settling') {
      result.outstanding++
      if (queued.length < 12) queued.push({ start, state })
    } else {
      result.discrepancies++
      if (result.problems.length < 12) result.problems.push({ start, state })
    }
  }
  // Show discrepancies first. Never include a digest, transaction identifier
  // or organization reference in the comparison or its diagnostic examples.
  result.problems.push(...queued.slice(0, 12 - result.problems.length))
  result.omitted = result.discrepancies + result.outstanding - result.problems.length
  if (delays.length) {
    delays.sort((a, b) => a - b)
    result.p95DelayMs = delays[Math.ceil(delays.length * 0.95) - 1]!
    result.maxDelayMs = delays.at(-1)!
  }
  result.status = result.discrepancies
    ? 'review'
    : result.outstanding
      ? 'waiting'
      : counts.matched
        ? 'matched'
        : 'empty'
  return result
}
