// Rebuild a historical schedule from a separately pinned workflow. Receipts
// describe a start decision only, never completion or live availability.
import { readSignedRecord } from './signed-record.ts'
import { compactVerify, importJWK } from 'jose'
import { trustedSigningKey, digestJson } from './attest.ts'
import { calendar, capacityType, capacityIssuer, capacityAudience } from './capacity.ts'
import { checkSchedule } from './calendar.ts'
type Row = Record<string, any>
export type ExpectedStart = {
  org: string
  project: string
  run: string
  digest: string
  stamp: string
  pin: string
}

export async function verifyCapacity(receipt: Row, workflow: Row, expected: ExpectedStart) {
  const { proof, ...record } = receipt
  const { pin, org, project, run, digest, stamp } = expected
  function confirm(test: unknown): asserts test {
    if (!test) throw Error('The launch does not match the expected schedule.')
  }
  confirm(typeof pin === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(pin) && !!proof?.receipt)
  const trusted = await trustedSigningKey(proof.key, pin)
  const signingKey = await importJWK(trusted, 'ES256')
  const read = async () => {
    if (typeof proof.receipt !== 'string')
      return readSignedRecord(proof.receipt, signingKey, pin, capacityType, 2048)
    confirm(proof.receipt.length <= 2048)
    const { payload, protectedHeader: h } = await compactVerify(proof.receipt, signingKey, {
      algorithms: ['ES256'],
    })
    confirm(h.typ === capacityType && h.kid === pin && h.alg === 'ES256' && Object.keys(h).length === 3)
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
  }
  const claims = await read()
  confirm(
    claims.issuer === capacityIssuer &&
      claims.audience === capacityAudience &&
      claims.digest === (await digestJson(record)),
  )
  const { historical, run: actual, started, validUntil, stamp: actualStamp, detail, ...summary } = record
  confirm(
    historical === true &&
      actual === run &&
      actualStamp === stamp &&
      summary.org === org &&
      summary.project === project &&
      summary.digest === digest &&
      summary.status === 'fits' &&
      summary.holds.length === 0 &&
      summary.at <= started &&
      started < validUntil,
  )
  confirm((await digestJson({ schema: 1, summary, detail })) === stamp)
  const { definition, pins } = workflow
  confirm(definition.trigger.kind === 'manual' && (await digestJson({ definition, pins })) === digest)
  const { scenario, policy, example } = detail
  confirm(
    (policy.humanReview || !pins.policy.humanReview) && (policy.reproduction || !pins.policy.reproduction),
  )
  const { model, first, attempts } = calendar(definition.steps, policy, scenario)
  confirm(
    (await digestJson({ model, first, attempts })) ===
      (await digestJson({ model: detail.model, first: summary.first, attempts: summary.attempts })),
  )
  const timing = checkSchedule(model, example.starts)
  confirm(
    timing &&
      !timing.late.length &&
      timing.finish === summary.finish &&
      (await digestJson(timing)) === (await digestJson(example.timing)),
  )
  return {
    status: 'historical',
    workflow: summary.id,
    revision: summary.revision,
    run,
    number: detail.generation.number,
    started,
    phases: model.phases.length,
    finish: timing.finish,
    withinMinutes: model.withinMinutes,
    stamp,
    digest,
  }
}
