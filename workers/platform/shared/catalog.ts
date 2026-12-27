import source from '../../../blueprints/poggle/catalog.json'

export type Capability = (typeof source.records)[number]
export const catalog = source
export const groups: Record<string, string> = source.groups
export const states: Record<string, string> = source.states

export const pathways: Record<string, string> = {
  project: 'Requires the appropriate role or project permission.',
  personal: 'Only the Personal owner with separate library consent can continue.',
  connector: 'Requires a separately configured service or executor.',
  approval: 'Confirm installation, consent and permission before use.',
  source: 'The implementation is in the repository. Its service is separate from this workspace.',
}
// Keep the capability order from the reviewed catalog. A command can belong
// to several paths, with different installation or role requirements.
const byOperation = new Map<string, string[]>()
for (const record of source.records) {
  for (const op of new Set(record.commands)) {
    const ids = byOperation.get(op) ?? []
    ids.push(record.id)
    byOperation.set(op, ids)
  }
}
export function capabilityIds(operation: string): readonly string[] {
  return byOperation.get(operation) ?? []
}

export function findCapabilities({
  q,
  group,
  state,
  id,
}: {
  q?: string
  group?: string
  state?: string
  id?: string
}) {
  const terms = q?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? []
  return source.records.filter((r) => {
    if ((id && r.id !== id) || (group && r.group !== group) || (state && r.state !== state)) return false
    const text = [r.id, r.title, groups[r.group], r.description, r.commands?.join(' '), r.guide]
      .join(' ')
      .toLowerCase()
    return terms.every((term) => text.includes(term))
  })
}
