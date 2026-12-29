import { importJWK, type JWK } from 'jose'
import { digestJson, trustedSigningKey } from './attest.ts'
import { readSignedRecord, type SignedRecord } from './signed-record.ts'
import { releaseId } from './connection.ts'
import {
  collectionAudience,
  collectionFormat,
  collectionIssuer,
  collectionType,
  interval,
  type Comparison,
} from './collection.ts'

type File = { format: string; release: string; report: Comparison; key: JWK; seal: SignedRecord }
type Expectation = { pin: string; minutes: number; end: number; release?: string }
function requireValue(ok: unknown): asserts ok {
  if (!ok) throw Error('The collection file does not match the approved key and period.')
}
// A historical statement about two stored receipt lists. No access token,
// source data or live workspace is needed to verify it. The expected period
// and workspace signing key must come from a separate trusted source.
export async function verifyCollection(file: File, expected: Expectation) {
  const { pin, end, minutes, release: version } = expected
  requireValue(
    typeof pin === 'string' &&
      /^[\w-]{43}$/.test(pin) &&
      Number.isSafeInteger(end) &&
      end > 0 &&
      end % interval === 0 &&
      [60, 360, 1440].includes(minutes),
  )
  requireValue(
    file &&
      Object.keys(file).sort().join(',') === 'format,key,release,report,seal' &&
      file.format === collectionFormat &&
      typeof file.release === 'string' &&
      releaseId.test(file.release) &&
      (version === undefined || version === file.release),
  )
  const { format, release, report, seal } = file
  const key = await trustedSigningKey(file.key, pin)
  const claims = await readSignedRecord(seal, await importJWK(key, 'ES256'), pin, collectionType, 512)
  requireValue(
    Object.keys(claims).sort().join(',') === 'audience,digest,issuer' &&
      claims.issuer === collectionIssuer &&
      claims.audience === collectionAudience &&
      claims.digest === (await digestJson({ format, release, report })),
  )
  requireValue(
    report?.schema === 'poggle.collection/1' &&
      report.end === end &&
      report.minutes === minutes &&
      report.since === end - minutes * interval &&
      Number.isSafeInteger(report.checked) &&
      report.checked >= end &&
      report.checked < end + 3 * interval,
  )
  const c = report.counts
  const pending = c.waiting + c.acknowledging + c.settling
  const review = c.missing + c.unpaired + c.different + c.duplicate + c.invalid
  const status = review ? 'review' : pending ? 'waiting' : c.matched ? 'matched' : 'empty'
  requireValue(
    Object.values(c).every((n) => Number.isSafeInteger(n) && n >= 0) &&
      review === report.discrepancies &&
      pending === report.outstanding &&
      c.matched + review + pending + c.unobserved === minutes &&
      report.status === status &&
      report.problems.length <= 12 &&
      report.omitted + report.problems.length === review + pending,
  )
  return {
    signature: 'verified',
    historical: true,
    release,
    end,
    minutes,
    checked: report.checked,
    status,
    matched: c.matched,
    pending,
    review,
    unobserved: c.unobserved,
  } as const
}
