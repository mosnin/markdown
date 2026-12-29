// A short-lived challenge describes a selected connection. It contains neither
// workspace nor actor identifiers. Both participants supply those separately.
export const connectionType = 'poggle-connection+jws'
export const connectionIssuer = 'https://poggle.admetos.si'
export const connectionAudience = 'urn:admetos:poggle:connection'
export const challengeMs = 300_000
export const receiptMs = 120_000
export const releaseId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
export const grantKinds = ['direct', 'agent', 'user'] as const
export const wires = ['api', 'mcp'] as const
export type ConnectionKind = (typeof grantKinds)[number]
export type ConnectionWire = (typeof wires)[number]
export type ConnectionScope = {
  org: string
  project: string
  actor: string
  version: string
  via: ConnectionKind
  wire: ConnectionWire
  permissions: string[]
}
export type ConnectionRequest = {
  format: 'poggle.connection/1'
  nonce: string
  at: number
  version: string
  via: ConnectionKind
  wire: ConnectionWire
  permissions: string[]
  binding: string
}
export function bindingFields(
  { org, project, actor, version, via, wire, permissions }: ConnectionScope,
  nonce: string,
  at: number,
) {
  return {
    purpose: connectionAudience,
    org,
    project,
    actor,
    version,
    via,
    wire,
    permissions: [...permissions].sort(),
    nonce,
    at,
  }
}
