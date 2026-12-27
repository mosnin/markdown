// A readiness snapshot informs a human review. It is never a credential.
export type Probe = 'graph' | 'publish' | 'discovery'
export type GrantProof = 'blocked' | 'unchecked' | 'confirmed' | 'denied' | 'unavailable'
export interface AccessPlan {
  version: 1
  at: number
  registration: 'missing' | 'disabled' | 'invalid' | 'changed' | 'current'
  checks: Record<
    'origin' | 'redirects' | 'endpoint' | 'scopes' | 'delegation' | 'objects' | 'declarations',
    boolean
  >
  installation: 'missing' | 'inactive' | 'active'
  scopes: Record<'read' | 'write' | 'graph' | 'publish', boolean>
  govern: boolean
  consent: Record<'listed' | 'endpoint' | 'read' | 'write', boolean>
  tools: {
    digest: string
    expected: string[]
    aligned: string[]
    pending: number
    changes: number
    valid: boolean
  }
  counts: null | { direct: number; user: number; agent: number; witness: number }
  discovery: 'unsupported' | 'unchecked' | 'unpublished' | 'unavailable' | 'mismatch' | 'confirmed'
  services: {
    credentials: 'unconfigured' | 'configured' | 'mismatch'
    read: GrantProof
    publish: GrantProof
    operate: boolean
  }
}
export type Activation = AccessPlan & {
  local: { paused: boolean; allowAgents: boolean; project: string | null }
}
