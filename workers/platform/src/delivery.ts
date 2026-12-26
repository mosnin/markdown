// A receipt from each client can be compared with the committed operation.
// Counts and costs below concern Poggle's ledger, never a provider invoice.
import { z } from 'zod'
import { reconcileEng01Evidence } from '../../../src/lib/evals/eng01-evidence'
import type { Grading } from '../../../src/lib/evals/graders'
import type { Context } from './context'
import { canonical, check, digest, id, parse, type Row } from './model'

const item = z.string().trim().min(1).max(192)
const recordId = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._~-]{0,119}$/)
const count = z.number().int().nonnegative().safe()
const record = z.strictObject({
  recordId,
  operation: item,
  subjectRevision: item,
  nativeRevision: item,
  grantVersion: count,
  ownerGeneration: item,
  receipt: item,
  effectId: item,
  chargeId: item,
})
const observation = record.partial().extend({
  recordId,
  surface: z.enum(['ui', 'api', 'mcp']),
  effectCount: count.optional(),
  seal: z.string().max(128).optional(),
  chargeCount: count.optional(),
  acknowledged: z.boolean().optional(),
})
const readings = z.array(observation).max(96)
const basis = z
  .array(record)
  .min(1)
  .max(16)
  .refine((items) => new Set(items.map((r) => r.recordId)).size === items.length)
export const clientEvidence = z.strictObject({ kind: z.literal('client_evidence'), expected: basis })
export type ClientEvidence = z.infer<typeof clientEvidence>

function compare(
  c: Context,
  project: string,
  expected: ClientEvidence['expected'],
  observed: z.infer<typeof readings>,
) {
  const due = 3 * expected.length
  const ids = new Set(expected.map((x) => x.recordId))
  // A fully evaluated contradiction still counts as graded. Incomplete rows
  // and repeats never inflate coverage.
  const completed = new Set(
    observed
      .filter(
        (x) =>
          ids.has(x.recordId) &&
          x.effectCount !== undefined &&
          x.chargeCount !== undefined &&
          Object.keys(record.shape).every((k) => Object.hasOwn(x, k)),
      )
      .map((x) => x.recordId + ':' + x.surface),
  )
  const result = reconcileEng01Evidence(expected, observed, { due, graded: completed.size })
  const secure = expected.some((r) => r.recordId.startsWith('run_') || r.operation === 'work.step.submit')
  if (secure) {
    for (const row of observed) {
      if (!ids.has(row.recordId)) continue
      if (!row.seal) {
        result.reasons.push(row.recordId + ':' + row.surface + ':missing readback seal')
        if (result.verdict === 'pass') result.verdict = 'hold'
      } else if (!c.observer?.verify(project, row)) {
        result.verdict = 'fail'
        result.reasons.push(row.recordId + ':' + row.surface + ':readback does not match its seal')
      }
    }
  }
  return { ...result, basis: secure ? 'poggle_readbacks' : 'supplied_observations' }
}

export function gradeClients(c: Context, project: string, g: ClientEvidence, value: unknown): Grading {
  const parsed = z.strictObject({ observations: readings }).safeParse(value)
  if (!parsed.success)
    return {
      result: 'neutral',
      detail: 'Supply a bounded observations array with UI, API and MCP readbacks.',
    }
  const result = compare(c, project, g.expected, parsed.data.observations)
  const { graded, due } = result.coverage
  const details = [...result.reasons, ...result.diagnostics].slice(0, 3).join(' · ')
  return {
    result: result.verdict === 'hold' ? 'neutral' : result.verdict,
    detail: `${result.basis === 'poggle_readbacks' ? 'Poggle readbacks' : 'Supplied client records'} · ${graded}/${due} graded. ${details || 'Every expected operation agrees.'}`,
  }
}

function inspect(c: Context, run: string) {
  const r = c.must('SELECT project,session,task,body,actor FROM runs WHERE id=?', run)
  c.projectFilter(r.project)
  const unavailable = (reason: string) => ({
    id: run,
    project: r.project,
    task: r.task,
    reason,
    complete: false,
    expected: null,
    observation: null,
  })
  if (!r.task || !r.session)
    return unavailable('Standalone verification has no submission or usage settlement.')
  const d = c.one(
    `SELECT d.*,s.tokens,s.cents,cp.kind,q.response,
    (SELECT count(*) FROM runs WHERE session=d.session) AS effects,
    e.tokens deltaTokens,e.cents deltaCents
    FROM deliveries d JOIN sessions s ON s.id=d.session AND s.actor=d.actor
    JOIN checkpoints cp ON cp.id=d.checkpoint AND cp.session=d.session AND cp.task=s.task
    JOIN requests q ON q.actor=d.actor AND q.key=d.request
    LEFT JOIN expenses e ON e.id=d.expense AND e.task=s.task AND e.project=s.project
    WHERE d.run=? AND d.session=? AND d.actor=? AND s.project=? AND s.task=?`,
    run,
    r.session,
    r.actor,
    r.project,
    r.task,
  )
  if (!d) return unavailable('No linked submission receipt is available for this record.')
  const result = JSON.parse(r.body),
    receipt = JSON.parse(d.response)
  check(
    d.kind === 'submit' &&
      receipt.session === d.session &&
      receipt.checkpoint === d.checkpoint &&
      receipt.run === run &&
      receipt.task === r.task &&
      result.run_id === run &&
      result.requirement?.assignment === d.session,
    409,
    'delivery_changed',
    'The receipt no longer matches the stored submission.',
  )
  const charge = d.expense && d.deltaTokens != null
  const reading = {
    recordId: run,
    operation: 'work.step.submit',
    subjectRevision: r.task + '@' + result.requirement.version,
    nativeRevision: digest(
      canonical({
        result,
        tokens: d.tokens,
        cents: d.cents,
        deltaTokens: d.deltaTokens,
        deltaCents: d.deltaCents,
      }),
    ),
    ownerGeneration: d.session,
    receipt: digest(canonical(receipt)),
    effectId: d.checkpoint,
    ...(d.grant_version != null ? { grantVersion: d.grant_version } : {}),
    ...(charge ? { chargeId: d.expense } : {}),
  }
  const expected = record.safeParse(reading)
  const observed = {
    ...reading,
    surface: c.actor.surface ?? (c.human ? 'ui' : 'api'),
    effectCount: d.effects,
    ...(d.expense ? { chargeCount: charge ? 1 : 0 } : {}),
    // A successful readback proves receipt availability, not that a client
    // received the original response. A collecting client may record that fact.
  }
  return {
    id: run,
    project: r.project,
    task: r.task,
    complete: expected.success && d.effects === 1,
    expected: expected.success ? expected.data : null,
    observation: { ...observed, seal: c.observer?.issue(r.project, observed) },
    reason: !charge
      ? 'Missing an explicit final usage report. No charge is inferred.'
      : d.grant_version == null
        ? 'The original membership revision is unavailable.'
        : d.effects !== 1
          ? 'The session has conflicting effects.'
          : null,
    usage: charge
      ? { tokens: d.tokens, cents: d.cents, deltaTokens: d.deltaTokens, deltaCents: d.deltaCents }
      : null,
  }
}
export function delivery(c: Context, input: unknown) {
  const a = parse(z.strictObject({ id }), input)
  return inspect(c, a.id)
}
export function reconcile(c: Context, input: unknown): Row {
  const a = parse(z.strictObject({ id, observations: readings }), input)
  const target = inspect(c, a.id)
  if (!target.complete || !target.expected)
    return {
      id: a.id,
      basis: 'supplied_observations',
      verdict: target.expected ? 'fail' : 'hold',
      reasons: [target.reason],
      diagnostics: [],
      coverage: { due: 3, graded: 0, ungraded: 3, coverageBasisPoints: 0 },
    }
  return { id: a.id, ...compare(c, target.project, [target.expected], a.observations) }
}
