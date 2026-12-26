import { z } from 'zod'
import { formatsFor, maxSourceSize, profileKinds, sourceKinds, validFilename } from '../shared/library'
import { check, digest, canonical, title, urn, parse, newId, type Row } from './model'
import type { Context } from './context'

export const content = z
  .string()
  .max(maxSourceSize)
  .refine((v) => !/[\u0000\ud800-\udfff]/u.test(v))
export const typeSpec = z
  .strictObject({
    kind: z.enum(sourceKinds),
    format: z.string().max(32),
    filename: z.string().refine(validFilename),
    agentType: z.enum(profileKinds).optional(),
  })
  .refine((t) => formatsFor(t.kind).includes(t.format) && (t.kind === 'agent' || !t.agentType))

export const revisionSchema = z.strictObject({ title, body: content, source: urn.optional() })
// Preserve whitespace in artifacts, including a BOM and trailing newlines.
// The stored revision digest is over title, body and provenance as in proposals.
export function revisionText(text: string, record?: Row) {
  const body = parse(content, text)
  if (!record?.filename) {
    check(body.trim().length > 0, 400, 'invalid_input', 'Write some text before saving.')
    return body.trim()
  }
  if (record.format === 'json') {
    let ok = true
    try {
      JSON.parse(body.replace(/^\uFEFF/, ''))
    } catch {
      ok = false
    }
    check(ok, 400, 'invalid_json', 'Enter a valid JSON document.')
  }
  return body
}

export function metadata(c: Context, id: string) {
  return c.one('SELECT kind,format,filename,agent_type AS agentType FROM library_types WHERE note=?', id)
}

// The caller has already authorized the destination project. The same
// transaction attaches the initial locations and appends an audit entry.
export function insertRevision(
  c: Context,
  project: string,
  input: unknown,
  type?: unknown,
  exactMarkdown = false,
) {
  const a = parse(revisionSchema, input)
  const details = type ? parse(typeSpec, type) : undefined
  const body = !details && exactMarkdown ? a.body : revisionText(a.body, details)
  const key = newId('note')
  if (details)
    c.query(
      'INSERT INTO library_types(note,project,kind,format,filename,agent_type) VALUES(?,?,?,?,?,?)',
      key,
      project,
      details.kind,
      details.format,
      details.filename,
      details.kind === 'agent' ? (details.agentType ?? 'custom') : null,
    )
  const hash = digest(canonical({ title: a.title, body, source: a.source ?? null }))
  c.query(
    'INSERT INTO notes VALUES(?,1,?,?,?,?,?,?,?,?)',
    key,
    project,
    c.actor.actor,
    a.title,
    body,
    hash,
    a.source ?? null,
    c.actor.actor,
    c.now,
  )
  return { id: key, version: 1, digest: hash, contentHash: digest(body), bytes: Buffer.byteLength(body) }
}
