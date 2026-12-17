import { z } from "zod";

export const entry = z.strictObject({
  id: z.uuid(),
  request: z.uuid(),
  expected: z.number().int().min(0).max(2147483646),
  kind: z
    .string()
    .max(96)
    .regex(/^(?!poggle\.)[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*\.v[1-9]\d*$/),
  subject: z.string().trim().min(1).max(300),
  title: z.string().trim().min(1).max(200),
  payload: z
    .record(z.string(), z.json())
    .refine(
      (x) =>
        Object.keys(x).length > 0 &&
        !(
          Object.keys(x).length === 1 &&
          typeof x.note === "string" &&
          !x.note.trim()
        ) &&
        new TextEncoder().encode(JSON.stringify(x)).length <= 16384,
    ),
});
// Accept only canonical positive integers in links, and numbers after parsing.
const revision = z
  .union([z.number(), z.string().regex(/^[1-9]\d{0,9}$/).transform(Number)])
  .pipe(z.number().int().positive().max(2147483647));

export const filter = z
  .strictObject({
    id: z.uuid().optional(),
    origin: z.enum(["custom", "assurance"]).optional(),
    subject: entry.shape.subject.optional(),
    kind: z.string().max(96).optional(),
    before: z.coerce.number().int().positive().max(2147483647).optional(),
    revision: revision.optional(),
  })
  .refine((p) => !p.before || !!p.id)
  .refine((p) => !p.revision || (!!p.id && !p.before));
export class RecordConflict extends Error {}

export function validateNext(
  c: z.infer<typeof entry>,
  last: { seq: number; kind: string; subject: string } | null,
) {
  if (
    c.expected !== (last?.seq ?? 0) ||
    (last && (last.kind !== c.kind || last.subject !== c.subject))
  )
    throw new RecordConflict("Reload the original record");
}
