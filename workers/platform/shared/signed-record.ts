import { flattenedVerify } from 'jose'

// RFC 7515 flattened JSON, RFC 7797 unencoded payload. These are readable
// Poggle evidence documents, never bearer credentials. Keep the actual
// evidence visible to the Admetos gateway and reject any transformed page.
export type SignedRecord = { protected: string; payload: string; signature: string }
export const verificationRecordType = 'poggle-verification+jws'
export const effectRecordType = 'poggle-observation+jws'
export async function readSignedRecord(
  signed: SignedRecord,
  key: CryptoKey | Uint8Array,
  pin: string,
  type: string,
  limit = 16384,
) {
  const invalid = () => Error('The signed document could not be verified.')
  if (
    !signed ||
    typeof signed !== 'object' ||
    Object.keys(signed).sort().join(',') !== 'payload,protected,signature' ||
    typeof signed.protected !== 'string' ||
    signed.protected.length > 512 ||
    typeof signed.payload !== 'string' ||
    signed.payload.length > limit ||
    typeof signed.signature !== 'string' ||
    signed.signature.length > 128
  )
    throw invalid()
  const { protectedHeader: h, payload } = await flattenedVerify(signed, key, { algorithms: ['ES256'] })
  if (
    !h ||
    h.typ !== type ||
    h.kid !== pin ||
    h.alg !== 'ES256' ||
    h.b64 !== false ||
    h.crit?.length !== 1 ||
    h.crit[0] !== 'b64' ||
    Object.keys(h).length !== 5 ||
    payload.byteLength > limit
  )
    throw invalid()
  const document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
  if (!document || typeof document !== 'object' || Array.isArray(document)) throw invalid()
  return document
}
