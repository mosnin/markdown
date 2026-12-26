import type { WorkspaceExport } from '../../../src/server/domain/types/workspace_export'
import { formatsFor, profileKinds, validFilename, maxSourceSize, type SourceKind } from './library'
import { seal, stable, fingerprint, groupRows, maxRows, packFormat, type PackageRow } from './package'

// Read native WorkspaceExport v1 in the user's browser. Copy only active
// project material. Never transfer a credential, runner grant or workspace ID.
export async function nativePackage(raw: unknown) {
  const input = raw as WorkspaceExport
  const fields = [
    'boxes',
    'folders',
    'notes',
    'files',
    'skills',
    'agents',
    'note_links',
    'object_links',
  ] as const
  if (
    input?.version !== '1.0' ||
    typeof input.workspace?.name !== 'string' ||
    fields.some(
      (k) =>
        !Array.isArray(input[k]) || input[k].some((r) => !r || typeof r !== 'object' || Array.isArray(r)),
    ) ||
    fields.reduce((n, k) => n + input[k].length, 0) > maxRows
  )
    throw Error('Choose a native Poggle 1.0 workspace export with up to 10,000 objects.')
  const rows: PackageRow[] = [],
    seen = new Set<string>(),
    parents = new Map<string, string | null>(),
    guides = new Set<string>()
  let inactive = 0,
    linksSkipped = 0,
    unsupported = 0
  for (const b of input.boxes) {
    if (b.status !== 'active') {
      inactive++
      continue
    }
    parents.set(b.id, null)
    if (b.guide_note_id) guides.add(b.guide_note_id)
    rows.push({ id: b.id, kind: 'folder', name: b.name, description: b.description || '', parent: null })
  }
  // A native folder can appear before its parent or live at workspace
  // level. Omit descendants of inactive or missing parents.
  const map = new Map(input.folders.map((r) => [r.id, r]))
  function active(id: string, stack: Set<string>): boolean {
    if (parents.has(id)) return true
    const f = map.get(id)
    if (!f || f.status !== 'active') return false
    if (stack.has(id) || stack.size > 8)
      throw Error('Check the folder hierarchy in the original workspace.')
    const parent = f.parent_folder_id || f.box_id || null
    if (parent && !active(parent, new Set(stack).add(id))) return false
    parents.set(id, parent)
    rows.push({ id, kind: 'folder', name: f.name, description: f.description || '', parent })
    return true
  }
  for (const f of input.folders) if (!active(f.id, new Set())) inactive++
  const items: [string, PackageRow[]][] = [
    ['note', input.notes],
    ['file', input.files],
    ['skill', input.skills],
    ['agent', input.agents],
  ]
  for (const [type, entries] of items)
    for (const e of entries) {
      const parent = e.folder_id || e.box_id
      if (
        e.status !== 'active' ||
        (parent && !parents.has(parent)) ||
        (e.box_id && !parents.has(e.box_id))
      ) {
        inactive++
        continue
      }
      const kind = type as SourceKind
      const title = type === 'note' ? e.title : e.name
      const body = type === 'note' ? e.markdown_content : e.source_content
      if (
        typeof title !== 'string' ||
        !title.trim() ||
        title.length > 180 ||
        typeof body !== 'string' ||
        body.length > maxSourceSize ||
        body.includes('\0') ||
        (type !== 'note' && !formatsFor(kind).includes(e.canonical_format))
      ) {
        unsupported++
        continue
      }
      if (e.canonical_format === 'json') {
        try {
          JSON.parse(body.replace(/^\uFEFF/, ''))
        } catch {
          unsupported++
          continue
        }
      }
      const digest = await fingerprint(stable({ title, body, source: null }))
      const attributes = {
        tags: e.tags || [],
        ...(e.summary ? { summary: e.summary } : {}),
        ...(e.description ? { description: e.description } : {}),
        ...(e.source_language ? { language: e.source_language } : {}),
        ...(e.origin_type ? { origin: e.origin_type } : {}),
        ...(typeof e.is_reusable === 'boolean' ? { reusable: e.is_reusable } : {}),
        ...(guides.has(e.id) ? { guide: true } : {}),
      }
      const row: PackageRow = { kind: 'source', id: e.id, title, body, version: 1, digest, attributes }
      if (type !== 'note') {
        const leaf = String(e.path_cache || '')
          .split('/')
          .at(-1)
        const actual = leaf?.includes('.')
          ? leaf
          : e.file_extension && !e.name.includes('.')
            ? e.name + '.' + e.file_extension.replace(/^\./, '')
            : e.name
        const filename = validFilename(actual) ? actual : 'source.txt'
        row.type = {
          kind,
          format: e.canonical_format,
          filename,
          ...(kind === 'agent'
            ? { agentType: profileKinds.includes(e.agent_type) ? e.agent_type : 'custom' }
            : {}),
        }
      }
      seen.add(e.id)
      rows.push(row)
      if (parent) rows.push({ kind: 'link', target: e.id, parent })
    }
  const pairs = new Set<string>()
  for (const e of [...input.note_links, ...input.object_links]) {
    const source = 'source_object_id' in e ? e.source_object_id : e.source_note_id
    const target = 'target_object_id' in e ? e.target_object_id : e.target_note_id
    const key = JSON.stringify([source, target, e.relationship_type])
    if (source === target || !seen.has(source) || !seen.has(target) || pairs.has(key)) {
      linksSkipped++
      continue
    }
    pairs.add(key)
    rows.push({
      kind: 'relation',
      source,
      target,
      relation: e.relationship_type,
      comment: e.relationship_note || '',
    })
  }
  const pack = await seal(
    {
      format: packFormat,
      scope: 'native',
      created: Date.parse(input.exported_at) || Date.now(),
      name: input.workspace.name,
      count: rows.length,
    },
    groupRows(rows),
  )
  return { pack, inactive, linksSkipped, unsupported }
}
