import { z } from 'zod'
import {
  buildFileNotes,
  notesFor,
  FILE_NOTE_EVENT_TYPES,
  FILE_NOTE_MIN_IMPORTANCE,
  FILE_NOTES_PER_PATH,
} from '../../../src/server/services/file_notes_core'
import { normalisePath, isAbsolutePath } from '../../../src/server/services/relay_paths'
import { redactString } from '../../../src/server/services/session_event_redaction'
import { estimateTokens } from '../../../src/server/services/transcript_parser'
import { assignment } from './control'
import type { Context } from './context'
import { check, description, id, json, parse, version, type Row } from './model'

// Only explicitly selected, project-visible content goes into the log. There is
// no reader for the host's conversation, terminal or private working memory.
const modes = z.enum(['off', 'decisions', 'excerpts'])
const days = z.number().int().min(1).max(30)
const offset = version.or(z.literal(0))
const volume = z.number().int().min(32).max(16384).default(960)
const path = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .transform(normalisePath)
  .refine(
    (s) =>
      !!s &&
      !isAbsolutePath(s) &&
      !s.includes(':') &&
      !/[\u0000-\u001f\u007f]/u.test(s) &&
      !s.split('/').some((part) => !part || part === '.' || part === '..') &&
      s === redactString(s),
  )
const kinds = [...FILE_NOTE_EVENT_TYPES, 'summary', 'user_excerpt', 'assistant_excerpt'] as const
const entry = z.strictObject({
  kind: z.enum(kinds),
  text: description,
  importance: z.number().int().min(1).max(5).default(3),
  files: z.array(path).max(8).default([]),
})
const authorizes = (c: Context, p: Row) => c.human && (c.manager || p.author === c.actor.actor)
const policyKey = (project: string) => 'memory:' + project
function rules(c: Context, project: string) {
  const { data, version } = c.setting(policyKey(project))
  return { project, version, mode: modes.parse(data.mode ?? 'off'), days: days.parse(data.days ?? 7) }
}
export function readMemoryRules(c: Context, input: unknown) {
  const { project } = parse(z.strictObject({ project: id }), input)
  const p = c.project(project)
  return { ...rules(c, project), manage: authorizes(c, p) }
}
export function setMemoryRules(c: Context, input: unknown) {
  c.requireHuman()
  const a = parse(z.strictObject({ project: id, expected: offset, mode: modes, days }), input)
  const p = c.project(a.project)
  check(
    authorizes(c, p),
    403,
    'forbidden',
    'Only project owners or workspace administrators can change session history.',
  )
  const setting = c.set(policyKey(p.id), { mode: a.mode, days: a.days }, a.expected)
  // New limits are prospective. A later increase never extends old entries.
  const value = { mode: a.mode, days: a.days, version: setting.version }
  c.event('history.policy', p.id, p.id, value)
  return value
}

function scrub(text: string) {
  // Add plain-language assignments and home paths to the shared relay filter.
  // This is defense in depth. The sender must still inspect the selection.
  return redactString(text)
    .replace(
      /\b(password|passphrase|secret|api[-_ ]?key|access[-_ ]?token|cookie|authorization)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,]+)/gi,
      '$1=<redacted>',
    )
    .replace(/(^|[\s"'(])(?:\/(?:home|Users)\/[^\/\s]+|[A-Za-z]:[\\/]Users[\\/][^\\/\s]+)/g, '$1~')
}
const logHead = (c: Context, session: string) =>
  c.one('SELECT cursor,sealed,bytes FROM session_logs WHERE session=?', session) ?? {
    cursor: 0,
    sealed: 0,
    bytes: 0,
  }
export function record(c: Context, input: unknown) {
  const a = parse(
    z.strictObject({
      session: id,
      expected: offset,
      policy: version,
      share: z.literal(true),
      entries: z.array(entry).min(1).max(32),
    }),
    input,
  )
  const { s } = assignment(c, a.session)
  c.project(s.project, true)
  c.lease(c.task(s.task), s.id)
  const r = rules(c, s.project)
  check(r.mode !== 'off', 409, 'history_disabled', 'Project session history is off.')
  check(
    a.policy === r.version,
    409,
    'history_changed',
    'Inspect the current sharing and retention settings.',
  )
  const head = logHead(c, s.id)
  check(!head.sealed, 409, 'history_sealed', 'This session history was erased and closed.')
  c.expected(head.cursor, a.expected)
  let scrubbed = 0
  const items = a.entries.map((item) => {
    const excerpt = item.kind === 'user_excerpt' || item.kind === 'assistant_excerpt'
    check(
      !excerpt || r.mode === 'excerpts',
      403,
      'excerpt_disabled',
      'Only decisions and summaries may be shared here.',
    )
    check(
      !excerpt || !item.files.length,
      400,
      'invalid_input',
      'Only decisions, questions, notes and blockers can be linked to files.',
    )
    check(
      item.kind !== 'summary' || !item.files.length,
      400,
      'invalid_input',
      'Use a decision, question, note or blocker with a file.',
    )
    const content = scrub(item.text)
    if (content !== item.text) scrubbed++
    return { ...item, text: content, files: [...new Set(item.files)] }
  })
  const bytes = Buffer.byteLength(json(items))
  check(bytes <= 65536, 413, 'page_too_large', 'Send up to 64 KiB of selected entries at once.')
  check(
    head.cursor + items.length <= 4096 && head.bytes + bytes <= 4 * 1024 * 1024,
    409,
    'history_full',
    'This assignment has reached its session history limit.',
  )
  const expires = c.now + r.days * 86400000
  const cursor = head.cursor + items.length
  c.query(
    'INSERT INTO session_logs(session,project,cursor,bytes) VALUES(?,?,?,?) ON CONFLICT(session) DO UPDATE SET cursor=excluded.cursor,bytes=excluded.bytes',
    s.id,
    s.project,
    cursor,
    head.bytes + bytes,
  )
  for (const [i, item] of items.entries()) {
    const { id: segment } = c.must(
      `INSERT INTO log_segments(session,project,seq,kind,content,importance,paths,created,expires)
     VALUES(?,?,?,?,?,?,?,?,?) RETURNING id`,
      s.id,
      s.project,
      a.expected + i + 1,
      item.kind,
      item.text,
      item.importance,
      json(item.files),
      c.now,
      expires,
    )
    if (item.files.length && item.importance >= FILE_NOTE_MIN_IMPORTANCE)
      c.query(
        'INSERT INTO log_files SELECT ?,value,? FROM json_each(?)',
        s.project,
        segment,
        json(item.files),
      )
  }
  const summary = { session: s.id, cursor, appended: items.length, scrubbed, expires }
  // The replay result, activity, push notifications and telemetry never
  // duplicate selected text or file names. Erasure removes the only body.
  c.event('history.appended', s.task, s.project, summary)
  return summary
}
export function erase(c: Context, input: unknown) {
  c.requireHuman()
  const a = parse(z.strictObject({ session: id, expected: version, confirm: z.literal('erase') }), input)
  const { s, manage, mine } = assignment(c, a.session)
  check(
    manage || mine,
    403,
    'forbidden',
    'Only the session owner, project owner or administrator can erase this log.',
  )
  const head = logHead(c, s.id)
  c.expected(head.cursor, a.expected)
  check(!head.sealed, 409, 'history_sealed', 'This session history is already closed.')
  c.query('UPDATE session_logs SET sealed=1,bytes=0 WHERE session=?', s.id)
  c.query('DELETE FROM log_segments WHERE session=?', s.id)
  const status = { session: s.id, cursor: head.cursor, sealed: true }
  c.event('history.erased', s.task, s.project, status)
  return status
}
export function expireMemory(c: Context) {
  c.query(
    'DELETE FROM log_segments WHERE id IN (SELECT id FROM log_segments WHERE expires<=? ORDER BY expires LIMIT 128)',
    c.now,
  )
}

type Compact = {
  seq: number
  kind: string
  text: string
  files?: string[]
  importance: number
  at: number
  expires: number
}
function compact(row: Row): Compact {
  const paths = JSON.parse(row.paths)
  return {
    seq: row.seq,
    kind: row.kind,
    text: row.content,
    ...(paths.length ? { files: paths } : {}),
    importance: row.importance,
    at: row.created,
    expires: row.expires,
  }
}
export function budgeted<T>(rows: T[], budget: number) {
  const items: T[] = []
  let used = 0,
    required: number | undefined
  for (const row of rows) {
    const tokens = estimateTokens(json(row)) + 1
    if (used + tokens > budget) {
      required = tokens
      break
    }
    used += tokens
    items.push(row)
  }
  return { items, estimatedTokens: used, ...(required ? { nextEntryTokens: required } : {}) }
}
export function transcript(c: Context, input: unknown) {
  const a = parse(
    z.strictObject({
      session: id,
      after: offset.optional(),
      before: version.optional(),
      around: version.optional(),
      limit: z.number().int().min(1).max(50).default(12),
      budget: volume,
    }),
    input,
  )
  check(
    [a.after, a.before, a.around].filter((x) => x !== undefined).length <= 1,
    400,
    'invalid_window',
    'Use one of after, before or around.',
  )
  const { s, active, manage, mine } = assignment(c, a.session)
  const head = logHead(c, s.id)
  const r = rules(c, s.project)
  const range = c.must(
    'SELECT min(seq) first,max(seq) last,count(*) n FROM log_segments WHERE session=? AND expires>?',
    s.id,
    c.now,
  )
  const summary = {
    session: s.id,
    task: s.task,
    title: s.title,
    project: s.project,
    actor: s.actor,
    name: s.agent_name,
    cursor: head.cursor,
    sealed: !!head.sealed,
    count: range.n,
    first: range.first,
    last: range.last,
    policy: r,
    can: {
      manage,
      append: !head.sealed && active && mine && r.mode !== 'off' && c.actor.permissions.includes('work'),
      erase: c.human && (manage || mine) && !head.sealed && head.cursor > 0,
    },
  }
  if (head.sealed) return { ...summary, items: [], estimatedTokens: 0, before: null, after: null }
  if (a.around !== undefined)
    check(
      c.one('SELECT 1 FROM log_segments WHERE session=? AND seq=? AND expires>?', s.id, a.around, c.now),
      404,
      'entry_unavailable',
      'This entry is no longer available.',
    )
  const rows =
    a.around !== undefined
      ? c.query(
          'SELECT * FROM log_segments WHERE session=? AND expires>? AND seq BETWEEN ? AND ? ORDER BY abs(seq-?),seq LIMIT ?',
          s.id,
          c.now,
          a.around - a.limit,
          a.around + a.limit,
          a.around,
          a.limit,
        )
      : a.after !== undefined
        ? c.query(
            'SELECT * FROM log_segments WHERE session=? AND expires>? AND seq>? ORDER BY seq LIMIT ?',
            s.id,
            c.now,
            a.after,
            a.limit,
          )
        : c.query(
            'SELECT * FROM log_segments WHERE session=? AND expires>? AND seq<? ORDER BY seq DESC LIMIT ?',
            s.id,
            c.now,
            a.before ?? 2147483647,
            a.limit,
          )
  const result = budgeted(rows.map(compact), a.budget)
  const items = result.items.sort((x, y) => x.seq - y.seq)
  const start = items[0]?.seq,
    end = items.at(-1)?.seq
  return {
    ...summary,
    ...result,
    before: start && range.first < start ? start : null,
    after: end && range.last > end ? end : null,
  }
}
export function recall(c: Context, input: unknown) {
  const a = parse(
    z.strictObject({
      project: id,
      path,
      excludeSession: id.optional(),
      limit: z.number().int().min(1).max(FILE_NOTES_PER_PATH).default(3),
      budget: volume,
    }),
    input,
  )
  c.project(a.project)
  const components = a.path.split('/')
  const parents = components.map((_, i) => components.slice(0, i + 1).join('/'))
  // Indexed exact parents and the exclusive upper bound immediately after
  // slash. 'lib/a' never sees 'lib/archive'. Limit by relevant matches first.
  const matches = c.query(
    `WITH candidates AS (
   SELECT segment FROM log_files WHERE project=? AND path IN (SELECT value FROM json_each(?))
   UNION SELECT segment FROM log_files WHERE project=? AND path>=? AND path<?
 ) SELECT l.session session_id,l.seq sequence,l.kind event_type,l.content summary,l.importance,l.created,s.state,s.agent_name
 FROM candidates q JOIN log_segments l ON l.id=q.segment JOIN sessions s ON s.id=l.session
 WHERE l.project=? AND l.expires>? AND l.session<>? ORDER BY l.id DESC LIMIT 64`,
    a.project,
    json(parents),
    a.project,
    a.path + '/',
    a.path + '0',
    a.project,
    c.now,
    a.excludeSession ?? '',
  )
  const indexed = buildFileNotes(
    matches.map((m) => ({
      session_id: m.session_id,
      sequence: m.sequence,
      event_type: m.event_type,
      summary: m.summary,
      files: [a.path],
      importance: m.importance,
      occurred_at: new Date(m.created).toISOString(),
    })),
    matches.map((m) => ({
      id: m.session_id,
      agent_tool: m.agent_name,
      account_label: null,
      end_reason: m.state === 'active' ? null : m.state,
      cwd: null,
    })),
  )
  const items = notesFor(indexed, a.path, a.limit).map((n) => ({
    session: n.session_id,
    seq: n.sequence,
    kind: n.event_type,
    text: n.summary,
    at: n.occurred_at,
    by: n.agent_label,
    state: n.end_reason ?? 'active',
  }))
  return { project: a.project, path: a.path, ...budgeted(items, a.budget) }
}
