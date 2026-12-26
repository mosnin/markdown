import { z } from 'zod'
import { check } from './model'
import { builtins, pointer, type Builtin } from '../shared/builtin'
import type { Row } from './storage'
const address = z
  .string()
  .max(256)
  .refine((raw) => {
    try {
      pointer(raw)
      return true
    } catch {
      return false
    }
  })
const scalar = z.union([z.string().max(300), z.number().int().safe(), z.boolean(), z.null()])
export const processor = z.strictObject({
  v: z.literal(1),
  kind: z.enum(Object.keys(builtins) as [keyof typeof builtins, ...(keyof typeof builtins)[]]),
  input: z.enum(['sources', 'results']),
  path: address.optional(),
  field: address.optional(),
  where: z.strictObject({ path: address, equals: scalar }).optional(),
  query: z.string().trim().min(1).max(192).optional(),
  limit: z.number().int().min(1).max(8).optional(),
})
export function validateProcessor(s: Row, acceptanceTrigger: boolean) {
  const b = s.builtin as Builtin | undefined
  if (!b) {
    check(s.tokens > 0, 400, 'invalid_limits', 'Allow tokens for an assigned worker.')
    return
  }
  const n = b.input === 'sources' ? s.notes.length : s.requires.length || (acceptanceTrigger ? 1 : 0)
  check(n >= 1 && n <= 8, 400, 'processor_inputs', 'Link one to eight inputs of the selected type.')
  check(
    !s.skill && !s.brief.includes('{{input}}'),
    400,
    'invalid_processor',
    'A built-in step cannot request a worker skill or read a run prompt.',
  )
  check(
    s.tokens === 0 && s.cents === 0 && s.attempts === 1,
    400,
    'processor_limits',
    'Use zero tokens, zero model spend and one attempt.',
  )
  if (b.kind === 'passages') {
    check(
      b.input === 'sources' && b.query && b.limit && !b.path && !b.field && !b.where && s.review,
      400,
      'processor_query',
      'Passage selection needs shared sources, a query, a result limit and human review.',
    )
    check(
      new Set(
        b.query
          .toLowerCase()
          .normalize('NFKC')
          .match(/[\p{L}\p{M}\p{N}]+/gu),
      ).size <= 16 && /[\p{L}\p{M}\p{N}]/u.test(b.query),
      400,
      'invalid_query',
      'Use one to sixteen terms.',
    )
    return
  }
  check(!b.query && !b.limit, 400, 'invalid_processor', 'Text queries are available only for passages.')
  if (b.kind === 'select' || b.kind === 'agree') {
    check(
      !b.field && !b.where && (b.kind === 'select' ? n === 1 : n > 1),
      400,
      'processor_input',
      'Select a single value from one input or compare across several inputs.',
    )
  } else if (b.kind === 'reconcile') {
    check(n === 2 && !b.where, 400, 'processor_input', 'Reconcile exactly two lists without a row filter.')
  } else if (b.kind === 'count')
    check(!b.field, 400, 'invalid_processor', 'Count rows directly. Use a filter to limit included rows.')
}
