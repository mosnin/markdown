import type { JWK } from 'jose'
import { digestJson } from './attest.ts'
import { openResultSet, ResultError } from './result-archive.ts'
import {
  deliveryLimit,
  deliveryPlanType,
  maxDeliveryReads,
  minDeliveryReads,
  byteLimit,
  maxRecords,
  pageLimit,
  type ResultFact,
  type ResultLink,
} from './result-format.ts'
import type { SignedRecord } from './signed-record.ts'

export const deliveryFileType = 'poggle.deliveries/1'
export type Coverage = 'project' | 'selected' | 'all'
const expectations = ['output', 'inputs', 'requirement', 'standard'] as const
export type DeliveryTarget = ResultLink & Partial<Record<(typeof expectations)[number], string>>
export interface DeliveryPlan {
  format: typeof deliveryPlanType
  org: string
  project: string
  targets: DeliveryTarget[]
  review: Coverage
  reproduce: Coverage
  readLimit: number
}
type Signed = string | SignedRecord
export interface DeliveryFile {
  format: typeof deliveryFileType
  plan: string
  key: JWK
  pages: Signed[]
  closing: Signed
}
type Authority = { org: string; project: string; pin: string; planPin: string }
type Read = (
  op: 'result.page',
  input: { project: string; runs: string[]; at?: number },
) => Promise<{ page: Signed; key?: JWK }>
type Dict = Record<string, unknown>
const plain = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v)
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,127}$/.test(v)
const digest = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
function check(ok: unknown, code = 'invalid_delivery_plan'): asserts ok {
  if (!ok) throw new ResultError(code)
}
function size(data: unknown) {
  try {
    return new TextEncoder().encode(JSON.stringify(data)).byteLength
  } catch {
    throw new ResultError('invalid_archive')
  }
}
const coverage = (v: unknown) => v === 'project' || v === 'selected' || v === 'all'
export async function reviewDeliveryPlan(input: unknown) {
  const plan = structuredClone(input)
  check(
    plain(plan) &&
      Object.keys(plan).length === 7 &&
      plan.format === deliveryPlanType &&
      id(plan.org) &&
      id(plan.project) &&
      coverage(plan.review) &&
      coverage(plan.reproduce) &&
      Array.isArray(plan.targets) &&
      plan.targets.length > 0 &&
      plan.targets.length <= deliveryLimit,
  )
  const minimumReads = minDeliveryReads(plan.targets.length)
  check(
    Number.isSafeInteger(plan.readLimit) &&
      Number(plan.readLimit) >= minimumReads &&
      Number(plan.readLimit) <= maxDeliveryReads,
    'delivery_read_limit',
  )
  const tasks = new Set<string>(),
    runs = new Set<string>()
  for (const v of plan.targets) {
    check(
      plain(v) &&
        Object.keys(v).every((k) => ['task', 'run', 'version', ...expectations].includes(k)) &&
        id(v.task) &&
        id(v.run) &&
        Number.isSafeInteger(v.version) &&
        Number(v.version) > 0 &&
        expectations.every((k) => !Object.hasOwn(v, k) || digest(v[k])),
    )
    check(!tasks.has(v.task) && !runs.has(v.run), 'duplicate_delivery')
    tasks.add(v.task)
    runs.add(v.run)
  }
  // Include the order, requirements and all selected identities. No file
  // can choose a new transport, project, signing key or local path.
  return { plan: plan as unknown as DeliveryPlan, fingerprint: await digestJson(plan), minimumReads }
}
async function approved(input: unknown, scope: Authority) {
  const { org, project, pin, planPin } = scope
  const { plan, fingerprint } = await reviewDeliveryPlan(input)
  check(plan.org === org && plan.project === project, 'scope_changed')
  check(digest(planPin), 'delivery_pin_required')
  check(planPin === fingerprint, 'delivery_plan_changed')
  check(typeof pin === 'string' && /^[A-Za-z0-9_-]{43}$/.test(pin), 'proof_key_unconfirmed')
  const first = plan.targets[0]
  const auth = {
    org,
    project,
    pin,
    task: first.task,
    run: first.run,
    maxPages: maxRecords,
    maxTasks: maxRecords,
  }
  const picked = new Map(plan.targets.map((r) => [r.task, r]))
  function compare(records: ResultFact[]) {
    for (const record of records) {
      const target = picked.get(record.task)
      if (!target) continue
      for (const k of expectations) if (target[k]) check(target[k] === record[k], k + '_mismatch')
    }
  }
  return { plan, fingerprint, auth, picked, compare }
}

function needs(level: Coverage, selected: boolean) {
  return level === 'all' || (level === 'selected' && selected)
}
type SetReader = Awaited<ReturnType<typeof openResultSet>>
async function report(config: Awaited<ReturnType<typeof approved>>, reader: SetReader, file: DeliveryFile) {
  const { plan, fingerprint, picked } = config
  const { graph, verify } = reader
  check(file.pages.length < plan.readLimit, 'delivery_read_limit')
  check(size(file) <= byteLimit, 'archive_limit')
  const { edges, independent, reproduced } = graph.counts()
  // A final signed re-read of the first task binds the end of the
  // operation to the same project event cursor and decision.
  const end = await verify(file.closing)
  check(
    !end.first &&
      end.cursor === graph.first.cursor &&
      end.records.length === 1 &&
      end.observed >= graph.newest &&
      (await digestJson(end.records[0])) === (await digestJson(graph.first.records[0])),
    'snapshot_changed',
  )
  check(graph.oldest === graph.first.observed && end.observed - graph.oldest < 300000, 'stale_delivery')
  const records: ResultFact[] = []
  const issues: { task: string; review: boolean; reproduce: boolean }[] = []
  let missingReviews = 0,
    missingReproductions = 0
  for (const record of graph.records.values()) {
    const target = picked.get(record.task)
    const review = needs(plan.review, !!target) && !record.decision
    const reproduce = needs(plan.reproduce, !!target) && !record.reproduction
    if (review) missingReviews++
    if (reproduce) missingReproductions++
    if ((review || reproduce) && issues.length < 8) issues.push({ task: record.task, review, reproduce })
    records.push(record)
  }
  const meetsPolicy = !missingReviews && !missingReproductions
  records.sort((a, b) => (a.task < b.task ? -1 : a.task > b.task ? 1 : 0))
  // Independent of transport, pagination, signatures and unrelated edits.
  const evidence = await digestJson({ purpose: deliveryFileType, plan: fingerprint, records })
  return {
    scope: 'selection' as const,
    status: 'historical' as const,
    meetsPolicy,
    plan: fingerprint,
    evidence,
    cursor: end.cursor,
    from: graph.oldest,
    through: end.observed,
    selected: plan.targets.length,
    checked: records.length,
    edges,
    independent,
    reproduced,
    missingReviews,
    missingReproductions,
    issues,
    pages: file.pages.length + 1,
  }
}

// Offline files are never evidence that membership or results remain
// current. Require an independently approved selection on every replay.
export async function inspectDeliveries(input: unknown, selection: unknown, scope: Authority) {
  check(
    plain(input) &&
      Object.keys(input).length === 5 &&
      input.format === deliveryFileType &&
      Array.isArray(input.pages) &&
      input.pages.length > 0 &&
      input.pages.length <= maxRecords &&
      Object.hasOwn(input, 'key') &&
      Object.hasOwn(input, 'closing') &&
      Object.hasOwn(input, 'plan'),
    'invalid_archive',
  )
  check(size(input) <= byteLimit, 'archive_limit')
  const file = structuredClone(input) as unknown as DeliveryFile
  const config = await approved(selection, scope)
  check(config.fingerprint === file.plan, 'delivery_plan_changed')
  check(file.pages.length < config.plan.readLimit, 'delivery_read_limit')
  const reader = await openResultSet(config.auth, config.plan.targets, file.key, file.pages[0])
  for (const signed of file.pages.slice(1)) reader.graph.add(await reader.verify(signed))
  config.compare(Array.from(reader.graph.records.values()))
  return report(config, reader, file)
}

export async function collectDeliveries(
  selection: unknown,
  scope: Authority,
  read: Read,
  {
    pageSize = pageLimit,
    parallel = 1,
    signal,
  }: { pageSize?: number; parallel?: number; signal?: AbortSignal } = {},
) {
  const start = Date.now()
  const config = await approved(selection, scope)
  const { auth, plan, fingerprint } = config
  check(
    Number.isInteger(parallel) &&
      parallel >= 1 &&
      parallel <= 4 &&
      Number.isInteger(pageSize) &&
      pageSize > 0 &&
      pageSize <= pageLimit,
    'archive_limit',
  )
  const { project, run } = auth
  check(minDeliveryReads(plan.targets.length, pageSize) <= plan.readLimit, 'delivery_read_limit')
  signal?.throwIfAborted()
  const first = await read('result.page', { project, runs: [run] })
  check(first?.key, 'proof_key_unconfirmed')
  const reader = await openResultSet(auth, plan.targets, first.key, first.page)
  const { graph, verify } = reader
  config.compare(graph.first.records)
  const at = graph.first.cursor
  const pages = [first.page]
  let used = size(first)
  function fresh() {
    const now = Date.now()
    signal?.throwIfAborted()
    check(
      graph.oldest >= start - 30000 &&
        graph.newest <= now + 30000 &&
        now < graph.oldest + 300000 &&
        now >= start,
      'stale_delivery',
    )
  }
  fresh()
  while (graph.outstanding.size) {
    const remaining = plan.readLimit - pages.length - 1
    check(Math.ceil(graph.outstanding.size / pageSize) <= remaining, 'delivery_read_limit')
    const batch = graph.next(pageSize * Math.min(parallel, remaining))
    const groups: string[][] = []
    for (let i = 0; i < batch.length; i += pageSize) groups.push(batch.slice(i, i + pageSize))
    const rows = await Promise.all(
      groups.map(async (runs) => {
        const { page } = await read('result.page', { project, runs, at })
        const verified = await verify(page)
        check(
          verified.records.length === runs.length &&
            verified.records.every((row, i) => row.run === runs[i]),
          'dependency_mismatch',
        )
        return { page, verified }
      }),
    )
    for (const { page, verified } of rows) {
      used += size(page) + 1
      check(used <= byteLimit && pages.length < maxRecords, 'archive_limit')
      graph.add(verified)
      config.compare(verified.records)
      pages.push(page)
    }
    fresh()
  }
  const { page: closing } = await read('result.page', { project, runs: [run], at })
  const file: DeliveryFile = { format: deliveryFileType, plan: fingerprint, key: first.key, pages, closing }
  const result = await report(config, reader, file)
  fresh()
  check(result.through <= Date.now() + 30000, 'stale_delivery')
  return {
    file,
    report: {
      ...result,
      status: result.meetsPolicy ? ('checked' as const) : ('hold' as const),
      expires: graph.oldest + 300000,
    },
  }
}
