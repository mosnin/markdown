import { z } from 'zod'
import { canonical, check, digest, id, parse, type Row } from './model'
import type { Context } from './context'
import { graphCursor } from './work-graph'
import {
  pageLimit,
  resultFormat,
  resultIssuer,
  resultAudience,
  type ResultPage,
  type ResultFact,
} from '../shared/result-format'

const inputSchema = z.strictObject({
  project: id,
  runs: z.array(id).min(1).max(pageLimit),
  at: z.number().int().nonnegative().safe().optional(),
  includeOutput: z.boolean().default(false),
})
// Build a page synchronously inside the authorized project read. Never sign a
// digest, link, approval, time or reviewer assertion provided by a caller.
export function resultPage(c: Context, input: unknown, evidence: (run: string) => Row) {
  const { project, runs, at, includeOutput } = parse(inputSchema, input)
  const first = at === undefined
  check(
    new Set(runs).size === runs.length && (first ? runs.length === 1 : !includeOutput),
    400,
    'invalid_page',
    'Start with one accepted result. Read dependencies at the same project cursor.',
  )
  const cursor = graphCursor(c, project, at)
  const goal = c.project(project).goal
  let artifact: unknown
  const records = runs.map((run): ResultFact => {
    const { claims: p, record: r } = evidence(run)
    check(p.project === project, 404, 'not_found', 'Result not found in this project.')
    check(
      p.task && p.current && p.accepted && p.requirement_digest && p.inputs_digest,
      409,
      'work_unconfirmed',
      'Every result must be current and accepted.',
    )
    const head = c.task(p.task)
    const spec = r.requirement
    const inputs = c.inputs(head)
    check(
      head.project === project &&
        head.result === run &&
        inputs.ready &&
        inputs.digest === p.inputs_digest &&
        spec?.id === head.id &&
        spec.project_goal === goal &&
        spec.title === head.title &&
        spec.brief === head.brief &&
        spec.acceptance === head.acceptance &&
        spec.source === head.source,
      409,
      'snapshot_changed',
      'The work or its inputs changed. Review the current result.',
    )
    check(
      p.basis === 'submitted_output'
        ? p.grade === 'pass' && p.suite_digest && p.suite_revision
        : p.basis === 'manual_review' && p.grade !== 'fail' && p.independent,
      409,
      'verification_missing',
      'A result needs a passing standard or an independent review.',
    )
    check(
      (!spec.review || p.independent) && (!spec.reproduction || p.reproduced),
      409,
      'review_missing',
      'Confirm review and reproduction before exporting.',
    )
    check(
      p.run === run &&
        p.org === c.actor.org &&
        r.artifact &&
        digest(canonical(r.artifact)) === p.output_digest &&
        digest(canonical(spec)) === p.requirement_digest &&
        (!spec.reproduction || r.reproduction?.input_digest === p.inputs_digest) &&
        (p.basis !== 'submitted_output' || inputs.pinned.standard?.digest === p.suite_digest),
      409,
      'evidence_mismatch',
      'The saved result does not match the evidence.',
    )
    if (includeOutput) artifact = r.artifact
    return {
      task: p.task,
      run,
      version: head.version,
      output: p.output_digest,
      record: p.record_digest,
      inputs: p.inputs_digest,
      requirement: p.requirement_digest,
      standard: p.suite_digest,
      standardRevision: p.suite_revision,
      grade: p.grade,
      basis: p.basis,
      requiresReview: spec.review,
      decision: p.independent ? p.decision_digest : null,
      reproduction: spec.reproduction ? p.reproduction_digest : null,
      needs: inputs.pinned.prerequisites.map((v) => ({ task: v.id, version: v.version, run: v.result })),
    }
  })
  const page: ResultPage = {
    format: resultFormat,
    issuer: resultIssuer,
    audience: resultAudience,
    org: c.actor.org,
    project,
    cursor,
    observed: c.now,
    first,
    included: includeOutput,
    records,
  }
  return { page, ...(includeOutput ? { artifact } : {}) }
}
