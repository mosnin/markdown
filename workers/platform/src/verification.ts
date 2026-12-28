import { readerActor } from '../shared/reading'
import { gradeRubric, publishRubric } from './rubric'
import type { EvidenceRubric } from '../shared/rubric'
import { builtinActor } from '../shared/builtin'
import { gradeObservation, pinEffect, type EffectEvidence } from './effects'
import { clientEvidence, type ClientEvidence, gradeClients } from './delivery'
import { z } from 'zod'
import { parseGrader, gradeDeterministic, type Grader } from '../../../src/lib/evals/graders'
import { decideVerdict, OPERATE_VERDICT } from '../../../src/lib/evals/verdict'
import { parse, check, canonical, digest, id, title, slug, urn, json, newId, type Row } from './model'
import type { Context } from './context'

const outputSchema = z.strictObject({
  output: z.unknown().optional(),
  outputs: z.record(z.string().min(1).max(100), z.unknown()).optional(),
})
export const verifySchema = outputSchema.extend({
  project: id.optional(),
  urn,
  suite: slug,
  version: z.number().int().positive().optional(),
  revision: z.string().trim().min(1).max(192).optional(),
})
const caseSchema = z.strictObject({
  key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/),
  expected: z.unknown().optional(),
  grader: z.unknown().optional(),
  must: z.boolean().default(true),
})
const publishSchema = z.strictObject({
  project: id,
  slug,
  name: title,
  expected: z.number().int().min(0),
  threshold: z.number().min(0.01).max(1).default(1),
  baseline: z.number().min(0).max(1).nullable().default(null),
  cases: z.array(caseSchema).min(1).max(100),
})
export type Artifact = z.infer<typeof outputSchema>
export const artifactSchema = outputSchema
function provided(value: unknown) {
  return value != null && (typeof value !== 'string' || value.trim().length > 0)
}
export const hasOutput = (a: Artifact) =>
  provided(a.output) || !!(a.outputs && Object.values(a.outputs).some(provided))
type Definition = {
  threshold: number
  baseline: number | null
  cases: Array<{
    key: string
    must: boolean
    grader: Grader | ClientEvidence | EffectEvidence | EvidenceRubric
  }>
}

export function publish(c: Context, body: unknown) {
  c.requireHuman()
  const a = parse(publishSchema, body)
  const project = c.project(a.project, true)
  check(
    c.manager || project.author === c.actor.actor,
    403,
    'forbidden',
    'Only a project owner or administrator may publish a standard.',
  )
  const previous = c.one(
    'SELECT version FROM suites WHERE project=? AND slug=? ORDER BY version DESC LIMIT 1',
    a.project,
    a.slug,
  )
  c.expected(previous?.version || 0, a.expected)
  check(
    new Set(a.cases.map((x) => x.key)).size === a.cases.length,
    400,
    'duplicate_case',
    'Each case needs a unique key.',
  )
  let comparisons = 0
  let rubrics = 0
  const cases = a.cases.map((x) => {
    if ((x.grader as Row)?.kind === 'agent_core') {
      check(++rubrics === 1, 400, 'rubric_limit', 'Use one evidence rubric per standard.')
      check(x.must, 400, 'required_check', 'An evidence rubric must be required.')
      return { key: x.key, must: true, grader: publishRubric(x.grader) }
    }
    if ((x.grader as Row)?.kind === 'effect_evidence') {
      check(++comparisons <= 8, 400, 'comparison_limit', 'Use up to eight external checks per standard.')
      check(x.must, 400, 'required_check', 'Effect checks must be required.')
      return { key: x.key, must: true, grader: pinEffect(c, a.project, x.grader) }
    }
    if ((x.grader as Row)?.kind === 'client_evidence') {
      check(++comparisons <= 8, 400, 'comparison_limit', 'Use up to eight client comparisons per standard.')
      return { key: x.key, must: x.must, grader: parse(clientEvidence, x.grader) }
    }
    const result = parseGrader(x.grader, x.expected)
    check(result.ok, 400, 'invalid_grader', 'Check the grader for ' + x.key + '.')
    const g = result.grader
    // Avoid unbounded user-supplied schema interpreters on the hot edge path.
    if (g.kind === 'json_schema') {
      check(
        !/\"(?:pattern|patternProperties|\\$ref|\\$dynamicRef)\"\s*:/.test(canonical(g.schema)),
        400,
        'unsupported_schema',
        'Use bounded JSON Schema checks without patterns or references.',
      )
    }
    return { key: x.key, must: x.must, grader: g }
  })
  const definition = canonical({ cases, threshold: a.threshold, baseline: a.baseline })
  check(definition.length <= 50000, 413, 'standard_too_large', 'Split this standard into smaller suites.')
  const row = {
    id: newId('std'),
    slug: a.slug,
    version: a.expected + 1,
    digest: digest(definition),
    name: a.name,
    project: a.project,
  }
  c.query(
    'INSERT INTO suites VALUES(?,?,?,?,?,?,?,?,?)',
    row.id,
    a.project,
    a.slug,
    row.version,
    a.name,
    definition,
    row.digest,
    c.actor.actor,
    c.now,
  )
  const reopened = c.invalidate({ project: a.project, suite: a.slug }, 'Standard changed')
  c.event('suite.published', row.id, a.project, {
    name: a.name,
    slug: a.slug,
    version: row.version,
    reopened,
  })
  return { ...row, reopened }
}

export function resolveSuite(c: Context, project: string, slug: string, version?: number) {
  c.projectFilter(project)
  const row = c.must(
    'SELECT * FROM suites WHERE project=? AND slug=? AND (? IS NULL OR version=?) ORDER BY version DESC LIMIT 1',
    project,
    slug,
    version ?? null,
    version ?? null,
  )
  return { ...row, definition: JSON.parse(row.definition) as Definition } as Row & {
    definition: Definition
  }
}

export function grade(
  c: Context,
  project: string,
  subject: string,
  artifact: Artifact,
  suite: ReturnType<typeof resolveSuite> | null,
  task?: Row,
  session?: Row,
  revision?: string,
  observations?: Record<string, string>,
) {
  const encoded = canonical(artifact)
  check(
    new TextEncoder().encode(encoded).length <= 400000,
    413,
    'output_too_large',
    'Submit a smaller result.',
  )
  const hash = digest(encoded)
  if (observations)
    check(
      Object.keys(observations).length <= 8 &&
        Object.keys(observations).every((x) =>
          suite?.definition.cases.some((item) => item.key === x && item.grader.kind === 'effect_evidence'),
        ),
      400,
      'invalid_observation_case',
      'Attach observations only to approved effect cases.',
    )
  const inputs = session ? JSON.parse(session.inputs) : null
  const run_id = newId('run')
  if (suite?.definition.cases.some((c) => c.grader.kind === 'agent_core'))
    check(
      artifact.outputs === undefined,
      400,
      'multiple_outputs',
      'Submit one shared output for an evidence rubric.',
    )
  const evidence = (suite?.definition.cases ?? []).map(({ key, must, grader }) => {
    const value =
      artifact.outputs && Object.hasOwn(artifact.outputs, key) ? artifact.outputs[key] : artifact.output
    // A reproduction runner must be able to compute exactly the same
    // artifact. Assignment-specific references are in the signed evidence.
    const readback =
      grader.kind === 'effect_evidence'
        ? gradeObservation(
            c,
            project,
            grader,
            task
              ? observations && Object.hasOwn(observations, key)
                ? { observation: observations[key] }
                : undefined
              : value,
            task,
            session,
          )
        : undefined
    const checked =
      grader.kind === 'effect_evidence'
        ? readback!
        : grader.kind === 'client_evidence'
          ? gradeClients(c, project, grader, value)
          : grader.kind === 'agent_core'
            ? gradeRubric(c, project, grader, artifact.output, run_id, inputs, task)
            : gradeDeterministic(grader, value)
    return {
      key,
      case: key,
      must,
      grader: grader.kind,
      result: checked.result,
      detail: checked.detail.slice(0, 500),
      ...('assessment' in checked ? { assessment: checked.assessment } : {}),
      ...(readback?.observation ? { observation: readback.observation } : {}),
    }
  })
  const summary = decideVerdict({
    evidence,
    threshold: suite?.definition.threshold ?? 1,
    baselinePassRate: suite?.definition.baseline,
  })
  const flow = task
    ? c.one(
        `SELECT r.workflow,r.revision,r.id AS instance,r.number,r.occurrence,r.origin_run AS origin,r.total,v.digest,s.step,s.position
 FROM workflow_steps s JOIN workflow_runs r ON s.instance=r.id
 JOIN workflow_versions v ON v.workflow=r.workflow AND v.revision=r.revision WHERE s.task=?`,
        task.id,
      )
    : null
  const requirement = task
    ? {
        id: task.id,
        version: task.version,
        title: task.title,
        brief: task.brief,
        acceptance: task.acceptance,
        source: task.source,
        project_goal: c.project(project).goal,
        ...(flow ? { workflow: flow } : {}),
        ...(c.actor.actor === readerActor
          ? {
              reading: JSON.parse(
                c.must('SELECT summary FROM reader_jobs WHERE task=? AND last=?', task.id, session!.id)
                  .summary,
              ),
            }
          : {}),
        ...(c.actor.actor === builtinActor
          ? {
              processor: JSON.parse(
                c.must('SELECT summary FROM processors WHERE task=? AND last=?', task.id, session!.id)
                  .summary,
              ),
            }
          : {}),
        review: !!(task.needs_review || c.policy.humanReview),
        ...(task.reproduce || c.policy.reproduction ? { reproduction: true } : {}),
        policy_version: c.setting('policy').version,
        assignment: session?.id ?? null,
        agent: c.actor.actor,
      }
    : null
  const result = {
    run_id,
    subject_urn: subject,
    subject_revision: revision || hash,
    output_digest: hash,
    suite: suite?.slug ?? null,
    suite_revision: suite?.version ?? null,
    suite_digest: suite?.digest ?? null,
    // Product clients verify who and what was graded. Capture these fields
    // alongside the decision so a retry cannot pick up a later publication.
    ...(!task && suite
      ? {
          suite_info: { id: suite.id, slug: suite.slug, name: suite.name },
          baseline_pass_rate: summary.baselinePassRate,
          regressed: summary.regressed,
        }
      : {}),
    verdict: summary.verdict,
    gate_verdict: OPERATE_VERDICT[summary.verdict],
    pass_rate: summary.passRate,
    passed: summary.passed,
    failed: summary.failed,
    unevaluable: summary.unevaluable,
    total: summary.total,
    reasons: summary.reasons,
    evidence,
    ...(requirement ? { requirement, requirement_digest: digest(canonical(requirement)) } : {}),
    basis: suite ? 'submitted_output' : 'manual_review',
    inputs,
    created: c.now,
  }
  // The source bytes for standalone product grades stay at their origin. For work
  // reports keep the bounded artifact for independent review and exact readback.
  c.query(
    'INSERT INTO runs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
    run_id,
    project,
    task?.id ?? null,
    session?.id ?? null,
    subject,
    result.subject_revision,
    result.suite,
    result.suite_revision,
    summary.verdict,
    json(result),
    task ? encoded : '{}',
    c.now,
    c.actor.actor,
  )
  c.event('verification.' + summary.verdict, run_id, project, {
    subject,
    suite: result.suite,
    revision: result.suite_revision,
    task: task?.id ?? null,
  })
  return result
}

export function verify(c: Context, body: unknown) {
  c.permit('verify')
  const a = parse(verifySchema, body)
  const project = c.projectFilter(a.project)
  check(project, 400, 'project_required', 'Choose the project that owns this suite.')
  c.project(project, true)
  const standard = resolveSuite(c, project, a.suite, a.version)
  return grade(
    c,
    project,
    a.urn,
    {
      ...(a.output !== undefined ? { output: a.output } : {}),
      ...(a.outputs ? { outputs: a.outputs } : {}),
    },
    standard,
    undefined,
    undefined,
    a.revision,
  )
}
