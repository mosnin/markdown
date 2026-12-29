import { digestJson } from './attest.ts'
import { productReads } from './product-reads.ts'

type Plan = { checks: Array<{ via: string; urn: string }> }

// Bind the exact plan and the selected direct adapters. A kit that changes
// a tool or its fixed arguments needs a new review even for the same JSON.
export async function sourcePlanDigest(plan: Plan) {
  const names = new Set<string>()
  for (const { via, urn } of plan.checks) {
    if (via !== 'product') continue
    const [, , app, kind] = urn.split(':')
    const name = app + '.' + kind
    if (!Object.hasOwn(productReads, name)) throw Error('Unrecognized product read.')
    names.add(name)
  }
  const adapters = [...names].sort().map((name) => [name, productReads[name]])
  return digestJson({ purpose: 'poggle.sources.review/1', plan, adapters })
}

type Expected = Record<string, string | number | boolean>
export type Selection = {
  urn: string
  graph: Expected
  maxAgeSeconds: number
  product?: Expected
}
export const sourceLimit = 256
export function composeSources(
  scope: { org: string; project: string; team: string },
  records: Selection[],
) {
  const { org, project, team } = scope
  const checks = records.flatMap(({ urn, graph, product, maxAgeSeconds }, i) => {
    const suffix = i ? '_' + (i + 1) : ''
    return [
      { key: 'published' + suffix, via: 'graph', urn, expect: graph, maxAgeSeconds },
      ...(product ? [{ key: 'current' + suffix, via: 'product', urn, expect: product }] : []),
    ]
  })
  if (
    !checks.length ||
    checks.length > sourceLimit ||
    new Set(records.map((r) => r.urn)).size !== records.length
  )
    throw Error('Choose distinct records within the comparison limit.')
  return { type: 'poggle.sources.v1', org, team, project, checks }
}
