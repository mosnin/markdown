import {
  readSignedRecord,
  effectRecordType,
  verificationRecordType,
  type SignedRecord,
} from './signed-record.ts'
import { readerActor, readerContract, readerBudget } from './reading.ts'
// Shared by the browser and the optional Node integration. Keys must be read
// via the authenticated Poggle origin or pinned separately, never from the JWT.
import { builtinActor } from './builtin.ts'
import { calculateJwkThumbprint, decodeProtectedHeader, importJWK, jwtVerify, type JWK } from 'jose'
type RecordData = Record<string, any>
function canonical(data: unknown): string {
  if (Array.isArray(data)) return '[' + data.map(canonical).join(',') + ']'
  if (data !== null && typeof data === 'object')
    return (
      '{' +
      Object.keys(data)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical((data as RecordData)[k]))
        .join(',') +
      '}'
    )
  if (data === undefined || (typeof data === 'number' && !Number.isFinite(data)))
    throw new Error('Invalid record encoding.')
  return JSON.stringify(data)
}
export async function digestJson(value: unknown) {
  const bytes = new TextEncoder().encode(canonical(value))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, (x) => x.toString(16).padStart(2, '0')).join('')
}
async function signingKey(receipt: string | SignedRecord, trustedKeys: JWK[], pin?: string) {
  const header = decodeProtectedHeader(receipt)
  return trustedSigningKey(
    trustedKeys.find((k) => k.kid === header.kid),
    pin,
  )
}
export async function trustedSigningKey(key?: JWK, pin?: string) {
  if (
    !key ||
    key.use !== 'sig' ||
    key.alg !== 'ES256' ||
    key.kty !== 'EC' ||
    key.crv !== 'P-256' ||
    key.d ||
    !key.kid ||
    key.kid !== (await calculateJwkThumbprint(key)) ||
    (pin && key.kid !== pin)
  )
    throw new Error('The signing key does not match the trusted workspace key.')
  return { ...key, kid: key.kid }
}

// All live claims have the same identity, lifetime and record requirements.
// A team connection carries transparent evidence in a separate JWS media
// type. The direct JSON Web Token path keeps its original JOSE validation.
async function verifiedClaims(
  receipt: string | SignedRecord,
  key: JWK & { kid: string },
  options: {
    issuer: string
    audience: string
    subject: string
    typ: 'poggle-effect+jwt' | 'poggle-proof+jwt'
    algorithms: string[]
    maxTokenAge: number
    currentDate: Date
    requiredClaims: string[]
  },
) {
  const verifyKey = await importJWK(key, 'ES256')
  if (typeof receipt === 'string') return jwtVerify(receipt, verifyKey, options)
  const type = options.typ === 'poggle-effect+jwt' ? effectRecordType : verificationRecordType
  const payload = await readSignedRecord(receipt, verifyKey, key.kid, type)
  const now = Math.floor(options.currentDate.getTime() / 1000)
  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(payload.iat) ||
    !Number.isSafeInteger(payload.exp) ||
    now < payload.iat ||
    now >= payload.exp ||
    payload.exp !== payload.iat + options.maxTokenAge ||
    payload.nbf !== undefined ||
    payload.iss !== options.issuer ||
    payload.aud !== options.audience ||
    payload.sub !== options.subject ||
    !options.requiredClaims.every((k) => Object.hasOwn(payload, k))
  )
    throw Error('The evidence document is expired or belongs to another decision.')
  return { payload: payload as import('jose').JWTPayload }
}

// This receipt has its own type and audience. It binds the exact
// expectation, observation, original read time and status at issuance.
export async function checkEffectProof(
  response: RecordData,
  trustedKeys: JWK[],
  scope: {
    org: string
    project: string
    id: string
    rule: string
    digest: string
    pin?: string
    session?: string | null
  },
  now = new Date(),
) {
  const { record: r, definition: d, proof } = response
  const key = await signingKey(proof.receipt, trustedKeys, scope.pin)
  const { payload: p } = await verifiedClaims(proof.receipt, key, {
    algorithms: ['ES256'],
    issuer: 'https://poggle.admetos.si',
    audience: 'urn:admetos:poggle:effect-check',
    subject: 'urn:admetos:poggle:effect_check:' + scope.id,
    typ: 'poggle-effect+jwt',
    maxTokenAge: 300,
    currentDate: now,
    requiredClaims: [
      'iat',
      'exp',
      'org',
      'project',
      'rule',
      'definition',
      'observation',
      'digest',
      'as_of',
      'observed',
      'until',
      'result',
      'current',
    ],
  })
  if (
    !scope.org ||
    !scope.project ||
    !scope.id ||
    !scope.rule ||
    !scope.digest ||
    r.v !== 1 ||
    p.org !== scope.org ||
    p.project !== scope.project ||
    r.org !== p.org ||
    r.project !== p.project ||
    d.project !== p.project ||
    p.observation !== scope.id ||
    r.id !== scope.id ||
    d.id !== scope.rule ||
    r.rule !== d.id ||
    p.rule !== d.id ||
    p.definition !== scope.digest ||
    p.definition !== r.definition ||
    (await digestJson(d)) !== p.definition ||
    (await digestJson(r)) !== p.digest ||
    d.source !== r.source ||
    p.observed !== r.at ||
    p.until !== r.until ||
    (scope.session !== undefined && scope.session !== r.session) ||
    !Number.isSafeInteger(r.at) ||
    !Number.isSafeInteger(r.until) ||
    !Number.isSafeInteger(r.recorded) ||
    r.at < d.created ||
    r.at > r.recorded ||
    r.recorded > Number(p.as_of) ||
    r.until !== r.at + d.ttl * 1000 ||
    !Number.isSafeInteger(p.as_of) ||
    !p.iat ||
    p.iat !== Math.floor(Number(p.as_of) / 1000) ||
    p.exp !== p.iat + 300 ||
    p.result !== r.result ||
    typeof p.current !== 'boolean' ||
    !['verified', 'refuted', 'unknown'].includes(r.result) ||
    (p.current && (r.result !== 'verified' || Number(p.as_of) >= r.until)) ||
    r.verdict !== (r.result === 'verified' ? 'pass' : r.result === 'refuted' ? 'fail' : 'hold')
  )
    throw Error('The receipt does not match the approved effect and its observation.')
  return {
    id: r.id,
    rule: d.id,
    digest: r.definition,
    recordDigest: p.digest,
    project: r.project,
    session: r.session,
    task: r.task,
    source: r.source,
    at: r.at,
    result: r.result,
    current: p.current && r.until > now.getTime(),
    asOf: p.as_of,
    expires: Math.min(r.until, p.exp * 1000),
    key: key.kid,
  }
}
export async function checkAttestation(
  receipt: string | SignedRecord,
  trustedKeys: JWK[],
  scope: { org: string; project: string; run: string; pin?: string },
  record?: RecordData,
  now = new Date(),
) {
  const key = await signingKey(receipt, trustedKeys, scope.pin)
  const { payload: p } = await verifiedClaims(receipt, key, {
    algorithms: ['ES256'],
    issuer: 'https://poggle.admetos.si',
    audience: 'urn:admetos:verification',
    subject: 'urn:admetos:poggle:run:' + scope.run,
    typ: 'poggle-proof+jwt',
    maxTokenAge: 300,
    currentDate: now,
    requiredClaims: [
      'iat',
      'exp',
      'run',
      'org',
      'project',
      'as_of',
      'record_digest',
      'output_digest',
      'grade',
      'current',
      'accepted',
      'independent',
    ],
  })
  if (
    !scope.org ||
    !scope.project ||
    p.org !== scope.org ||
    p.project !== scope.project ||
    p.run !== scope.run
  )
    throw new Error('The receipt belongs to different work.')
  if (
    !p.iat ||
    !p.exp ||
    p.exp !== p.iat + 300 ||
    !Number.isSafeInteger(p.as_of) ||
    Math.floor(Number(p.as_of) / 1000) !== p.iat
  )
    throw new Error('The receipt has an invalid time window.')
  if (
    !['accepted', 'current', 'independent'].every((k) => typeof p[k] === 'boolean') ||
    (p.accepted && (!p.current || !p.task)) ||
    (p.reproduction_required !== undefined &&
      (p.reproduction_required !== true || typeof p.reproduced !== 'boolean')) ||
    (p.accepted && p.reproduction_required && !p.reproduced) ||
    (p.reproduced && (!p.reproduction_required || !p.reproduction_digest || !p.task)) ||
    (p.independent && (!p.accepted || p.decision !== 'accept')) ||
    !['pass', 'hold', 'fail'].includes(String(p.grade))
  )
    throw new Error('Invalid verification state.')
  if (record) {
    const {
      project,
      task,
      session,
      author,
      artifact,
      review,
      reproduction,
      decision_digest,
      record_digest,
      accepted,
      current,
      latest_suite_revision,
      ...body
    } = record
    const matches =
      project === p.project &&
      !!body.requirement?.reproduction === !!p.reproduction_required &&
      (!reproduction || (reproduction.run === p.run && p.reproduction_required)) &&
      (reproduction ? await digestJson(reproduction) : null) === (p.reproduction_digest ?? null) &&
      !!(
        reproduction?.outcome === 'matched' &&
        reproduction.observed === p.output_digest &&
        reproduction.input_digest === p.inputs_digest
      ) === !!p.reproduced &&
      task === p.task &&
      (p.agent === undefined || author === p.agent) &&
      (p.assignment === undefined || session === p.assignment) &&
      (p.latest_suite_revision === undefined || latest_suite_revision === p.latest_suite_revision) &&
      (!body.requirement ||
        (body.requirement.id === task &&
          body.requirement.agent === author &&
          body.requirement.assignment === session &&
          (await digestJson(body.requirement)) === p.requirement_digest)) &&
      body.run_id === p.run &&
      record_digest === p.record_digest &&
      (await digestJson(body)) === p.record_digest &&
      body.output_digest === p.output_digest &&
      (!task || (!!artifact && (await digestJson(artifact)) === p.output_digest)) &&
      body.subject_urn === p.source &&
      body.subject_revision === p.revision &&
      decision_digest === p.decision_digest &&
      (review ? await digestJson(review) : null) === p.decision_digest &&
      body.verdict === p.grade &&
      body.basis === p.basis &&
      body.suite === p.suite &&
      body.suite_revision === p.suite_revision &&
      body.suite_digest === p.suite_digest &&
      (body.requirement_digest ?? null) === p.requirement_digest &&
      (body.inputs ? await digestJson(body.inputs) : null) === p.inputs_digest &&
      accepted === p.accepted &&
      current === p.current &&
      (review?.decision ?? null) === p.decision
    if (!matches)
      throw new Error('The displayed record or decision changed. Refresh before verifying again.')
  }
  return p
}

type Check = (condition: any, code: string) => void
const requireValid: Check = (condition, code) => {
  if (!condition) throw new Error(code)
}
// Derive each assignment from the human-approved, canonical revision. A
// matching identifier or step count alone does not establish this binding.
export async function reviewWorkflowPlan(
  run: RecordData,
  version: RecordData,
  guard: Check = requireValid,
) {
  const { definition: d, pins } = version
  guard(
    version.id === run.workflow &&
      version.selected === run.revision &&
      version.project === run.project &&
      version.digest === run.digest &&
      d &&
      pins &&
      (await digestJson({ definition: d, pins })) === run.digest &&
      d.steps.length === run.total &&
      run.number >= 1 &&
      run.number <= d.limit &&
      (d.trigger.kind === 'accepted') === !!(run.origin_task && run.origin_run),
    'workflow_revision_mismatch',
  )
  if (d.steps.some((s: RecordData) => s.reader)) {
    guard(
      pins.reader &&
        pins.reader.model === readerContract.model &&
        Number.isSafeInteger(pins.reader.generation) &&
        pins.reader.generation >= 1 &&
        pins.reader.terms === (await digestJson(readerContract)),
      'reader_terms_changed',
    )
  }
  const expand = (s: string) =>
    s
      .replaceAll('{{date}}', new Date(run.nominal).toISOString().slice(0, 10))
      .replaceAll('{{run}}', String(run.number))
      .replaceAll('{{input}}', () => run.input)
      .trim()
  const byId = new Map<string, RecordData>(),
    byRef = new Map<string, string>()
  for (const [i, t] of run.items.entries()) {
    const s = d.steps[i]
    guard(
      t.position === i &&
        t.step === s.ref &&
        t.title === expand(s.title) &&
        !byId.has(t.id) &&
        canonical(t.requires) === canonical(s.requires),
      'workflow_step_mismatch',
    )
    const dependencies = s.requires.length
      ? s.requires.map((ref: string) => byRef.get(ref))
      : run.origin_task
        ? [run.origin_task]
        : []
    guard(dependencies.every(Boolean), 'workflow_dependency_mismatch')
    const notes = pins.notes
      .filter((v: RecordData) => s.notes.includes(v.id))
      .map((x: RecordData) => [x.id, x.version, x.digest])
    const suite = s.suite ? pins.suites.find((v: RecordData) => v.slug === s.suite) : null
    guard((!s.suite || suite) && s.notes.length === notes.length, 'workflow_input_mismatch')
    byId.set(t.id, { s, dependencies: dependencies.sort(), notes, suite })
    byRef.set(s.ref, t.id)
  }
  return (task: string, job: RecordData) => {
    const slot = byId.get(task)
    guard(slot, 'workflow_task_mismatch')
    const { s, dependencies, notes, suite } = slot!
    const standard = job.standard
    guard(
      (s.reader
        ? !s.builtin &&
          s.review &&
          !s.reproduce &&
          s.attempts === 1 &&
          s.tokens === readerBudget.tokens &&
          s.cents === readerBudget.cents &&
          job.agent === readerActor &&
          job.reading &&
          job.review &&
          !job.reproduce &&
          job.reading.workflow === run.digest &&
          job.reading.model === pins.reader.model &&
          job.reading.terms === pins.reader.terms &&
          canonical(job.reading.rule) === canonical(s.reader)
        : !job.reading && job.agent !== readerActor) &&
        (s.builtin
          ? job.agent === builtinActor &&
            job.processor &&
            canonical(job.processor.rule) === canonical(s.builtin)
          : !job.processor && job.agent !== builtinActor) &&
        job.title === expand(s.title) &&
        job.brief === expand(s.brief) &&
        job.acceptance === s.acceptance &&
        job.source === (s.source ?? null) &&
        (!(s.review || pins.policy.humanReview) || job.review) &&
        (!(s.reproduce || pins.policy.reproduction) || job.reproduce) &&
        (!job.limits || (s.tokens === job.limits.tokens && s.cents === job.limits.cents)) &&
        canonical([...new Set(s.resources)].sort()) === canonical(job.resources ?? []) &&
        canonical(dependencies) === canonical(job.prerequisites.map((p: any[]) => p[0]).sort()) &&
        canonical(notes) === canonical(job.notes) &&
        (suite
          ? standard &&
            standard.slug === suite.slug &&
            standard.version === suite.version &&
            standard.digest === suite.digest
          : !standard),
      'workflow_assignment_mismatch',
    )
  }
}
// The host supplies a transport and checks each attestation. Match each
// signed requirement to the precise run and to its accepted input graph.
// Refetch once to detect invalidation while a large run is being checked.
export async function checkWorkflowGraph(
  {
    id,
    project,
    digest,
    requireChecks = false,
  }: { id: string; project: string; digest?: string; requireChecks?: boolean },
  load: () => Promise<RecordData>,
  evidence: (rows: RecordData[]) => Promise<PromiseSettledResult<RecordData>[]>,
  revision: (run: RecordData) => Promise<RecordData>,
  guard: Check = requireValid,
  recalculate?: (
    records: { record: RecordData; claims: RecordData }[],
    run: RecordData,
  ) => Promise<number | { replayed: number; readings: number; citations: number }>,
) {
  const verified: { record: RecordData; claims: RecordData }[] = []
  const run = await load()
  guard(
    run.id === id &&
      run.project === project &&
      run.state === 'complete' &&
      run.total > 0 &&
      run.total <= 48 &&
      run.total === run.accepted &&
      !run.next &&
      run.items.length === run.total &&
      (!digest || digest === run.digest),
    'workflow_unconfirmed',
  )
  const inspect = await reviewWorkflowPlan(run, await revision(run), guard)
  const results: RecordData[] = [],
    graph = new Map<string, string>(),
    seen = new Set<string>()
  for (let i = 0; i < run.items.length; i += 16) {
    const batch = run.items.slice(i, i + 16)
    const records = await evidence(batch)
    guard(records.length === batch.length, 'workflow_mismatch')
    for (const [j, r] of records.entries()) {
      if (r.status !== 'fulfilled') throw r.reason
      const t = batch[j],
        { record, claims, receipt, expires, fingerprint } = r.value
      const w = record.requirement?.workflow
      guard(
        w &&
          w.instance === run.id &&
          w.workflow === run.workflow &&
          w.digest === run.digest &&
          w.total === run.total &&
          w.revision === run.revision &&
          w.step === t.step &&
          w.occurrence === run.occurrence &&
          w.number === run.number &&
          w.position === i + j &&
          t.position === i + j &&
          w.origin === run.origin_run &&
          t.state === 'accepted' &&
          !graph.has(t.step) &&
          claims.run === t.result &&
          claims.task === t.id &&
          claims.accepted &&
          claims.current &&
          !seen.has(t.id) &&
          claims.project === project,
        'workflow_mismatch',
      )
      inspect(t.id, {
        ...record.requirement,
        reproduce: record.requirement.reproduction,
        resources: record.inputs.resources,
        standard: record.inputs.standard,
        notes: record.inputs.notes.map((n: RecordData) => [n.id, n.version, n.digest]),
        prerequisites: record.inputs.prerequisites.map((v: RecordData) => [v.id, v.result]),
      })
      const prior = record.inputs.prerequisites.map((p: RecordData) => p.result).sort()
      const needed = (
        t.requires.length
          ? t.requires.map((k: string) => graph.get(k))
          : run.origin_run
            ? [run.origin_run]
            : []
      ).sort()
      guard(needed.every(Boolean) && JSON.stringify(prior) === JSON.stringify(needed), 'workflow_mismatch')
      if (record.requirement.review || claims.basis === 'manual_review')
        guard(claims.independent, 'review_missing')
      if (requireChecks || claims.basis !== 'manual_review')
        guard(claims.grade === 'pass' && claims.basis === 'submitted_output', 'verification_missing')
      graph.set(t.step, t.result)
      seen.add(t.id)
      if (recalculate) verified.push({ record, claims })
      results.push({
        step: t.step,
        task: t.id,
        run: t.result,
        output: claims.output_digest,
        grade: claims.grade,
        basis: claims.basis,
        independent: claims.independent,
        receipt,
        expires: Math.min(Number(claims.exp) * 1000, expires),
        fingerprint,
      })
    }
  }
  const replayed = recalculate ? await recalculate(verified, run) : undefined
  const end = await load()
  guard(
    end.id === run.id &&
      end.project === project &&
      end.revision === run.revision &&
      end.workflow === run.workflow &&
      end.state === 'complete' &&
      end.digest === run.digest &&
      end.items.length === results.length &&
      end.accepted === results.length &&
      !end.next &&
      end.items.every(
        (x: RecordData, i: number) =>
          x.id === results[i].task && x.result === results[i].run && x.state === 'accepted',
      ),
    'workflow_changed',
  )
  const expires = Math.min(...results.map((r) => r.expires))
  guard(Number.isFinite(expires) && expires > Date.now(), 'workflow_proof_expired')
  return {
    id,
    workflow: run.workflow,
    revision: run.revision,
    number: run.number,
    occurrence: run.occurrence,
    digest: run.digest,
    accepted: run.total,
    ...(typeof replayed === 'number' ? { replayed } : (replayed ?? {})),
    checked: results.filter((r) => r.basis === 'submitted_output').length,
    independent: results.filter((r) => r.independent).length,
    expires,
    results,
  }
}
