import { z } from 'zod'
import type { Context } from './context'
import { canonical, check, digest, id, parse } from './model'
import {
  bindingFields,
  challengeMs,
  connectionIssuer,
  connectionAudience,
  releaseId,
  receiptMs,
} from '../shared/connection'
const request = z.strictObject({
  project: id,
  nonce: z.string().regex(/^[a-f0-9]{32}$/),
  at: z.number().int().positive().safe(),
  binding: z.string().regex(/^[a-f0-9]{64}$/),
})
// No workspace data is read beyond project state and policy. All identity,
// permissions, transport and release fields are supplied by the trusted edge.
export function connectionProof(c: Context, input: unknown) {
  const { at, nonce, project, binding } = parse(request, input)
  const { actor, org, surface: wire, permissions, subject, release: version } = c.actor
  check(
    c.actor.kind === 'agent' &&
      !c.actor.browser &&
      c.actor.project === project &&
      (wire === 'api' || wire === 'mcp'),
    403,
    'runner_required',
    'Use the selected project connection.',
  )
  check(version && releaseId.test(version), 503, 'release_unknown', 'The active release is unavailable.')
  check(!c.policy.pause && c.policy.allowAgents, 409, 'agents_paused', 'Agent work is paused.')
  c.project(project, true)
  const issued = c.now
  const until = Math.min(issued + receiptMs, c.actor.expires, at + challengeMs)
  check(
    at <= issued + 5000 && Number.isSafeInteger(until) && until > issued,
    409,
    'check_expired',
    'Request a new connection check.',
  )
  const via = !subject
    ? 'direct'
    : subject.startsWith('agent:')
      ? 'agent'
      : subject.startsWith('user:')
        ? 'user'
        : null
  check(
    via && (via === 'direct' || wire === 'mcp'),
    403,
    'connection_changed',
    'Use the selected connection.',
  )
  const observed = digest(
    canonical(bindingFields({ org, project, actor, version, via, wire, permissions }, nonce, at)),
  )
  check(
    binding === observed,
    409,
    'connection_changed',
    'The active grant or release differs. Request a new check.',
  )
  return { issuer: connectionIssuer, audience: connectionAudience, binding: observed, issued, until }
}
