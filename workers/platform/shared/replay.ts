import {
  readerActor,
  readerModel,
  readerBudget,
  readLines,
  readSelection,
  readingUsage,
} from './reading.ts'
import { builtinActor, computeBuiltin, type Material } from './builtin.ts'
import { digestJson, reviewWorkflowPlan } from './attest.ts'
type RecordData = Record<string, any>
type Receipt = { record: RecordData; claims: RecordData }
type ReplayHost = {
  project: string
  readMany: (
    commands: { op: string; input: RecordData }[],
    options: { signal?: AbortSignal },
  ) => Promise<RecordData[]>
  evidence: (
    id: string,
    options: { expect: RecordData; signal?: AbortSignal; pin?: string },
  ) => Promise<Receipt>
  evidenceMany: (
    items: { run: string; expect: RecordData }[],
    options: { signal?: AbortSignal; pin?: string },
  ) => Promise<PromiseSettledResult<Receipt>[]>
}
// The host verifies signatures and scope on every receipt. Bind one
// exact operation to the workflow and the available parent attestations.
// Re-read the current decision at the end to detect concurrent invalidation.
type Options = {
  digest: string
  task?: string
  requireAccepted?: boolean
  pin?: string
  signal?: AbortSignal
}
type Guard = (value: any, code: string) => void
export function replayBuiltin(host: ReplayHost, run: string, options: Options, guard: Guard) {
  return inspectHosted('builtin', host, run, options, guard)
}
export function checkReading(host: ReplayHost, run: string, options: Options, guard: Guard) {
  return inspectHosted('reading', host, run, options, guard)
}
async function inspectHosted(
  kind: 'builtin' | 'reading',
  host: ReplayHost,
  run: string,
  { digest, task, requireAccepted = true, pin, signal }: Options,
  guard: (value: any, code: string) => void,
) {
  guard(/^[0-9a-f]{64}$/.test(digest) && typeof requireAccepted === 'boolean', 'expectation_required')
  const expect = {
    agent: kind === 'reading' ? readerActor : builtinActor,
    current: true,
    ...(requireAccepted ? { accepted: true, ...(kind === 'reading' ? { independent: true } : {}) } : {}),
    ...(task ? { task } : {}),
  }
  const first = await host.evidence(run, { expect, pin, signal })
  const { requirement: r, inputs, project } = first.record
  const { rule } = (kind === 'reading' ? r.reading : r.processor) ?? {}
  const w = r.workflow
  guard(rule && w && w.digest === digest && project === host.project, 'workflow_mismatch')
  const [instance, version] = await host.readMany(
    [
      { op: 'workflow.run', input: { id: w.instance, limit: 48 } },
      { op: 'workflow', input: { id: w.workflow, revision: w.revision, full: true, limit: 1 } },
    ],
    { signal },
  )
  guard(
    instance.id === w.instance &&
      instance.workflow === w.workflow &&
      instance.project === project &&
      instance.digest === digest &&
      instance.revision === w.revision &&
      instance.occurrence === w.occurrence &&
      w.number === instance.number &&
      w.total === instance.total &&
      w.origin === instance.origin_run &&
      instance.items[w.position]?.id === first.claims.task &&
      instance.items[w.position]?.result === run &&
      instance.items[w.position]?.step === w.step,
    'workflow_mismatch',
  )
  const match = await reviewWorkflowPlan(instance, version, guard)
  match(first.record.task, {
    ...r,
    reproduce: r.reproduction,
    resources: inputs.resources,
    standard: inputs.standard,
    notes: inputs.notes.map((n: RecordData) => [n.id, n.version, n.digest]),
    prerequisites: inputs.prerequisites.map((v: RecordData) => [v.id, v.result]),
  })
  const replayed = await replayVerified(host, [first], instance, guard, { pin, signal, single: true })
  guard(replayed.length === 1, 'processor_mismatch')
  const stats = replayed[0]
  const { claims } = await host.evidence(run, {
    expect: { ...expect, record_digest: first.claims.record_digest },
    pin,
    signal,
  })
  return {
    run,
    task: claims.task,
    instance: w.instance,
    digest,
    ...(kind === 'reading'
      ? { kind, sourceChecked: true, model: readerModel }
      : { kind: rule.kind, replayed: true }),
    outputDigest: claims.output_digest,
    grade: claims.grade,
    current: claims.current,
    accepted: claims.accepted,
    independent: claims.independent,
    ...stats,
  }
}

// Read each source revision once per inspection. Parents come from the
// verified graph. Only the trigger, or parents of a single-step check,
// can require an extra signature lookup. Nothing survives across checks.
export async function replayVerified(
  host: Pick<ReplayHost, 'readMany' | 'project' | 'evidenceMany'>,
  records: Receipt[],
  instance: RecordData,
  guard: (value: any, code: string) => void,
  { pin, signal, single = false }: { pin?: string; signal?: AbortSignal; single?: boolean } = {},
) {
  const project = host.project
  const docs = new Map<string, RecordData>()
  const signed = new Map(records.map((r) => [r.claims.run, r]))
  const missing = new Map<string, string>()
  const operators = records.filter(
    ({ record }) => record.requirement.processor || record.requirement.reading,
  )
  for (const { record } of operators) {
    const { inputs, requirement: r } = record
    guard(
      r.agent === (r.reading ? readerActor : builtinActor) && record.project === project,
      'workflow_mismatch',
    )
    if (r.reading || r.processor.rule.input === 'sources') {
      guard(inputs.notes.length > 0 && inputs.notes.length <= 8, 'inputs_changed')
      for (const n of inputs.notes) {
        const old = docs.get(n.id)
        guard(!old || (old.version === n.version && old.digest === n.digest), 'inputs_changed')
        docs.set(n.id, n)
      }
    } else {
      guard(inputs.prerequisites.length > 0 && inputs.prerequisites.length <= 8, 'inputs_changed')
      for (const p of inputs.prerequisites)
        if (!signed.has(p.result)) {
          guard(
            single || (p.result === instance.origin_run && p.id === instance.origin_task),
            'inputs_changed',
          )
          missing.set(p.result, p.id)
        }
    }
  }
  guard(docs.size <= 96 && missing.size <= 8, 'inputs_changed')
  const need = [...docs.values()]
  for (let start = 0; start < need.length; start += 8) {
    const page = need.slice(start, start + 8)
    const rows = await host.readMany(
      page.map(({ id, version }) => ({ op: 'note', input: { id, version } })),
      { signal },
    )
    guard(rows.length === page.length, 'inputs_changed')
    for (const [i, n] of rows.entries()) {
      const approved = page[i]!
      guard(
        n.project === project &&
          n.id === approved.id &&
          n.version === approved.version &&
          n.digest === approved.digest &&
          (await digestJson({ title: n.title, body: n.body, source: n.source ?? null })) === n.digest,
        'inputs_changed',
      )
      docs.set(n.id, n)
    }
  }
  if (missing.size) {
    const rows = await host.evidenceMany(
      [...missing.entries()].map(([run, task]) => ({
        run,
        expect: { task, current: true, accepted: true },
      })),
      { pin, signal },
    )
    for (const row of rows) {
      if (row.status === 'rejected') throw row.reason
      signed.set(row.value.claims.run, row.value)
    }
  }
  const answers: RecordData[] = []
  for (const { record, claims } of operators) {
    const { inputs, requirement: r } = record
    if (r.reading) {
      const src = inputs.notes.map(({ id }: RecordData) => docs.get(id))
      const { rule, examined, selected, usage, elapsedMs } = r.reading
      const measured = readingUsage({
        usage: {
          prompt_tokens: usage?.input,
          completion_tokens: usage?.output,
          total_tokens: usage?.tokens,
        },
      })
      guard(
        measured &&
          measured.micros === usage.micros &&
          Number.isInteger(elapsedMs) &&
          elapsedMs >= 0 &&
          elapsedMs < readerBudget.ms,
        'reader_usage',
      )
      let output, records
      try {
        const approved = readLines(rule, src)
        records = approved.records.length
        const chosen = record.artifact.output.passages.map((p: RecordData) => p.record)
        output = readSelection(approved, chosen)
      } catch {
        guard(false, 'citation_unconfirmed')
        throw Error('citation_unconfirmed')
      }
      guard(
        records === examined &&
          output.passages.length === selected &&
          (await digestJson({ output })) === claims.output_digest &&
          (await digestJson(record.artifact)) === claims.output_digest,
        'citation_mismatch',
      )
      answers.push({ citations: selected, examined, usage: measured })
      continue
    }
    const { rule } = r.processor
    const documents: Material['documents'] = [],
      results: Material['results'] = []
    if (rule.input === 'sources')
      for (const { id } of inputs.notes) {
        const { version, digest, body } = docs.get(id)!
        documents.push({ id, version, digest, body })
      }
    else
      for (const { result: id, id: task } of inputs.prerequisites) {
        const parent = signed.get(id)
        guard(
          parent &&
            parent.claims.task === task &&
            parent.claims.accepted &&
            parent.claims.current &&
            parent.record.project === project,
          'inputs_changed',
        )
        const { artifact } = parent!.record
        guard(Object.hasOwn(artifact, 'output') && !artifact.outputs, 'inputs_changed')
        results.push({ id, output: artifact.output })
      }
    let calculated
    try {
      calculated = computeBuiltin(rule, { documents, results })
    } catch {
      guard(false, 'processor_unconfirmed')
      throw Error('processor_unconfirmed')
    }
    const { output, ...stats } = calculated
    guard(
      (await digestJson({ output })) === claims.output_digest &&
        (await digestJson({ rule, ...stats })) === (await digestJson(r.processor)),
      'processor_mismatch',
    )
    answers.push(stats)
  }
  return answers
}

export function hostedTotals(stats: RecordData[]) {
  const readings = stats.filter((s) => s.citations !== undefined)
  return readings.length
    ? {
        replayed: stats.length - readings.length,
        readings: readings.length,
        citations: readings.reduce((n, s) => n + s.citations, 0),
      }
    : stats.length
}
