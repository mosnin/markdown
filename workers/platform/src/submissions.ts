import { check, keyPattern, type Principal, type Row } from './model'
import type { Outcome, SubmissionBatch } from './interfaces'

export function supportsReports(actor: Principal) {
  return (
    actor.kind === 'agent' &&
    actor.role === 'agent' &&
    actor.surface === 'api' &&
    !actor.subject &&
    !actor.browser &&
    !!actor.project &&
    actor.permissions.includes('read') &&
    actor.permissions.includes('work') &&
    !actor.permissions.includes('witness')
  )
}

// This is a direct project API call. The MCP report tool continues to mean
// one write, with its own decision and separately authorized evidence read.
export function validateSubmissions(
  actor: Principal,
  items: unknown,
  pinned: boolean,
): asserts items is Row[] {
  check(
    supportsReports(actor),
    403,
    'scope_required',
    'Use a direct project grant with read and work permissions.',
  )
  check(pinned, 409, 'scope_changed', 'Pin the workspace, project and actor before submitting.')
  check(
    Array.isArray(items) && items.length > 0 && items.length <= 16,
    400,
    'batch_size',
    'Provide one to sixteen reports.',
  )
  const keys = new Set<string>()
  const sessions = new Set<string>()
  for (const item of items) {
    check(
      item?.op === 'work.step' &&
        typeof item.key === 'string' &&
        keyPattern.test(item.key) &&
        typeof item.input?.session === 'string' &&
        typeof item.input?.task === 'string' &&
        ['submit', 'block', 'handoff'].includes(item.input.action),
      400,
      'invalid_report',
      'Use one keyed final report per assignment.',
    )
    check(
      !keys.has(item.key) && !sessions.has(item.input.session),
      400,
      'duplicate_report',
      'Use a distinct key and assignment for each report.',
    )
    keys.add(item.key)
    sessions.add(item.input.session)
  }
}

// Called inside one Workspace RPC. Preserve independent transactions, immutable
// receipts and per-item errors. Read only server-returned run IDs after the
// writes. A retried write gets a fresh observation of the original run.
export async function submitAndObserve(
  items: unknown[],
  run: (items: unknown[]) => Promise<Outcome[]>,
): Promise<SubmissionBatch> {
  const results = await run(items)
  const evidence: (Outcome | null)[] = results.map(() => null)
  const ids: string[] = [],
    slots: number[] = []
  for (const [index, row] of results.entries()) {
    if ('error' in row || !row.data.run) continue
    ids.push(row.data.run)
    slots.push(index)
  }
  if (!ids.length) return { results, evidence, signing: null }
  // Use the regular engine read path, including grant expiry, policy, project
  // filtering, revocation, later decisions and the existing workspace signer.
  const reads = await run([
    ...ids.map((id) => ({ op: 'attestation', input: { id } })),
    { op: 'proof.key', input: {} },
  ])
  for (const [i, slot] of slots.entries()) {
    const row = reads[i]!
    if ('error' in row) {
      evidence[slot] = row
      continue
    }
    // The host has the exact artifact bytes it sent. It will reinsert them
    // and validate their digest and the complete record before any credit.
    const { artifact: _artifact, ...record } = row.data.record
    evidence[slot] = { ...row, data: { record, proof: row.data.proof } }
  }
  return { results, evidence, signing: reads[ids.length]! }
}
