// This media type describes a point-in-time observation. It cannot be
// presented as an OAuth grant, execution receipt or current attestation.
export const resultFormat = 'poggle.results/1'
export const resultType = 'poggle-result-page+jws'
export const resultIssuer = 'https://poggle.admetos.si'
export const resultAudience = 'urn:admetos:poggle:result-history'
export const deliveryPlanType = 'poggle.delivery-plan/1'
export const deliveryLimit = 512
export const pageLimit = 24
export const maxRecords = 8192
export const maxDeliveryReads = maxRecords + 1
export const minDeliveryReads = (count: number, width = pageLimit) =>
  2 + Math.ceil(Math.max(0, count - 1) / width)
export const byteLimit = 16 * 1024 * 1024
export type ResultLink = { task: string; version: number; run: string }
export interface ResultFact extends ResultLink {
  output: string
  record: string
  inputs: string
  requirement: string
  standard: string | null
  standardRevision: number | null
  grade: 'pass' | 'hold'
  basis: 'submitted_output' | 'manual_review'
  requiresReview: boolean
  decision: string | null
  reproduction: string | null
  needs: ResultLink[]
}
export type ResultPage = {
  format: typeof resultFormat
  issuer: typeof resultIssuer
  audience: typeof resultAudience
  org: string
  project: string
  cursor: number
  observed: number
  first: boolean
  included: boolean
  records: ResultFact[]
}
