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
export function serviceReview(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
    ? 'https://admetos.si/operator/apps?product=poggle&pin=' + value
    : null
}

export type Activation = AccessPlan & {
  manifestPin?: string
  local: { paused: boolean; allowAgents: boolean; project: string | null }
}

// Use the existing login allowlist. Carry only an enumerated settings tab
// and a project pointer. Never carry an authorization result across sign-in.
export const accessPaths = ['agent', 'user', 'direct', 'graph', 'publish'] as const
export function serviceReturn(path?: string | null, project?: string | null) {
  const tab = accessPaths.find((item) => item === path) ?? 'agent'
  const params = new URLSearchParams({ tab })
  if (project) params.set('root', /^prj_[a-f0-9]{32}$/.test(project) ? project : 'unavailable')
  return '/app/settings/activation?' + params
}
