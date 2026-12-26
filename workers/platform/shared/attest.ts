// Shared by the browser and the optional Node integration. Keys must be read
// via the authenticated Poggle origin or pinned separately, never from the JWT.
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
export async function checkAttestation(
  receipt: string,
  trustedKeys: JWK[],
  scope: { org: string; project: string; run: string; pin?: string },
  record?: RecordData,
  now = new Date(),
) {
  const header = decodeProtectedHeader(receipt)
  const key = trustedKeys.find((k) => k.kid === header.kid)
  if (
    !key ||
    key.use !== 'sig' ||
    key.alg !== 'ES256' ||
    key.kty !== 'EC' ||
    key.crv !== 'P-256' ||
    key.d ||
    !key.kid ||
    key.kid !== (await calculateJwkThumbprint(key)) ||
    (scope.pin && key.kid !== scope.pin)
  )
    throw new Error('The signing key does not match the trusted workspace key.')
  const { payload: p } = await jwtVerify(receipt, await importJWK(key, 'ES256'), {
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
