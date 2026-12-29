import { effectRecordType, verificationRecordType, type SignedRecord } from '../shared/signed-record'
import { CompactSign, FlattenedSign, exportJWK, SignJWT, calculateJwkThumbprint } from 'jose'
import {
  collectionFormat,
  collectionIssuer,
  collectionAudience,
  collectionType,
  type Comparison,
} from '../shared/collection'
import { connectionType } from '../shared/connection'
import { resultType, type ResultPage } from '../shared/result-format'
import { canonical, digest, type Row } from './model'
import { capacityType, capacityIssuer, capacityAudience } from '../shared/capacity'
import type { Env } from './interfaces'

type StoredKey = { v: 1; iv: Uint8Array<ArrayBuffer>; wrapped: ArrayBuffer; publicBytes: ArrayBuffer }
const algorithm = { name: 'ECDSA', namedCurve: 'P-256' }
// Web Crypto keys are not serializable in workerd. Store the public key and
// only a wrapped PKCS#8 private key, bound to this object's identity. Import
// the signing key as non-extractable. No shared signing key across tenants.
export class ProofSigner {
  private current?: Promise<CryptoKeyPair>
  constructor(
    private ctx: DurableObjectState,
    private env: Env,
  ) {}
  private async initialize() {
    const wrappingKey = (material: string) => {
      const bytes = Uint8Array.from(atob(material), (s) => s.charCodeAt(0))
      if (bytes.length !== 32) throw new Error('Missing wrapping key')
      return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['wrapKey', 'unwrapKey'])
    }
    const kek = await wrappingKey(this.env.PROOF_WRAPPER)
    const additionalData = new TextEncoder().encode('poggle.proof.v1/' + this.ctx.id.toString())
    let stored = await this.ctx.storage.get<StoredKey>('proof-key-v1')
    if (!stored) {
      const pair = (await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify'])) as CryptoKeyPair
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const wrapped = await crypto.subtle.wrapKey('pkcs8', pair.privateKey, kek, {
        name: 'AES-GCM',
        iv,
        additionalData,
      })
      stored = { v: 1, iv, wrapped, publicBytes: await crypto.subtle.exportKey('spki', pair.publicKey) }
      await this.ctx.storage.put('proof-key-v1', stored)
    }
    const { iv, wrapped, publicBytes } = stored
    const unwrap = (key: CryptoKey, exportable: boolean) =>
      crypto.subtle.unwrapKey(
        'pkcs8',
        wrapped,
        key,
        { name: 'AES-GCM', iv, additionalData },
        algorithm,
        exportable,
        ['sign'],
      )
    const publicKey = await crypto.subtle.importKey('spki', publicBytes, algorithm, true, ['verify'])
    try {
      return { privateKey: await unwrap(kek, false), publicKey }
    } catch (e) {
      // A controlled two-key rotation must preserve the public fingerprint.
      if (!this.env.PROOF_WRAPPER_PREVIOUS) throw e
      const oldKey = await unwrap(await wrappingKey(this.env.PROOF_WRAPPER_PREVIOUS), true)
      const next = crypto.getRandomValues(new Uint8Array(12))
      const params = { name: 'AES-GCM', iv: next, additionalData }
      const bytes = await crypto.subtle.wrapKey('pkcs8', oldKey, kek, params)
      const privateKey = await crypto.subtle.unwrapKey('pkcs8', bytes, kek, params, algorithm, false, [
        'sign',
      ])
      await this.ctx.storage.put('proof-key-v1', { v: 1, iv: next, wrapped: bytes, publicBytes })
      return { privateKey, publicKey }
    }
  }
  private load() {
    // Serialize initial creation even if several calls request the first proof.
    if (!this.current)
      this.current = this.initialize().catch((e) => {
        this.current = undefined
        throw e
      })
    return this.current
  }
  // The public key is fixed for this object instance. Coalesce concurrent
  // exports without sharing a tenant key or caching a signed decision.
  private published?: ReturnType<ProofSigner['publish']>
  jwk() {
    return (this.published ??= this.publish().catch((error) => {
      this.published = undefined
      throw error
    }))
  }
  private async publish() {
    const key = await exportJWK((await this.load()).publicKey)
    return Object.freeze({
      kty: key.kty,
      crv: key.crv,
      x: key.x,
      y: key.y,
      kid: await calculateJwkThumbprint(key),
      use: 'sig',
      alg: 'ES256',
    })
  }
  // A signed historical record uses a separate media type and a fixed
  // audience. It never conveys fresh acceptance or authority to execute.
  private async document(data: Row, type: string, kid: string): Promise<SignedRecord> {
    const payload = canonical(data)
    const { protected: header, signature } = await new FlattenedSign(new TextEncoder().encode(payload))
      .setProtectedHeader({ typ: type, kid, alg: 'ES256', b64: false, crit: ['b64'] })
      .sign((await this.load()).privateKey)
    if (!header) throw Error('Missing protected header')
    return { protected: header, payload, signature }
  }
  async result(page: ResultPage, readable = false) {
    const key = await this.jwk()
    const signed = readable
      ? await this.document(page, resultType, key.kid)
      : await new CompactSign(new TextEncoder().encode(JSON.stringify(page)))
          .setProtectedHeader({ typ: resultType, alg: 'ES256', kid: key.kid })
          .sign((await this.load()).privateKey)
    return { page: signed, ...(page.first ? { key } : {}) }
  }
  // Sign the stored, admitted scenario only. A live estimate is unsigned.
  async capacity(record: Row, readable = false) {
    const key = await this.jwk()
    const claims = { issuer: capacityIssuer, audience: capacityAudience, digest: digest(canonical(record)) }
    const receipt = readable
      ? await this.document(claims, capacityType, key.kid)
      : await new CompactSign(new TextEncoder().encode(JSON.stringify(claims)))
          .setProtectedHeader({ typ: capacityType, alg: 'ES256', kid: key.kid })
          .sign((await this.load()).privateKey)
    return { receipt, key }
  }
  async collection(report: Comparison, release: string) {
    const key = await this.jwk()
    const data = { format: collectionFormat, release, report }
    const claims = {
      issuer: collectionIssuer,
      audience: collectionAudience,
      digest: digest(canonical(data)),
    }
    return { ...data, key, seal: await this.document(claims, collectionType, key.kid) }
  }
  async connection(record: Row) {
    const key = await this.jwk()
    const receipt = await this.document(record, connectionType, key.kid)
    return { key, receipt }
  }
  async attest(claims: Row, effect = false, readable = false) {
    const issued = Math.floor(claims.as_of / 1000)
    const key = await this.jwk()
    const issuer = 'https://poggle.admetos.si'
    const audience = effect ? 'urn:admetos:poggle:effect-check' : 'urn:admetos:verification'
    const subject = effect
      ? 'urn:admetos:poggle:effect_check:' + claims.observation
      : 'urn:admetos:poggle:run:' + claims.run
    if (readable) {
      const receipt = await this.document(
        { ...claims, iss: issuer, aud: audience, sub: subject, iat: issued, exp: issued + 300 },
        effect ? effectRecordType : verificationRecordType,
        key.kid,
      )
      return { receipt, expires: (issued + 300) * 1000 }
    }
    const receipt = await new SignJWT(claims)
      .setProtectedHeader({
        typ: effect ? 'poggle-effect+jwt' : 'poggle-proof+jwt',
        alg: 'ES256',
        kid: key.kid,
      })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(subject)
      .setIssuedAt(issued)
      .setExpirationTime(issued + 300)
      .sign((await this.load()).privateKey)
    return { receipt, expires: (issued + 300) * 1000 }
  }
}
