import { digestJson } from './attest.ts'
import {
  buildGradePacket,
  coreEncode,
  reportGrade,
  rubricInputs,
  rubricSource,
  validateRubric,
  type GradePins,
  type GradeSource,
} from './rubric.ts'
type Row = Record<string, any>
type Verification = { record: Row; claims: Row }
type Host = {
  project: string
  readMany: (reads: { op: string; input: Row }[], opts: { signal?: AbortSignal }) => Promise<Row[]>
  evidence: (
    run: string,
    opts: { expect: Row; pin?: string; signal?: AbortSignal },
  ) => Promise<Verification>
  evidenceMany: (
    items: { run: string; expect: Row }[],
    opts: { pin?: string; signal?: AbortSignal },
  ) => Promise<PromiseSettledResult<Verification>[]>
}
type Options = {
  task: string
  suiteDigest: string
  outputDigest?: string
  requireAccepted?: boolean
  includePacket?: boolean
  pin?: string
  signal?: AbortSignal
}
type Guard = (ok: unknown, code: string) => void
const digest = (s: string) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
const identifier = (s: string) => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,95}$/.test(s)
async function corePin(value: unknown) {
  const bytes = new TextEncoder().encode(coreEncode(value))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('')
}

// Host evidence methods verify signatures, scope, dates, and each full record
// before returning it. Pin the standard *outside* the evidence packet. A
// successful replay can reproduce a failure, a hold or a pending review.
export async function replayRubric(
  host: Host,
  run: string,
  {
    task,
    suiteDigest,
    outputDigest,
    requireAccepted = true,
    includePacket = false,
    pin,
    signal,
    ...extra
  }: Options,
  guard: Guard,
  now = Date.now,
) {
  guard(
    identifier(task) &&
      identifier(run) &&
      digest(suiteDigest) &&
      (outputDigest === undefined || digest(outputDigest)) &&
      typeof requireAccepted === 'boolean' &&
      typeof includePacket === 'boolean' &&
      Object.keys(extra).length === 0,
    'expectation_required',
  )
  const expect = {
    task,
    current: true,
    suite_digest: suiteDigest,
    ...(outputDigest === undefined ? {} : { output_digest: outputDigest }),
    ...(requireAccepted ? { accepted: true, grade: 'pass' } : {}),
  }
  const { claims, record: r } = await host.evidence(run, { expect, pin, signal })
  const inputs: GradePins = r.inputs
  let expires = Number(claims.exp) * 1000
  const project = host.project
  guard(
    r.project === project &&
      r.task === task &&
      r.requirement?.id === task &&
      inputs?.notes &&
      inputs.prerequisites &&
      r.suite &&
      r.suite_digest === suiteDigest &&
      r.artifact?.output != null &&
      r.artifact.outputs === undefined,
    'rubric_mismatch',
  )
  const [edition] = await host.readMany(
    [{ op: 'suite', input: { project, slug: r.suite, version: r.suite_revision } }],
    { signal },
  )
  guard(
    edition &&
      edition.project === project &&
      edition.slug === r.suite &&
      edition.version === r.suite_revision &&
      edition.digest === suiteDigest &&
      (await digestJson(edition.definition)) === suiteDigest &&
      r.inputs?.standard?.id === edition.id &&
      r.inputs.standard.digest === suiteDigest &&
      r.inputs.standard.version === r.suite_revision &&
      r.inputs.standard.slug === r.suite,
    'standard_changed',
  )
  const checks = edition.definition?.cases?.filter((c: Row) => c.grader?.kind === 'agent_core')
  guard(checks?.length === 1 && checks[0].must, 'rubric_missing')
  const {
    key,
    grader: { rubric },
  } = checks[0]
  validateRubric(rubric)
  const recorded = r.evidence?.filter((e: Row) => e.key === key && e.grader === 'agent_core')
  guard(
    recorded?.length === 1 && recorded[0].must && recorded[0].assessment?.packet_sha256,
    'rubric_unresolved',
  )
  const refs = rubricInputs(rubric, inputs)
  const sources = new Map<string, GradeSource>()
  const notes = refs.filter((x) => x.kind === 'note')
  if (notes.length) {
    const rows = await host.readMany(
      notes.map(({ id, version }) => ({ op: 'note', input: { id, version } })),
      { signal },
    )
    guard(rows.length === notes.length, 'inputs_changed')
    for (const [i, ref] of notes.entries()) {
      const row = rows[i]
      guard(
        row?.project === project &&
          row.id === ref.id &&
          row.version === ref.version &&
          row.digest === ref.digest &&
          (await digestJson({ title: row.title, body: row.body, source: row.source ?? null })) ===
            ref.digest,
        'inputs_changed',
      )
      sources.set(ref.source, rubricSource(ref, row!.body))
    }
  }
  const results = refs.filter((x) => x.kind === 'result')
  if (results.length) {
    const answers = await host.evidenceMany(
      results.map((p) => ({ run: p.run, expect: { task: p.id, current: true, accepted: true } })),
      { signal, pin },
    )
    guard(answers.length === results.length, 'inputs_changed')
    for (const [i, ref] of results.entries()) {
      const row = answers[i]!
      if (row.status === 'rejected') throw row.reason
      const { record, claims } = row.value
      guard(
        claims.run === ref.run &&
          claims.task === ref.id &&
          claims.current &&
          claims.accepted &&
          record.project === project &&
          record.artifact?.output != null &&
          record.artifact.outputs === undefined,
        'inputs_changed',
      )
      expires = Math.min(expires, Number(claims.exp) * 1000)
      sources.set(ref.source, rubricSource(ref, record.artifact.output))
    }
  }
  const packet = buildGradePacket(
    rubric,
    { task: r.requirement, run, output: r.artifact.output },
    refs.map((r) => sources.get(r.source)!),
  )
  const { assessment, result, detail } = reportGrade(
    packet,
    await corePin(packet),
    await corePin(packet.rubric),
  )
  guard(
    recorded[0].result === result &&
      recorded[0].detail === detail &&
      (await digestJson(assessment)) === (await digestJson(recorded[0].assessment)),
    'rubric_mismatch',
  )
  if (claims.accepted) guard(result === 'pass' && claims.grade === 'pass', 'rubric_mismatch')
  // Close the read with a second signed receipt so a change or decision
  // during multi-page input recovery cannot be presented as current.
  const { claims: last } = await host.evidence(run, {
    pin,
    signal,
    expect: {
      ...expect,
      record_digest: claims.record_digest,
      accepted: claims.accepted,
      decision: claims.decision,
      ...(claims.reproduction_digest !== undefined
        ? { reproduction_digest: claims.reproduction_digest }
        : {}),
    },
  })
  expires = Math.min(expires, Number(last.exp) * 1000)
  guard(expires > now() && !signal?.aborted, 'check_expired')
  const report = {
    run,
    task,
    assessment: assessment.verdict,
    score: assessment.score,
    threshold: rubric.threshold,
    checks: assessment.criteria.length,
    blocked: assessment.failed_gates,
    inputs: refs.length,
    packetDigest: assessment.packet_sha256,
    grade: last.grade,
    accepted: last.accepted,
    independent: last.independent,
    expires,
  }
  return { report, ...(includePacket ? { packet } : {}) }
}
