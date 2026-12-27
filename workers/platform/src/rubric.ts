import { z } from 'zod'
import type { Context } from './context'
import { check, digest, parse, type Row } from './model'
import {
  RubricError,
  buildGradePacket,
  coreEncode,
  reportGrade,
  rubricInputs,
  rubricSource,
  validateRubric,
  type EvidenceRubric,
  type GradePins,
  type InputRef,
} from '../shared/rubric'

const definition = z.strictObject({ kind: z.literal('agent_core'), rubric: z.unknown() })
export function publishRubric(value: unknown): EvidenceRubric {
  const { kind, rubric } = parse(definition, value)
  try {
    validateRubric(rubric)
    return { kind, rubric }
  } catch (e) {
    if (e instanceof RubricError) check(false, 400, e.code, e.message)
    throw e
  }
}

function loadInput(c: Context, project: string, ref: InputRef) {
  // Filter by the immutable assignment pins and by project in the query.
  // Never select the latest note or accept proof text from the request.
  if (ref.kind === 'note') {
    const row = c.one(
      'SELECT body FROM notes WHERE id=? AND project=? AND version=? AND digest=? AND length(CAST(body AS BLOB))<=96000',
      ref.id,
      project,
      ref.version,
      ref.digest,
    )
    if (!row)
      throw new RubricError(
        'source_unavailable',
        'Read the pinned note and check its size before retrying.',
      )
    return rubricSource(ref, row.body)
  }
  const row = c.one(
    'SELECT artifact FROM runs WHERE id=? AND project=? AND task=?',
    ref.run,
    project,
    ref.id,
  )
  if (!row) throw new RubricError('source_unavailable', 'Check the accepted prerequisite and task.')
  const artifact = JSON.parse(row.artifact)
  if (artifact.outputs !== undefined)
    throw new RubricError('multiple_outputs', 'Choose a prerequisite with one output.')
  return rubricSource(ref, artifact.output)
}

export function gradeRubric(
  c: Context,
  project: string,
  grader: EvidenceRubric,
  output: unknown,
  run: string,
  pins: GradePins | null,
  task?: Row,
) {
  try {
    const { rubric } = grader
    const sources = rubricInputs(rubric, pins).map((ref) => loadInput(c, project, ref))
    const packet = buildGradePacket(
      rubric,
      {
        run,
        output,
        task: task ? { id: task.id, title: task.title, acceptance: task.acceptance } : undefined,
      },
      sources,
    )
    return reportGrade(packet, digest(coreEncode(packet)), digest(coreEncode(packet.rubric)))
  } catch (e) {
    if (!(e instanceof RubricError)) throw e
    // An unresolved reference, ambiguous number or oversized document can
    // never establish a pass, even with a permissive weighted threshold.
    return { result: 'neutral', detail: e.message, assessment: { problem: e.code } } as const
  }
}
