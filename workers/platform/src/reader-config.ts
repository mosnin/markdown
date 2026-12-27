import { z } from 'zod'
import { canonical, check, digest, type Row } from './model'
import type { Context } from './context'
import { InputProblem } from '../shared/builtin'
import {
  readLines,
  readerBudget,
  readerContract,
  readerLimits,
  validateReading,
  type Reading,
} from '../shared/reading'
export const reader = z.strictObject({
  v: z.literal(1),
  question: z.string().trim().min(1).max(readerLimits.question),
  limit: z.number().int().min(1).max(readerLimits.selections),
})
export const terms = digest(canonical(readerContract))

export function validateReader(s: Row) {
  const rule = s.reader as Reading
  try {
    validateReading(rule)
  } catch {
    check(false, 400, 'reader_rule', 'Use a fixed question with a limit of one to eight passages.')
  }
  check(
    !s.builtin &&
      !s.skill &&
      !s.brief.includes('{{input}}') &&
      !s.title.includes('{{input}}') &&
      s.notes.length >= 1 &&
      s.notes.length <= readerLimits.sources,
    400,
    'reader_sources',
    'Choose one to eight shared notes. Readers cannot use worker skills or run prompts.',
  )
  check(
    s.review &&
      !s.reproduce &&
      s.attempts === 1 &&
      s.tokens === readerBudget.tokens &&
      s.cents === readerBudget.cents,
    400,
    'reader_budget',
    'Require human review, one attempt and the fixed reader limits. Use an external worker for independent reproduction.',
  )
}

export function validateReaderInputs(c: Context, project: string, notes: Row[], step: Row) {
  const docs = step.notes.map((id: string) => {
    const pin = notes.find((n) => n.id === id)!
    const note = c.must(
      'SELECT CASE WHEN length(CAST(body AS BLOB))<=? THEN body END body FROM notes WHERE project=? AND id=? AND version=?',
      readerLimits.bytes,
      project,
      id,
      pin.version,
    )
    check(note.body != null, 400, 'reader_size', 'Choose smaller notes before approval.')
    return { ...pin, body: note.body }
  })
  try {
    readLines(step.reader, docs)
  } catch (e) {
    if (e instanceof InputProblem) check(false, 400, e.code, e.message)
    throw e
  }
}

export function readerPins(c: Context) {
  const { generation } = c.must('SELECT generation FROM reader_gate WHERE id=1')
  return { generation, terms, model: readerContract.model }
}
export function readerEnabled(c: Context) {
  return c.policy.readersPerDay > 0 && c.policy.allowAgents && !c.policy.reproduction && !c.policy.pause
}
export function readerStatus(c: Context) {
  const stats = c.must(
    `SELECT coalesce(sum(started),0) started,coalesce(sum(complete),0) complete,coalesce(sum(stopped),0) stopped,
    coalesce(sum(unknown),0) unknown,coalesce(sum(input),0) input,coalesce(sum(output),0) output,
    coalesce(sum(micros),0) micros FROM reader_usage WHERE day=?`,
    c.day,
  )
  const { resume } = c.must('SELECT resume FROM reader_gate WHERE id=1')
  return {
    ...stats,
    ...readerPins(c),
    pending: c.must('SELECT count(*) n FROM reader_pending').n,
    enabled: readerEnabled(c),
    daily: c.policy.readersPerDay,
    resume: resume > c.now ? resume : null,
  }
}
