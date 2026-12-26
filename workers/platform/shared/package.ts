// Portable, project-scoped data. No credentials, instructions to execute,
// permissions, private notes, signed receipts or history are part of a pack.
export const packFormat = 'poggle-library/1'
export const maxRows = 10000
export const maxBytes = 16 * 1024 * 1024
export const chunkBytes = 384 * 1024
export const chunkRows = 100
export type PackageRow = Record<string, any>
export type Header = {
  format: typeof packFormat
  name: string
  scope: 'project' | 'box' | 'native'
  created: number
  count: number
}
export type LibraryPackage = { header: Header; pages: PackageRow[][]; sha256: string }

export function stable(value: unknown, depth = 0): string {
  if (depth > 12) throw Error('This package has too many nested levels.')
  if (Array.isArray(value)) return '[' + value.map((v) => stable(v, depth + 1)).join(',') + ']'
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + stable((value as PackageRow)[k], depth + 1))
        .join(',') +
      '}'
    )
  if (
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    typeof value === 'boolean' ||
    value === null
  )
    return JSON.stringify(value)
  throw Error('Use only JSON values in a package.')
}
const encoder = new TextEncoder()
export async function fingerprint(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(value))
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('')
}
export function groupRows(rows: PackageRow[]) {
  const pages: PackageRow[][] = []
  let current: PackageRow[] = [],
    used = 2
  for (const row of rows) {
    const size = encoder.encode(stable(row)).byteLength + 1
    if (size + 2 > chunkBytes) throw Error('One of the source records is too large for this package.')
    if (used + size > chunkBytes || current.length >= chunkRows) {
      pages.push(current)
      current = []
      used = 2
    }
    used += size
    current.push(row)
  }
  if (current.length) pages.push(current)
  return pages
}
export async function seal(header: Header, pages: PackageRow[][]) {
  const start = stable(header)
  if (
    header?.format !== packFormat ||
    !Array.isArray(pages) ||
    !Number.isSafeInteger(header.count) ||
    header.count < 1 ||
    header.count > maxRows ||
    start.length > 2000 ||
    typeof header.name !== 'string' ||
    !header.name.trim() ||
    header.name.length > 180 ||
    !['project', 'box', 'native'].includes(header.scope) ||
    !Number.isSafeInteger(header.created) ||
    header.created < 0 ||
    header.created > 8640000000000000 ||
    Object.keys(header).some((k) => !['format', 'count', 'name', 'scope', 'created'].includes(k))
  )
    throw Error('Choose a supported Poggle library with 1 to 10,000 records.')
  let sha256 = await fingerprint(start)
  let bytes = 0,
    count = 0
  for (const page of pages) {
    if (!Array.isArray(page) || page.length < 1 || page.length > chunkRows)
      throw Error('This package contains an invalid page.')
    for (const row of page) {
      if (
        !row ||
        typeof row !== 'object' ||
        Array.isArray(row) ||
        !['source', 'link', 'relation', 'folder'].includes(row.kind) ||
        (row.kind === 'source' &&
          (typeof row.title !== 'string' ||
            typeof row.body !== 'string' ||
            (row.type !== undefined && !['skill', 'file', 'agent'].includes(row.type?.kind)))) ||
        (row.kind === 'folder' && typeof row.name !== 'string')
      )
        throw Error('A library record has an invalid type. Check the original export.')
    }
    count += page.length
    const content = stable(page),
      size = encoder.encode(content).byteLength
    bytes += size
    if (size > chunkBytes || bytes > maxBytes || count > maxRows)
      throw Error('Export a smaller box. Library content can use up to 16 MiB.')
    sha256 = await fingerprint(sha256 + ':' + (await fingerprint(content)))
  }
  if (count !== header.count) throw Error('The package is incomplete. Export it again.')
  return { header, pages, sha256 }
}

export async function checkPackage(pack: LibraryPackage) {
  if (!pack || Object.keys(pack).some((k) => !['header', 'pages', 'sha256'].includes(k)))
    throw Error('Choose a Poggle library export.')
  const current = await seal(pack.header, pack.pages)
  if (current.sha256 !== pack.sha256)
    throw Error('This file no longer matches its SHA-256 checksum. Get a clean copy.')
  return current
}
