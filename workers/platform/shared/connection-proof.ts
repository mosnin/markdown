import { importJWK, type JWK } from 'jose'
import { readSignedRecord, type SignedRecord } from './signed-record.ts'
import { digestJson, trustedSigningKey } from './attest.ts'
import {
  bindingFields,
  challengeMs,
  receiptMs,
  connectionType,
  connectionIssuer,
  connectionAudience,
  grantKinds,
  wires,
  releaseId,
  type ConnectionScope,
  type ConnectionRequest,
} from './connection.ts'
const permissions = new Set(['read', 'work', 'plan', 'verify', 'observe', 'propose', 'deliver', 'invoke'])
const pointer = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,127}$/
const noncePattern = /^[a-f0-9]{32}$/
function requireValue(ok: unknown): asserts ok {
  if (!ok) throw Error('The connection does not match this request or has expired.')
}
function valid(scope: ConnectionScope) {
  return (
    typeof scope.org === 'string' &&
    typeof scope.project === 'string' &&
    typeof scope.actor === 'string' &&
    pointer.test(scope.org) &&
    pointer.test(scope.project) &&
    /^agent:[\w-]{1,136}$/.test(scope.actor) &&
    typeof scope.version === 'string' &&
    releaseId.test(scope.version) &&
    grantKinds.includes(scope.via) &&
    wires.includes(scope.wire) &&
    (scope.wire === 'mcp' || scope.via === 'direct') &&
    Array.isArray(scope.permissions) &&
    scope.permissions.length <= permissions.size &&
    scope.permissions.includes('read') &&
    scope.permissions.every((p) => permissions.has(p)) &&
    new Set(scope.permissions).size === scope.permissions.length
  )
}
export async function connectionRequest(
  scope: ConnectionScope,
  now = Date.now(),
): Promise<ConnectionRequest> {
  requireValue(valid(scope) && Number.isSafeInteger(now) && now > 0)
  const nonce = crypto.randomUUID().replaceAll('-', '')
  const fields = bindingFields(scope, nonce, now)
  const { version, via, wire, permissions } = fields
  return {
    format: 'poggle.connection/1',
    nonce,
    at: now,
    version,
    via,
    wire,
    permissions,
    binding: await digestJson(fields),
  }
}
export async function checkRequest(request: ConnectionRequest, scope: ConnectionScope, now = Date.now()) {
  requireValue(request?.format === 'poggle.connection/1' && valid(scope) && Number.isSafeInteger(now))
  const { nonce, at, binding, permissions, version, via, wire } = request
  requireValue(
    Object.keys(request).sort().join(',') === 'at,binding,format,nonce,permissions,version,via,wire' &&
      typeof nonce === 'string' &&
      noncePattern.test(nonce) &&
      Number.isSafeInteger(at) &&
      at > 0 &&
      at <= now + 5000 &&
      now < at + challengeMs &&
      version === scope.version &&
      via === scope.via &&
      wire === scope.wire &&
      Array.isArray(permissions) &&
      JSON.stringify(permissions) === JSON.stringify([...scope.permissions].sort()) &&
      binding === (await digestJson(bindingFields(scope, nonce, at))),
  )
}

// The server signs only a digest of a freshly authorized, active grant.
// Never treat this receipt as proof of work, an access token or a reservation.
export async function verifyConnection(
  receipt: SignedRecord,
  key: JWK,
  pin: string,
  request: ConnectionRequest,
  scope: ConnectionScope,
  now = Date.now(),
) {
  await checkRequest(request, scope, now)
  requireValue(typeof pin === 'string' && /^[A-Za-z0-9_-]{43}$/.test(pin))
  const publicKey = await trustedSigningKey(key, pin)
  const record = await readSignedRecord(
    receipt,
    await importJWK(publicKey, 'ES256'),
    pin,
    connectionType,
    600,
  )
  const { issued, until } = record
  requireValue(
    Object.keys(record).sort().join(',') === 'audience,binding,issued,issuer,until' &&
      record.issuer === connectionIssuer &&
      record.audience === connectionAudience &&
      record.binding === request.binding &&
      Number.isSafeInteger(issued) &&
      Number.isSafeInteger(until) &&
      issued >= request.at - 5000 &&
      issued <= now + 5000 &&
      until > now &&
      until > issued &&
      until <= issued + receiptMs &&
      until <= request.at + challengeMs,
  )
  return { issued: issued as number, until: until as number }
}
