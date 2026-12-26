// The graph answers here come from the same authorized SQL snapshot as the
// decision. No user-provided card, URL or credential participates in the read.
import { z } from 'zod'
import {
  judgeBelief,
  countResults,
  driftStatus,
  type Belief,
  type DriftJudgement,
} from '../../../src/lib/ledger/judge'
import type { GraphAnswer } from '../../../src/lib/graph/types'
import { object } from './objects'
import type { Context } from './context'
import { canonical, check, digest, id, parse, Problem, urn } from './model'

const iso = (ms: number) => new Date(ms).toISOString()
export const observedInput = z.strictObject({
  urn,
  revision: z.string().min(1).max(192),
  status: z.string().min(1).max(64),
  observedAt: z.number().int().min(0).max(253402300799999),
})
export type Pin = z.infer<typeof observedInput>

export function signal(c: Context, project: string, item: Pin, decidedAt = c.now) {
  check(
    item.observedAt <= decidedAt && decidedAt <= c.now,
    400,
    'invalid_interval',
    'Order the observation before the decision and use past times.',
  )
  const expected = { revision: item.revision, status: item.status }
  const belief: Belief = {
    kind: 'tool_result',
    ref: item.urn,
    urn: item.urn,
    hash: digest(canonical(expected)),
    excerpt: '',
    facts: expected,
    observed_at: iso(item.observedAt),
  }
  let answer: GraphAnswer = { kind: 'unavailable', reason: 'No authorized record from this owner' }
  let observed: Pin | null = null
  if (item.urn.startsWith('urn:admetos:poggle:')) {
    try {
      const r = object(c, { urn: item.urn })
      if (r.project === project) {
        observed = { urn: r.subject, revision: r.revision, status: r.status, observedAt: r.changed }
        answer = {
          kind: 'found',
          node: {
            id: r.subject,
            urns: [r.subject],
            recent: [],
            records: [
              {
                urn: r.subject,
                kind: item.urn.split(':')[3]!,
                app: 'poggle',
                time: iso(r.changed),
                card: { revision: r.revision, status: r.status },
              },
            ],
          },
        }
      }
    } catch (e) {
      if (!(e instanceof Problem && e.status === 404)) throw e
    }
  }
  const judgement: DriftJudgement = judgeBelief(belief, answer, iso(decidedAt))
  return { pin: item, observed, ...judgement }
}
export function assumptions(c: Context, body: unknown) {
  const a = parse(
    z.strictObject({
      project: id.optional(),
      decidedAt: z.number().int().nonnegative().safe().optional(),
      items: z.array(observedInput).min(1).max(24),
    }),
    body,
  )
  const p = c.projectFilter(a.project)
  check(p, 400, 'project_required', 'Select one project.')
  c.project(p)
  const items = a.items.map((n) => signal(c, p, n, a.decidedAt))
  const counts = countResults(items.map((r) => r.result))
  return {
    project: p,
    decidedAt: a.decidedAt ?? c.now,
    asOf: c.now,
    items,
    counts,
    status: driftStatus(counts),
  }
}
